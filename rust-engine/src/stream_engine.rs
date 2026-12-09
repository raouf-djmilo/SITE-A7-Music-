use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use dashmap::DashMap;
use reqwest::Client;
use serde_json::Value;
use tokio::sync::{broadcast, RwLock, Semaphore};

use crate::models::StreamResolution;

const STREAM_CACHE_TTL: Duration = Duration::from_secs(15 * 60);
const NEGATIVE_CACHE_TTL: Duration = Duration::from_secs(3 * 60);
const MAX_STREAM_CACHE: usize = 600;
const CLIENT_ID_TTL: Duration = Duration::from_secs(25 * 60);
const CIRCUIT_FAILURE_THRESHOLD: u32 = 4;
const CIRCUIT_COOLDOWN: Duration = Duration::from_secs(60);
const MAX_CONCURRENT_STREAM_PROBES: usize = 16;

const BROWSER_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const BAD_KEYWORDS: &[&str] = &[
    "instrumental",
    "karaoke",
    "remix",
    "remake",
    "rework",
    "edit",
    "flip",
    "mashup",
    "bootleg",
    "slowed",
    "reverb",
    "nightcore",
    "chipmunk",
    "bass",
    "8d",
    "type beat",
    "beat",
    "cover",
    "tribute",
    "acoustic",
    "piano",
    "guitar",
    "violin",
    "orchestral",
    "acapella",
    "capella",
    "speed up",
    "sped up",
    "pitched",
    "loop",
    "teaser",
    "snippet",
    "preview",
    "live",
    "concert",
    "session",
    "freestyle",
    "parody",
    "reaction",
    "tutorial",
    "extended",
    "mix",
    "medley",
];

pub struct StreamEngine {
    http: Client,
    cache: DashMap<String, (Instant, Duration, StreamResolution)>,
    in_flight: DashMap<String, broadcast::Sender<StreamResolution>>,
    sc_client_id: RwLock<Option<(Instant, String)>>,
    probe_limit: Arc<Semaphore>,
    consecutive_failures: AtomicU32,
    circuit_open_until: RwLock<Option<Instant>>,
}

