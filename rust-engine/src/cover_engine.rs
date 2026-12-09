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
                    let album_missing = track.album.as_deref().unwrap_or("").is_empty()
                        || track.album.as_deref() == Some("YouTube Music")
                        || track.album.as_deref() == Some("Single");
                    if album_missing {
                        if let Some(alb) = res.album {
                            track.album = Some(alb);
                        }
                    }
                    if track.album_id.is_none() {
                        track.album_id = res.album_id;
                    }
                    if track.release_kind.is_none() {
                        track.release_kind = res.release_kind;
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

        if let Some(studio) = studio_res {
            return CoverResolution {
                video_id: video_id.to_string(),
                artwork_url: studio.url,
                artwork_source: "studio".to_string(),
                source_kind: source_kind.to_string(),
                is_square_art: true,
                album: studio.album,
                album_id: studio.album_id,
                release_kind: Some(studio.release_kind),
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
                album_id: None,
                release_kind: Some("standalone".to_string()),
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
                album_id: None,
                release_kind: Some("standalone".to_string()),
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
                album_id: None,
                release_kind: Some("standalone".to_string()),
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
            album_id: None,
            release_kind: Some("standalone".to_string()),
            cached: false,
        }
    }

    async fn lookup_studio_cover(
        &self,
        artist: &str,
        title: &str,
    ) -> Option<StudioCoverMatch> {
        let (itunes, deezer) = tokio::join!(
            self.lookup_itunes_studio_cover(artist, title),
            self.lookup_deezer_studio_cover(artist, title),
        );
        match (itunes, deezer) {
            (Some(it), Some(dz)) => {
                // Prefer iTunes (carries exact collectionId & trackCount) unless Deezer is significantly tighter
                if dz.score > it.score + 0.14 {
                    Some(dz)
                } else {
                    Some(it)
                }
            }
            (Some(it), None) => Some(it),
            (None, Some(dz)) => Some(dz),
            (None, None) => None,
        }
    }

    async fn lookup_itunes_studio_cover(
        &self,
        artist: &str,
        title: &str,
    ) -> Option<StudioCoverMatch> {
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
                ("limit", "8"),
            ])
            .timeout(Duration::from_millis(1600))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }

        let json: Value = resp.json().await.ok()?;
        let results = json.get("results")?.as_array()?;

        let target_artist_tokens = tokenize(artist);
        let mut target_title_tokens = tokenize(title);
        // Remove artist name tokens from title tokens if title accidentally includes artist
        let stripped_title: HashSet<String> = target_title_tokens
            .iter()
            .filter(|t| !target_artist_tokens.contains(*t))
            .cloned()
            .collect();
        if !stripped_title.is_empty() {
            target_title_tokens = stripped_title;
        }

        let mut best: Option<StudioCoverMatch> = None;

        for item in results {
            let track_name = item.get("trackName").and_then(|v| v.as_str()).unwrap_or("");
            let artist_name = item.get("artistName").and_then(|v| v.as_str()).unwrap_or("");
            let art100 = item.get("artworkUrl100").and_then(|v| v.as_str()).unwrap_or("");
            if art100.is_empty() || track_name.is_empty() {
                continue;
            }
            if has_persona_collision(artist, artist_name) {
                continue;
            }

            let cand_title_tokens = tokenize(&strip_video_noise(track_name));
            let cand_artist_tokens = tokenize(artist_name);

            let title_score = token_overlap(&target_title_tokens, &cand_title_tokens);
            let artist_score = if target_artist_tokens.is_empty() {
                0.70
            } else {
                let fwd = token_overlap(&target_artist_tokens, &cand_artist_tokens);
                let rev = token_overlap(&cand_artist_tokens, &target_artist_tokens);
                // Allow "Cheb Khaled" <-> "Khaled" while still guarding against collisions above
                fwd.max(rev * 0.92)
            };

            let raw_col_name = item
                .get("collectionName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let track_count = item.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let collection_id = item
                .get("collectionId")
                .and_then(|v| v.as_u64())
                .map(|id| id.to_string());

            let penalty = variant_and_compilation_penalty(track_name, raw_col_name, title);
            let (clean_album, release_kind) = classify_song_collection(raw_col_name, track_count, track_name);

            // Prefer the song's true studio album over a 1-track single or compilation when both match tightly
            let album_bonus = if release_kind == "album" && !is_generic_compilation(raw_col_name) {
                0.07
            } else if release_kind == "ep" {
                0.03
            } else {
                0.0
            };

            let combined = title_score * 0.62 + artist_score * 0.38 + album_bonus - penalty;
            if title_score >= 0.55 && (target_artist_tokens.is_empty() || artist_score >= 0.48) && combined >= 0.54 {
                let hd_art = art100.replace("100x100bb", "1200x1200bb");
                let cand = StudioCoverMatch {
                    url: hd_art,
                    album: clean_album,
                    album_id: collection_id,
                    release_kind: release_kind.to_string(),
                    score: combined,
                };
                if best.as_ref().map(|b| cand.score > b.score).unwrap_or(true) {
                    best = Some(cand);
                }
            }
        }

        best
    }

    async fn lookup_deezer_studio_cover(
        &self,
        artist: &str,
        title: &str,
    ) -> Option<StudioCoverMatch> {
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
            .get("https://api.deezer.com/search/track")
            .query(&[("q", term.as_str()), ("limit", "6")])
            .timeout(Duration::from_millis(1600))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }

        let json: Value = resp.json().await.ok()?;
        let results = json.get("data")?.as_array()?;

        let target_artist_tokens = tokenize(artist);
        let mut target_title_tokens = tokenize(title);
        let stripped_title: HashSet<String> = target_title_tokens
            .iter()
            .filter(|t| !target_artist_tokens.contains(*t))
            .cloned()
            .collect();
        if !stripped_title.is_empty() {
            target_title_tokens = stripped_title;
        }

        let mut best: Option<StudioCoverMatch> = None;

        for item in results {
            let track_name = item
                .get("title_short")
                .or_else(|| item.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let artist_name = item
                .pointer("/artist/name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let raw_cover = item
                .pointer("/album/cover_xl")
                .or_else(|| item.pointer("/album/cover_big"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if raw_cover.is_empty() || track_name.is_empty() {
                continue;
            }
            if has_persona_collision(artist, artist_name) {
                continue;
            }

            let cand_title_tokens = tokenize(&strip_video_noise(track_name));
            let cand_artist_tokens = tokenize(artist_name);
            let title_score = token_overlap(&target_title_tokens, &cand_title_tokens);
            let artist_score = if target_artist_tokens.is_empty() {
                0.70
            } else {
                let fwd = token_overlap(&target_artist_tokens, &cand_artist_tokens);
                let rev = token_overlap(&cand_artist_tokens, &target_artist_tokens);
                fwd.max(rev * 0.92)
            };

            let raw_col_name = item
                .pointer("/album/title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();

            let penalty = variant_and_compilation_penalty(track_name, raw_col_name, title);
            // Deezer search/track does not always include trackCount: infer single when album title == track title
            let inferred_tc = if !raw_col_name.is_empty()
                && tokenize(raw_col_name) == cand_title_tokens
            {
                1
            } else {
                8
            };
            let (clean_album, release_kind) = classify_song_collection(raw_col_name, inferred_tc, track_name);
            let album_bonus = if release_kind == "album" && !is_generic_compilation(raw_col_name) {
                0.05
            } else {
                0.0
            };

            let combined = title_score * 0.62 + artist_score * 0.38 + album_bonus - penalty;
            if title_score >= 0.55 && (target_artist_tokens.is_empty() || artist_score >= 0.48) && combined >= 0.54 {
                let cand = StudioCoverMatch {
                    url: raw_cover.to_string(),
                    album: clean_album,
                    album_id: None,
                    release_kind: release_kind.to_string(),
                    score: combined,
                };
                if best.as_ref().map(|b| cand.score > b.score).unwrap_or(true) {
                    best = Some(cand);
                }
            }
        }

        best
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

struct StudioCoverMatch {
    url: String,
    album: Option<String>,
    album_id: Option<String>,
    release_kind: String,
    score: f32,
}

fn classify_song_collection(
    raw_collection: &str,
    track_count: u32,
    track_name: &str,
) -> (Option<String>, &'static str) {
    let col = raw_collection.trim();
    if col.is_empty() {
        return (None, "standalone");
    }
    let col_l = col.to_lowercase();
    if col_l == "youtube music" || col_l == "unknown album" || col_l == "a7 music" {
        return (None, "standalone");
    }
    if col_l.ends_with("- single") || col_l.ends_with("(single)") || (track_count > 0 && track_count <= 3) {
        let stripped = col
            .trim_end_matches(" - Single")
            .trim_end_matches(" - single")
            .trim_end_matches(" (Single)")
            .trim();
        let clean = if stripped.is_empty() {
            track_name.trim().to_string()
        } else {
            stripped.to_string()
        };
        return (if clean.is_empty() { None } else { Some(clean) }, "single");
    }
    if col_l.ends_with("- ep") || col_l.ends_with("(ep)") || (4..=6).contains(&track_count) {
        return (Some(col.to_string()), "ep");
    }
    (Some(col.to_string()), "album")
}

fn is_generic_compilation(col_name: &str) -> bool {
    let l = col_name.to_lowercase();
    l.contains("greatest hits")
        || l.contains("best of")
        || l.contains("the essential")
        || l.contains("anthology")
        || l.contains("compilation")
        || l.contains("various artists")
        || l.contains("top hits")
        || l.contains("100% ")
}

fn variant_and_compilation_penalty(
    cand_title: &str,
    cand_col: &str,
    requested_title: &str,
) -> f32 {
    let req_l = requested_title.to_lowercase();
    let cand_l = format!("{} {}", cand_title.to_lowercase(), cand_col.to_lowercase());
    let mut pen = 0.0f32;
    for tag in [
        "karaoke",
        "tribute",
        "made famous by",
        "lullaby",
        "piano version",
        "8-bit",
        "sped up",
        "slowed",
        "nightcore",
        "instrumental",
        "cover",
    ] {
        if cand_l.contains(tag) && !req_l.contains(tag) {
            pen += 0.35;
        }
    }
    if cand_l.contains("remix") && !req_l.contains("remix") {
        pen += 0.14;
    }
    if cand_l.contains("live") && !req_l.contains("live") {
        pen += 0.12;
    }
    if is_generic_compilation(cand_col) {
        pen += 0.08;
    }
    pen
}

fn has_persona_collision(requested_artist: &str, candidate_artist: &str) -> bool {
    let req_l = requested_artist.to_lowercase();
    let cand_l = candidate_artist.to_lowercase();
    if req_l.trim().is_empty() || cand_l.trim().is_empty() {
        return false;
    }
    for prefix in ["dj ", "mc ", "lil ", "big ", "young ", "dr ", "mr ", "el ", "al "] {
        let req_has = req_l.starts_with(prefix) || req_l.contains(&format!(" {prefix}"));
        let cand_has = cand_l.starts_with(prefix) || cand_l.contains(&format!(" {prefix}"));
        if req_has != cand_has {
            return true;
        }
    }
    false
}
