use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use dashmap::DashMap;
use reqwest::Client;
use serde_json::Value;
use tokio::sync::{broadcast, Semaphore};

use crate::models::{CoverResolution, Track};

const COVER_CACHE_TTL: Duration = Duration::from_secs(6 * 3600);
const MAX_COVER_CACHE: usize = 1000;
const MAX_CONCURRENT_COVER_PROBES: usize = 20;

pub struct CoverEngine {
    http: Client,
    cache: DashMap<String, (Instant, CoverResolution)>,
    in_flight: DashMap<String, broadcast::Sender<CoverResolution>>,
    limit: Arc<Semaphore>,
}

impl CoverEngine {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            cache: DashMap::with_capacity(256),
            in_flight: DashMap::new(),
            limit: Arc::new(Semaphore::new(MAX_CONCURRENT_COVER_PROBES)),
        }
    }

    pub fn cache_len(&self) -> usize {
        self.cache.len()
    }

    /// Resolves the highest-quality verified cover artwork for a YouTube video/track.
    /// Differentiates official Topic/Art tracks, official music videos, and unofficial channel uploads.
    pub async fn resolve_cover(
        &self,
        video_id: &str,
        raw_title: &str,
        raw_artist: &str,
    ) -> CoverResolution {
        let key = video_id.trim().to_string();

        if let Some(entry) = self.cache.get(&key) {
            let (ts, cov) = entry.value();
            if ts.elapsed() < COVER_CACHE_TTL {
                let mut hit = cov.clone();
                hit.cached = true;
                return hit;
            }
        }

        if let Some(tx) = self.in_flight.get(&key) {
            let mut rx = tx.subscribe();
            drop(tx);
            if let Ok(mut cov) = rx.recv().await {
                cov.cached = true;
                return cov;
            }
        }

        let (tx, _) = broadcast::channel(16);
        self.in_flight.insert(key.clone(), tx.clone());

        let resolved = self
            .resolve_uncached(video_id, raw_title, raw_artist)
            .await;

        let _ = tx.send(resolved.clone());
        self.in_flight.remove(&key);

        if self.cache.len() >= MAX_COVER_CACHE {
            self.cache.retain(|_, (ts, _)| ts.elapsed() < COVER_CACHE_TTL);
            if self.cache.len() >= MAX_COVER_CACHE {
                if let Some(first) = self.cache.iter().next().map(|e| e.key().clone()) {
                    self.cache.remove(&first);
                }
            }
        }
        self.cache.insert(key, (Instant::now(), resolved.clone()));

        resolved
    }

    /// Concurrently enriches a batch of tracks in parallel via Tokio JoinSet within a tight latency budget.
    pub async fn enrich_tracks(self: &Arc<Self>, tracks: &mut [Track], budget_ms: u64) {
        let mut set = tokio::task::JoinSet::new();
        for (idx, t) in tracks.iter().enumerate().take(16) {
            let engine = Arc::clone(self);
            let vid = t.video_id.clone();
            let title = t.title.clone();
            let artist = t.artist.clone();
            set.spawn(async move {
                let res = engine.resolve_cover(&vid, &title, &artist).await;
                (idx, res)
            });
        }

        let deadline = tokio::time::Instant::now() + Duration::from_millis(budget_ms);
        while let Ok(Some(joined)) = tokio::time::timeout_at(deadline, set.join_next()).await {
            if let Ok((idx, res)) = joined {
                if let Some(track) = tracks.get_mut(idx) {
                    track.thumbnail = res.artwork_url;
                    track.artwork_source = Some(res.artwork_source);
                    track.is_square_art = Some(res.is_square_art);
                    track.source_kind = Some(res.source_kind);
                    if let Some(alb) = res.album {
                        if track.album.as_deref().unwrap_or("").is_empty()
                            || track.album.as_deref() == Some("YouTube Music")
                            || track.album.as_deref() == Some("Single")
                        {
                            track.album = Some(alb);
                        }
                    }
                }
            }
        }
    }

    async fn resolve_uncached(
        &self,
        video_id: &str,
        raw_title: &str,
        raw_artist: &str,
    ) -> CoverResolution {
        let _permit = self.limit.acquire().await;
        let source_kind = classify_video_source(raw_title, raw_artist);
        let (clean_artist, clean_title) = extract_music_identity(raw_title, raw_artist);

        let maxres = format!("https://i.ytimg.com/vi/{video_id}/maxresdefault.jpg");
        let hq720 = format!("https://i.ytimg.com/vi/{video_id}/hq720.jpg");

        // Run official studio lookup concurrently with YouTube HD thumbnail probes (eliminates multi-second waterfall)
        let (studio_res, maxres_ok, hq720_ok) = tokio::join!(
            self.lookup_studio_cover(&clean_artist, &clean_title),
            self.probe_image_exists(&maxres),
            self.probe_image_exists(&hq720),
        );

        if let Some((studio_url, studio_album)) = studio_res {
            return CoverResolution {
                video_id: video_id.to_string(),
                artwork_url: studio_url,
                artwork_source: "studio".to_string(),
                source_kind: source_kind.to_string(),
                is_square_art: true,
                album: studio_album,
                cached: false,
            };
        }

        if maxres_ok {
            return CoverResolution {
                video_id: video_id.to_string(),
                artwork_url: maxres,
                artwork_source: "hd_video".to_string(),
                source_kind: source_kind.to_string(),
                is_square_art: false,
                album: None,
                cached: false,
            };
        }

        if hq720_ok {
            return CoverResolution {
                video_id: video_id.to_string(),
                artwork_url: hq720,
                artwork_source: "hd_video".to_string(),
                source_kind: source_kind.to_string(),
                is_square_art: false,
                album: None,
                cached: false,
            };
        }

        let sd = format!("https://i.ytimg.com/vi/{video_id}/sddefault.jpg");
        if self.probe_image_exists(&sd).await {
            return CoverResolution {
                video_id: video_id.to_string(),
                artwork_url: sd,
                artwork_source: "hd_video".to_string(),
                source_kind: source_kind.to_string(),
                is_square_art: false,
                album: None,
                cached: false,
            };
        }

        CoverResolution {
            video_id: video_id.to_string(),
            artwork_url: format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"),
            artwork_source: "fallback".to_string(),
            source_kind: source_kind.to_string(),
            is_square_art: false,
            album: None,
            cached: false,
        }
    }

    async fn lookup_studio_cover(
        &self,
        artist: &str,
        title: &str,
    ) -> Option<(String, Option<String>)> {
        let term = if artist.is_empty() {
            title.to_string()
        } else {
            format!("{artist} {title}")
        };
        if term.trim().len() < 3 {
            return None;
        }

        let resp = self
            .http
            .get("https://itunes.apple.com/search")
            .query(&[
                ("term", term.as_str()),
                ("media", "music"),
                ("entity", "song"),
                ("limit", "4"),
            ])
            .timeout(Duration::from_millis(1400))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }

        let json: Value = resp.json().await.ok()?;
        let results = json.get("results")?.as_array()?;

        let target_title_tokens = tokenize(title);
        let target_artist_tokens = tokenize(artist);

        let mut best: Option<(f32, String, Option<String>)> = None;

        for item in results {
            let track_name = item.get("trackName").and_then(|v| v.as_str()).unwrap_or("");
            let artist_name = item.get("artistName").and_then(|v| v.as_str()).unwrap_or("");
            let art100 = item.get("artworkUrl100").and_then(|v| v.as_str()).unwrap_or("");
            if art100.is_empty() {
                continue;
            }

            let title_score = token_overlap(&target_title_tokens, &tokenize(track_name));
            let artist_score = if target_artist_tokens.is_empty() {
                0.7
            } else {
                token_overlap(&target_artist_tokens, &tokenize(artist_name))
            };

            let combined = title_score * 0.65 + artist_score * 0.35;
            if title_score >= 0.45 && combined >= 0.52 {
                let hd_art = art100.replace("100x100bb", "600x600bb");
                let album = item
                    .get("collectionName")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                if best.as_ref().map(|b| combined > b.0).unwrap_or(true) {
                    best = Some((combined, hd_art, album));
                }
            }
        }

        best.map(|(_, url, album)| (url, album))
    }

    async fn probe_image_exists(&self, url: &str) -> bool {
        match self
            .http
            .head(url)
            .timeout(Duration::from_millis(900))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                // YouTube's missing-image placeholder is ~1097 bytes; valid HD frames are > 4KB
                resp.content_length().map(|len| len > 2500).unwrap_or(true)
            }
            _ => false,
        }
    }
}