impl StreamEngine {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            cache: DashMap::with_capacity(128),
            in_flight: DashMap::new(),
            sc_client_id: RwLock::new(None),
            probe_limit: Arc::new(Semaphore::new(MAX_CONCURRENT_STREAM_PROBES)),
            consecutive_failures: AtomicU32::new(0),
            circuit_open_until: RwLock::new(None),
        }
    }

    pub fn cache_len(&self) -> usize {
        self.cache.len()
    }

    pub async fn is_circuit_open(&self) -> bool {
        let guard = self.circuit_open_until.read().await;
        match *guard {
            Some(until) => Instant::now() < until,
            None => false,
        }
    }

    pub fn evict_expired(&self) {
        self.cache
            .retain(|_, (ts, ttl, _)| ts.elapsed() < *ttl);
        if self.cache.len() > MAX_STREAM_CACHE {
            let mut keys: Vec<(String, Instant)> = self
                .cache
                .iter()
                .map(|e| (e.key().clone(), e.value().0))
                .collect();
            keys.sort_by_key(|(_, ts)| *ts);
            let remove_count = self.cache.len().saturating_sub(MAX_STREAM_CACHE / 2);
            for (k, _) in keys.into_iter().take(remove_count) {
                self.cache.remove(&k);
            }
        }
    }

    /// Resolves a direct/HLS background-playable audio URL with bounded TTL cache,
    /// in-flight request coalescing (200 concurrent users -> 1 upstream call),
    /// semaphore concurrency throttling, and automatic circuit breaker protection.
    pub async fn resolve_stream(
        &self,
        video_id: &str,
        title: &str,
        artist: &str,
        duration_sec: u32,
    ) -> StreamResolution {
        let started = Instant::now();
        let clean_vid = video_id.trim();
        let cache_key = if !clean_vid.is_empty() {
            clean_vid.to_string()
        } else {
            format!("{}::{}", artist.trim().to_lowercase(), title.trim().to_lowercase())
        };

        if let Some(entry) = self.cache.get(&cache_key) {
            let (ts, ttl, res) = entry.value();
            if ts.elapsed() < *ttl {
                let mut hit = res.clone();
                hit.cached = true;
                hit.latency_ms = started.elapsed().as_millis() as u64;
                return hit;
            }
        }

        // Fast-path when circuit breaker is open -> instant YouTube fallback (0ms wait)
        if self.is_circuit_open().await {
            return fallback_response(clean_vid, started.elapsed().as_millis() as u64, false);
        }

        // In-flight coalescing so simultaneous requests for the same song share 1 probe
        if let Some(tx) = self.in_flight.get(&cache_key) {
            let mut rx = tx.subscribe();
            drop(tx);
            if let Ok(mut shared) = rx.recv().await {
                shared.cached = true;
                shared.latency_ms = started.elapsed().as_millis() as u64;
                return shared;
            }
        }

        let (tx, _) = broadcast::channel(32);
        self.in_flight.insert(cache_key.clone(), tx.clone());

        let result = self
            .probe_uncached(clean_vid, title, artist, duration_sec, started)
            .await;

        let ttl = if result.stream_url.is_some() {
            STREAM_CACHE_TTL
        } else {
            NEGATIVE_CACHE_TTL
        };
        if self.cache.len() >= MAX_STREAM_CACHE {
            self.evict_expired();
        }
        self.cache.insert(cache_key.clone(), (Instant::now(), ttl, result.clone()));

        let _ = tx.send(result.clone());
        self.in_flight.remove(&cache_key);

        result
    }

    async fn probe_uncached(
        &self,
        video_id: &str,
        title: &str,
        artist: &str,
        duration_sec: u32,
        started: Instant,
    ) -> StreamResolution {
        let _permit = self.probe_limit.acquire().await;
        let (id_artist, id_title) = extract_identity(title, artist);
        let clean_title = clean_track_text(&id_title);
        let clean_artist = clean_track_text(&id_artist);
        if clean_title.len() < 2 {
            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
        }

        let Some(client_id) = self.get_sc_client_id(false).await else {
            self.record_failure().await;
            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
        };

        let query = if clean_artist.len() >= 2 && !clean_title.to_lowercase().contains(&clean_artist.to_lowercase()) {
            format!("{clean_artist} {clean_title}")
        } else {
            clean_title.clone()
        };

        let search_url = format!(
            "https://api-v2.soundcloud.com/search/tracks?q={}&client_id={}&limit=10",
            urlencoding_simple(&query),
            urlencoding_simple(&client_id)
        );

        let resp = self
            .http
            .get(&search_url)
            .header("User-Agent", BROWSER_UA)
            .timeout(Duration::from_millis(2800))
            .send()
            .await;

        let resp = match resp {
            Ok(r) if r.status().as_u16() == 401 || r.status().as_u16() == 403 => {
                // Auto-refresh client_id once
                if let Some(fresh_cid) = self.get_sc_client_id(true).await {
                    let retry_url = format!(
                        "https://api-v2.soundcloud.com/search/tracks?q={}&client_id={}&limit=10",
                        urlencoding_simple(&query),
                        urlencoding_simple(&fresh_cid)
                    );
                    match self
                        .http
                        .get(&retry_url)
                        .header("User-Agent", BROWSER_UA)
                        .timeout(Duration::from_millis(2800))
                        .send()
                        .await
                    {
                        Ok(r2) if r2.status().is_success() => r2,
                        _ => {
                            self.record_failure().await;
                            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
                        }
                    }
                } else {
                    self.record_failure().await;
                    return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
                }
            }
            Ok(r) if r.status().is_success() => r,
            _ => {
                self.record_failure().await;
                return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
            }
        };

        let Ok(json) = resp.json::<Value>().await else {
            self.record_failure().await;
            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
        };

        let Some(collection) = json.get("collection").and_then(|c| c.as_array()) else {
            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
        };

        let target_dur_ms = (duration_sec as u64) * 1000;
        let mut best: Option<(i32, &Value)> = None;
        for item in collection {
            let score = score_sc_match(item, &clean_title, &clean_artist, title, target_dur_ms);
            if score >= 280 {
                if best.map(|(s, _)| score > s).unwrap_or(true) {
                    best = Some((score, item));
                }
            }
        }

        let Some((_, matched)) = best else {
            // Valid API call, just no high-confidence direct audio match
            self.record_success().await;
            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
        };

        let Some(trs) = matched
            .pointer("/media/transcodings")
            .and_then(|v| v.as_array())
        else {
            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
        };

        // Priority: 1) Progressive MP3, 2) HLS AAC MP4, 3) HLS MPEG
        let chosen = trs
            .iter()
            .find(|tr| {
                !tr.get("snipped").and_then(|v| v.as_bool()).unwrap_or(false)
                    && tr.pointer("/format/protocol").and_then(|v| v.as_str()) == Some("progressive")
            })
            .or_else(|| {
                trs.iter().find(|tr| {
                    !tr.get("snipped").and_then(|v| v.as_bool()).unwrap_or(false)
                        && tr.pointer("/format/protocol").and_then(|v| v.as_str()) == Some("hls")
                        && tr
                            .pointer("/format/mime_type")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .contains("mp4")
                })
            })
            .or_else(|| {
                trs.iter().find(|tr| {
                    !tr.get("snipped").and_then(|v| v.as_bool()).unwrap_or(false)
                        && tr.pointer("/format/protocol").and_then(|v| v.as_str()) == Some("hls")
                })
            });

        let Some(tr) = chosen else {
            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
        };
        let Some(tr_url) = tr.get("url").and_then(|v| v.as_str()) else {
            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
        };

        let active_cid = self
            .sc_client_id
            .read()
            .await
            .as_ref()
            .map(|(_, c)| c.clone())
            .unwrap_or(client_id);

        let track_auth = matched
            .get("track_authorization")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let resolve_url = if track_auth.is_empty() {
            format!("{tr_url}?client_id={}", urlencoding_simple(&active_cid))
        } else {
            format!(
                "{tr_url}?client_id={}&track_authorization={}",
                urlencoding_simple(&active_cid),
                urlencoding_simple(track_auth)
            )
        };

        let Ok(r_stream) = self
            .http
            .get(&resolve_url)
            .header("User-Agent", BROWSER_UA)
            .timeout(Duration::from_millis(2500))
            .send()
            .await
        else {
            self.record_failure().await;
            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
        };

        let Ok(stream_json) = r_stream.json::<Value>().await else {
            self.record_failure().await;
            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
        };

        let Some(final_url) = stream_json
            .get("url")
            .and_then(|v| v.as_str())
            .filter(|u| u.starts_with("https://"))
        else {
            return fallback_response(video_id, started.elapsed().as_millis() as u64, false);
        };

        self.record_success().await;

        let protocol = tr
            .pointer("/format/protocol")
            .and_then(|v| v.as_str())
            .unwrap_or("hls");
        let mime = tr
            .pointer("/format/mime_type")
            .and_then(|v| v.as_str())
            .unwrap_or("audio/mp4");
        let is_progressive = protocol == "progressive";
        let matched_dur_sec = matched
            .get("duration")
            .and_then(|v| v.as_u64())
            .map(|ms| (ms / 1000) as u32);

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        StreamResolution {
            schema_version: "2.0".to_string(),
            video_id: video_id.to_string(),
            engine: "a7-rust-axum/2.0".to_string(),
            mode: if is_progressive {
                "direct_audio".to_string()
            } else {
                "hls_audio".to_string()
            },
            source: "direct-cdn".to_string(),
            stream_url: Some(final_url.to_string()),
            mime_type: Some(if is_progressive {
                "audio/mpeg".to_string()
            } else if mime.contains("mp4") {
                "application/vnd.apple.mpegurl".to_string()
            } else {
                mime.to_string()
            }),
            quality_label: Some(if is_progressive {
                "Direct MP3".to_string()
            } else if mime.contains("mp4") {
                "HQ AAC Stream".to_string()
            } else {
                "HQ HLS Audio".to_string()
            }),
            duration_sec: matched_dur_sec,
            background_capable: true,
            expires_at_ms: now_ms + 15 * 60 * 1000,
            cached: false,
            latency_ms: started.elapsed().as_millis() as u64,
        }
    }

    async fn get_sc_client_id(&self, force_refresh: bool) -> Option<String> {
        if !force_refresh {
            let guard = self.sc_client_id.read().await;
            if let Some((ts, cid)) = guard.as_ref() {
                if ts.elapsed() < CLIENT_ID_TTL {
                    return Some(cid.clone());
                }
            }
        }

        let home_html = self
            .http
            .get("https://soundcloud.com/")
            .header("User-Agent", BROWSER_UA)
            .timeout(Duration::from_millis(3200))
            .send()
            .await
            .ok()?
            .text()
            .await
            .ok()?;

        let scripts = extract_sc_asset_scripts(&home_html);
        for script_url in scripts.into_iter().rev().take(4) {
            let Ok(res) = self
                .http
                .get(&script_url)
                .header("User-Agent", BROWSER_UA)
                .timeout(Duration::from_millis(2800))
                .send()
                .await
            else {
                continue;
            };
            let Ok(js) = res.text().await else { continue };
            if let Some(cid) = extract_client_id_from_js(&js) {
                let mut guard = self.sc_client_id.write().await;
                *guard = Some((Instant::now(), cid.clone()));
                return Some(cid);
            }
        }
        None
    }

    async fn record_failure(&self) {
        let count = self.consecutive_failures.fetch_add(1, Ordering::Relaxed) + 1;
        if count >= CIRCUIT_FAILURE_THRESHOLD {
            let mut guard = self.circuit_open_until.write().await;
            *guard = Some(Instant::now() + CIRCUIT_COOLDOWN);
        }
    }

    async fn record_success(&self) {
        self.consecutive_failures.store(0, Ordering::Relaxed);
        let mut guard = self.circuit_open_until.write().await;
        *guard = None;
    }
}

fn fallback_response(video_id: &str, latency_ms: u64, cached: bool) -> StreamResolution {
    StreamResolution {
        schema_version: "2.0".to_string(),
        video_id: video_id.to_string(),
        engine: "a7-rust-axum/2.0".to_string(),
        mode: "youtube_fallback".to_string(),
        source: "youtube-iframe".to_string(),
        stream_url: None,
        mime_type: None,
        quality_label: None,
        duration_sec: None,
        background_capable: false,
        expires_at_ms: 0,
        cached,
        latency_ms,
    }
}

fn extract_sc_asset_scripts(html: &str) -> Vec<String> {
    let mut urls = Vec::new();
    let needle = "src=\"https://a-v2.sndcdn.com/assets/";
    let mut rest = html;
    while let Some(idx) = rest.find(needle) {
        let start = idx + 5;
        let after = &rest[start..];
        if let Some(end) = after.find('"') {
            let url = &after[..end];
            if url.ends_with(".js") {
                urls.push(url.to_string());
            }
            rest = &after[end..];
        } else {
            break;
        }
    }
    urls
}

fn extract_client_id_from_js(js: &str) -> Option<String> {
    for pattern in ["client_id:\"", "client_id: \""] {
        let mut rest = js;
        while let Some(idx) = rest.find(pattern) {
            let after = &rest[idx + pattern.len()..];
            if let Some(end) = after.find('"') {
                let candidate = &after[..end];
                if (20..=40).contains(&candidate.len())
                    && candidate.chars().all(|c| c.is_ascii_alphanumeric())
                {
                    return Some(candidate.to_string());
                }
                rest = &after[end..];
            } else {
                break;
            }
        }
    }
    None
}