pub fn classify_video_source(raw_title: &str, raw_artist: &str) -> &'static str {
    let artist_l = raw_artist.to_lowercase();
    let title_l = raw_title.to_lowercase();

    if artist_l.ends_with("- topic") || artist_l.contains(" - topic") {
        return "art_track";
    }
    if artist_l.contains("vevo")
        || artist_l.contains("official")
        || artist_l.contains("officiel")
        || artist_l.contains("nocopyrightsounds")
        || artist_l == "ncs"
        || title_l.contains("official music video")
        || title_l.contains("official audio")
        || title_l.contains("clip officiel")
    {
        return "official_video";
    }
    "unofficial_upload"
}

pub fn extract_music_identity(raw_title: &str, raw_artist: &str) -> (String, String) {
    let cleaned_title = strip_video_noise(raw_title);
    let cleaned_artist = raw_artist
        .replace(" - Topic", "")
        .replace("- Topic", "")
        .replace("VEVO", "")
        .replace("Official", "")
        .replace("Officiel", "")
        .trim()
        .to_string();

    // Many YouTube uploads (especially unofficial channels) format title as "Artist - Song Title"
    if let Some((left, right)) = cleaned_title.split_once(" - ") {
        let l = left.trim();
        let r = right.trim();
        if !l.is_empty() && !r.is_empty() && l.len() < 48 {
            return (l.to_string(), r.to_string());
        }
    }

    (cleaned_artist, cleaned_title)
}

fn strip_video_noise(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut paren_depth: i32 = 0;
    let mut bracket_depth: i32 = 0;

    for ch in input.chars() {
        match ch {
            '(' => paren_depth += 1,
            ')' => paren_depth = (paren_depth - 1).max(0),
            '[' => bracket_depth += 1,
            ']' => bracket_depth = (bracket_depth - 1).max(0),
            _ if paren_depth == 0 && bracket_depth == 0 => out.push(ch),
            _ => {}
        }
    }

    let trimmed = out
        .replace('|', " ")
        .replace("Official Video", "")
        .replace("Official Audio", "")
        .replace("Clip Officiel", "")
        .replace("Lyrics", "");

    trimmed.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn tokenize(s: &str) -> HashSet<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|tok| tok.len() >= 2 && *tok != "feat" && *tok != "ft" && *tok != "the" && *tok != "official")
        .map(|tok| tok.to_string())
        .collect()
}

fn token_overlap(a: &HashSet<String>, b: &HashSet<String>) -> f32 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let matches = a.iter().filter(|tok| b.contains(*tok)).count();
    matches as f32 / a.len() as f32
}