fn clean_track_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut paren_depth = 0u32;
    let mut bracket_depth = 0u32;
    for ch in raw.chars() {
        match ch {
            '(' => paren_depth += 1,
            ')' => paren_depth = paren_depth.saturating_sub(1),
            '[' => bracket_depth += 1,
            ']' => bracket_depth = bracket_depth.saturating_sub(1),
            _ if paren_depth == 0 && bracket_depth == 0 => out.push(ch),
            _ => out.push(' '),
        }
    }
    let lower_noise = [
        "official music video",
        "official video",
        "official audio",
        "clip officiel",
        "lyrics",
        "hq audio",
    ];
    let mut cleaned = out;
    for phrase in lower_noise {
        let lower = cleaned.to_lowercase();
        if let Some(pos) = lower.find(phrase) {
            let mut next = String::with_capacity(cleaned.len());
            next.push_str(&cleaned[..pos]);
            next.push(' ');
            next.push_str(&cleaned[pos + phrase.len()..]);
            cleaned = next;
        }
    }
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn normalize_words(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn has_whole_phrase(norm_hay: &str, phrase: &str) -> bool {
    let norm_p = normalize_words(phrase);
    if norm_p.is_empty() {
        return false;
    }
    format!(" {norm_hay} ").contains(&format!(" {norm_p} "))
}

fn strip_featured_clause(s: &str) -> String {
    let lower = s.to_lowercase();
    for marker in [" feat.", " feat ", " ft.", " ft ", " featuring ", " prod."] {
        if let Some(idx) = lower.find(marker) {
            return s[..idx].trim().to_string();
        }
    }
    s.trim().to_string()
}

fn extract_identity(raw_title: &str, raw_artist: &str) -> (String, String) {
    let cleaned_title = clean_track_text(raw_title);
    let cleaned_artist = raw_artist
        .replace("- Topic", "")
        .replace("– Topic", "")
        .replace("VEVO", "")
        .trim()
        .to_string();

    for sep in [" - ", " – ", " — "] {
        if let Some(idx) = cleaned_title.find(sep) {
            let left = cleaned_title[..idx].trim();
            let right = cleaned_title[idx + sep.len()..].trim();
            if left.len() >= 2 && right.len() >= 2 && idx < 56 {
                return (left.to_string(), right.to_string());
            }
        }
    }
    (cleaned_artist, cleaned_title)
}

fn has_artist_prefix_collision(target_artist: &str, candidate_text: &str) -> bool {
    let target_norm = normalize_words(target_artist);
    let cand_norm = normalize_words(candidate_text);
    if target_norm.is_empty() || cand_norm.is_empty() {
        return false;
    }
    let Some(primary) = target_norm.split_whitespace().find(|w| w.len() >= 2) else {
        return false;
    };
    for pfx in ["dj", "mc", "lil", "big", "young", "yung", "mr", "dr"] {
        if target_norm == pfx || target_norm.contains(&format!("{pfx} ")) {
            continue;
        }
        if cand_norm.contains(&format!("{pfx} {primary}")) {
            return true;
        }
    }
    false
}

fn tokenize(s: &str) -> Vec<String> {
    let stop = [
        "feat", "ft", "featuring", "the", "official", "officiel", "audio", "video",
        "visualizer", "clip", "music", "lyrics", "paroles", "hd", "hq", "4k", "topic", "vevo",
    ];
    let mut out: Vec<String> = Vec::new();
    for w in s.to_lowercase().split(|c: char| !c.is_alphanumeric()) {
        if w.len() >= 2 && !stop.contains(&w) && !out.iter().any(|x| x == w) {
            out.push(w.to_string());
        }
    }
    out
}

fn score_sc_match(
    item: &Value,
    target_title: &str,
    target_artist: &str,
    raw_target_title: &str,
    target_dur_ms: u64,
) -> i32 {
    let dur = item.get("duration").and_then(|v| v.as_u64()).unwrap_or(0);
    let policy = item.get("policy").and_then(|v| v.as_str()).unwrap_or("");
    if dur < 45_000 || policy == "SNIP" || policy == "BLOCK" {
        return -9999;
    }
    let Some(trs) = item.pointer("/media/transcodings").and_then(|v| v.as_array()) else {
        return -9999;
    };
    let has_full = trs.iter().any(|tr| {
        !tr.get("snipped").and_then(|v| v.as_bool()).unwrap_or(false)
            && tr.get("url").and_then(|v| v.as_str()).is_some()
    });
    if !has_full {
        return -9999;
    }

    let sc_title = item.get("title").and_then(|v| v.as_str()).unwrap_or("");
    let sc_user = item.pointer("/user/username").and_then(|v| v.as_str()).unwrap_or("");
    let sc_pub_artist = item
        .pointer("/publisher_metadata/artist")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let cand_title_norm = normalize_words(sc_title);
    let orig_norm = normalize_words(&format!("{raw_target_title} {target_artist}"));

    for kw in BAD_KEYWORDS {
        if has_whole_phrase(&cand_title_norm, kw) && !has_whole_phrase(&orig_norm, kw) {
            return -9999;
        }
    }

    if has_artist_prefix_collision(target_artist, &format!("{sc_title} {sc_user} {sc_pub_artist}")) {
        return -9999;
    }

    let mut dur_score: i32 = 0;
    if target_dur_ms > 30_000 {
        let diff_ms = dur.abs_diff(target_dur_ms);
        let diff_ratio = diff_ms as f64 / target_dur_ms as f64;
        if diff_ms > 18_000 && diff_ratio > 0.10 {
            return -9999;
        }
        if diff_ms <= 6_000 {
            dur_score = 130;
        } else if diff_ms <= 12_000 {
            dur_score = 80;
        } else {
            dur_score = 25;
        }
    }

    let artist_words = tokenize(&strip_featured_clause(target_artist));
    let raw_title_words = tokenize(&strip_featured_clause(target_title));
    let pure_title_words: Vec<String> = raw_title_words
        .iter()
        .filter(|w| !artist_words.contains(w))
        .cloned()
        .collect();
    let effective_title = if pure_title_words.is_empty() {
        &raw_title_words
    } else {
        &pure_title_words
    };
    if effective_title.is_empty() {
        return -9999;
    }

    let (cand_id_artist, cand_id_title) = extract_identity(
        sc_title,
        if sc_pub_artist.is_empty() { sc_user } else { sc_pub_artist },
    );
    let cand_full_title = tokenize(&strip_featured_clause(&clean_track_text(sc_title)));
    let cand_pure_title: Vec<String> = tokenize(&strip_featured_clause(&cand_id_title))
        .into_iter()
        .filter(|w| !artist_words.contains(w))
        .collect();
    let cand_pool = if cand_pure_title.is_empty() {
        &cand_full_title
    } else {
        &cand_pure_title
    };

    let title_hits = effective_title
        .iter()
        .filter(|w| cand_full_title.contains(w) || cand_pool.contains(w))
        .count();
    let title_cov = title_hits as f64 / effective_title.len() as f64;
    let req_title_cov = if effective_title.len() <= 3 { 1.0 } else { 0.85 };
    if title_cov < req_title_cov {
        return -9999;
    }

    let matched_in_cand = cand_pool
        .iter()
        .filter(|w| effective_title.contains(w) || raw_title_words.contains(w))
        .count();
    let rev_prec = if cand_pool.is_empty() {
        0.0
    } else {
        matched_in_cand as f64 / cand_pool.len() as f64
    };
    if rev_prec < 0.58 {
        return -9999;
    }

    let mut artist_score: i32 = 0;
    if !artist_words.is_empty() {
        let cand_artist_pool = tokenize(&format!("{sc_pub_artist} {sc_user} {cand_id_artist} {sc_title}"));
        let artist_hits = artist_words.iter().filter(|w| cand_artist_pool.contains(w)).count();
        let artist_cov = artist_hits as f64 / artist_words.len() as f64;
        let req_artist_cov = if artist_words.len() <= 2 { 1.0 } else { 0.80 };
        if artist_cov < req_artist_cov {
            return -9999;
        }
        artist_score = (artist_cov * 120.0).round() as i32;
    } else {
        let clean_phrase = normalize_words(&strip_featured_clause(target_title));
        if clean_phrase.is_empty() || !cand_title_norm.contains(&clean_phrase) {
            return -9999;
        }
        if target_dur_ms > 30_000 && dur.abs_diff(target_dur_ms) > 10_000 {
            return -9999;
        }
    }

    let mut score =
        (title_cov * 160.0).round() as i32 + (rev_prec * 80.0).round() as i32 + artist_score + dur_score;

    let pure_phrase = normalize_words(&strip_featured_clause(target_title));
    if pure_phrase.len() >= 3 && cand_title_norm.contains(&pure_phrase) {
        score += 75;
    }
    let is_verified = item.pointer("/user/verified").and_then(|v| v.as_bool()).unwrap_or(false)
        || item.pointer("/publisher_metadata/isrc").and_then(|v| v.as_str()).is_some();
    if is_verified {
        score += 45;
    }

    let has_prog = trs.iter().any(|tr| {
        tr.pointer("/format/protocol").and_then(|v| v.as_str()) == Some("progressive")
            && !tr.get("snipped").and_then(|v| v.as_bool()).unwrap_or(false)
    });
    let has_hls_mp4 = trs.iter().any(|tr| {
        tr.pointer("/format/protocol").and_then(|v| v.as_str()) == Some("hls")
            && tr
                .pointer("/format/mime_type")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .contains("mp4")
            && !tr.get("snipped").and_then(|v| v.as_bool()).unwrap_or(false)
    });
    if has_prog {
        score += 35;
    } else if has_hls_mp4 {
        score += 28;
    }

    score
}

fn urlencoding_simple(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}
