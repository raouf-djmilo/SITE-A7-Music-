use std::sync::Arc;
use std::time::{Duration, Instant};

use dashmap::DashMap;
use reqwest::Client;
use serde_json::{json, Value};
use tokio::sync::{broadcast, RwLock, Semaphore};

use crate::color_engine::derive_palette;
use crate::cover_engine::{classify_video_source, CoverEngine};
use crate::models::{
    AlbumDetailResponse, ArtistProfileResponse, CoverResolution, EditorialSpotlight,
    HomeFeedResponse, PlaylistDetailResponse, RadioStation, Shelf, StructuredSearchResponse, Track,
};
use crate::search_engine::SearchEngine;

const CACHE_TTL: Duration = Duration::from_secs(600);
const MAX_CACHE_ENTRIES: usize = 500;
const MAX_CONCURRENT_UPSTREAM: usize = 24;

pub struct MusicEngine {
    http: Client,
    covers: Arc<CoverEngine>,
    search_engine: Arc<SearchEngine>,
    search_cache: DashMap<String, (Instant, Vec<Track>)>,
    in_flight: DashMap<String, broadcast::Sender<Vec<Track>>>,
    upstream_limit: Arc<Semaphore>,
    home_cache: Arc<RwLock<HomeFeedResponse>>,
}

impl MusicEngine {
    pub fn new() -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(6))
            .pool_max_idle_per_host(32)
            .tcp_keepalive(Duration::from_secs(60))
            .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36")
            .build()
            .expect("failed to build reqwest HTTP client");

        let covers = Arc::new(CoverEngine::new(http.clone()));
        let search_engine = Arc::new(SearchEngine::new(http.clone(), Arc::clone(&covers)));
        let home_cache = Arc::new(RwLock::new(build_home_feed(curated_tracks())));

        // Warm HD studio cover art for curated home tracks in background at startup
        let covers_bg = Arc::clone(&covers);
        let home_bg = Arc::clone(&home_cache);
        tokio::spawn(async move {
            let mut tracks = curated_tracks();
            covers_bg.enrich_tracks(&mut tracks, 3500).await;
            let enriched_feed = build_home_feed(tracks);
            let mut guard = home_bg.write().await;
            *guard = enriched_feed;
        });

        Self {
            http,
            covers,
            search_engine,
            search_cache: DashMap::with_capacity(128),
            in_flight: DashMap::new(),
            upstream_limit: Arc::new(Semaphore::new(MAX_CONCURRENT_UPSTREAM)),
            home_cache,
        }
    }

    pub fn cache_len(&self) -> usize {
        self.search_cache.len() + self.covers.cache_len() + self.search_engine.cache_len()
    }

    pub async fn resolve_cover(
        &self,
        video_id: &str,
        title: &str,
        artist: &str,
    ) -> CoverResolution {
        self.covers.resolve_cover(video_id, title, artist).await
    }

    pub async fn search_structured(&self, query: &str) -> StructuredSearchResponse {
        self.search_engine.search_structured(query).await
    }

    pub async fn artist_profile(
        &self,
        name: &str,
        channel_id: Option<&str>,
    ) -> ArtistProfileResponse {
        self.search_engine.artist_profile(name, channel_id).await
    }

    pub async fn album_detail(
        &self,
        title: &str,
        artist: &str,
        collection_id: Option<&str>,
    ) -> AlbumDetailResponse {
        self.search_engine
            .album_detail(title, artist, collection_id)
            .await
    }

    pub async fn playlist_detail(
        &self,
        id: &str,
        title: &str,
        curator: &str,
    ) -> PlaylistDetailResponse {
        self.search_engine
            .playlist_detail(id, title, curator)
            .await
    }

    /// High-concurrency YouTube InnerTube search with DashMap bounded TTL cache,
    /// in-flight request coalescing, semaphore throttling, and parallel HD studio cover enrichment.
    pub async fn search(&self, raw_query: &str, limit: usize) -> (Vec<Track>, bool) {
        let normalized = raw_query.trim().to_lowercase();
        if normalized.is_empty() {
            let feed = self.home_cache.read().await;
            return (feed.quick_picks.iter().take(limit).cloned().collect(), true);
        }

        if let Some(entry) = self.search_cache.get(&normalized) {
            let (ts, tracks) = entry.value();
            if ts.elapsed() < CACHE_TTL {
                return (tracks.iter().take(limit).cloned().collect(), true);
            }
        }

        if let Some(tx) = self.in_flight.get(&normalized) {
            let mut rx = tx.subscribe();
            drop(tx);
            if let Ok(tracks) = rx.recv().await {
                return (tracks.into_iter().take(limit).collect(), true);
            }
        }

        let (tx, _) = broadcast::channel(16);
        self.in_flight.insert(normalized.clone(), tx.clone());

        let result = self.fetch_upstream(raw_query, &normalized, limit).await;
        let _ = tx.send(result.clone());
        self.in_flight.remove(&normalized);

        (result.into_iter().take(limit).collect(), false)
    }

    async fn fetch_upstream(&self, raw_query: &str, normalized: &str, limit: usize) -> Vec<Track> {
        let _permit = self.upstream_limit.acquire().await;

        let music_query = if normalized.contains("music")
            || normalized.contains("audio")
            || normalized.contains("song")
        {
            raw_query.trim().to_string()
        } else {
            format!("{} official audio", raw_query.trim())
        };

        let payload = json!({
            "context": {
                "client": {
                    "clientName": "WEB",
                    "clientVersion": "2.20250101.00.00",
                    "hl": "en",
                    "gl": "US"
                }
            },
            "query": music_query
        });

        let mut parsed = match self
            .http
            .post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false")
            .json(&payload)
            .send()
            .await
        {
            Ok(resp) => match resp.json::<Value>().await {
                Ok(json_body) => extract_innertube_tracks(&json_body, limit.max(20)),
                Err(_) => Vec::new(),
            },
            Err(_) => Vec::new(),
        };

        if !parsed.is_empty() {
            // Fast concurrent HD cover art enrichment within 950ms budget
            self.covers.enrich_tracks(&mut parsed, 950).await;

            if self.search_cache.len() >= MAX_CACHE_ENTRIES {
                self.search_cache
                    .retain(|_, (ts, _)| ts.elapsed() < CACHE_TTL);
                if self.search_cache.len() >= MAX_CACHE_ENTRIES {
                    if let Some(first_key) = self.search_cache.iter().next().map(|e| e.key().clone()) {
                        self.search_cache.remove(&first_key);
                    }
                }
            }
            self.search_cache
                .insert(normalized.to_string(), (Instant::now(), parsed.clone()));
            return parsed;
        }

        curated_tracks()
            .into_iter()
            .filter(|t| {
                t.title.to_lowercase().contains(normalized)
                    || t.artist.to_lowercase().contains(normalized)
                    || t.category.to_lowercase().contains(normalized)
            })
            .collect()
    }

    pub async fn radio(&self, seed: &str, mood: &str) -> Vec<Track> {
        let query = if !seed.trim().is_empty() {
            format!("{} mix music", seed.trim())
        } else {
            match mood {
                "rai" => "Algerian Rai Soolking Djalil Palermo hits".to_string(),
                "energy" => "electronic high energy workout music mix".to_string(),
                "chill" => "chill lofi synthwave evening music".to_string(),
                "focus" => "deep focus ambient electronic instrumental".to_string(),
                _ => "top pop electronic hits official audio".to_string(),
            }
        };

        let (mut results, _) = self.search(&query, 14).await;
        if results.len() < 6 {
            let feed = self.home_cache.read().await;
            results.extend(feed.quick_picks.clone());
        }
        results
    }

    pub async fn home_feed(&self) -> HomeFeedResponse {
        self.home_cache.read().await.clone()
    }
}

fn build_home_feed(curated: Vec<Track>) -> HomeFeedResponse {
    let rai: Vec<Track> = curated.iter().filter(|t| t.category == "rai").cloned().collect();
    let energy: Vec<Track> = curated
        .iter()
        .filter(|t| t.category == "running" || t.category == "cardio")
        .cloned()
        .collect();
    let chill: Vec<Track> = curated
        .iter()
        .filter(|t| t.category == "walking" || t.category == "focus")
        .cloned()
        .collect();

    let maghreb_cover = rai
        .first()
        .map(|t| t.thumbnail.clone())
        .unwrap_or_else(|| "https://i.ytimg.com/vi/sLfqapBIqME/hqdefault.jpg".to_string());
    let cadence_cover = energy
        .first()
        .map(|t| t.thumbnail.clone())
        .unwrap_or_else(|| "https://i.ytimg.com/vi/K4DyBUG242c/hqdefault.jpg".to_string());

    let spotlights = vec![
        EditorialSpotlight {
            id: "spotlight-maghreb".to_string(),
            kicker: "Featured Essentials".to_string(),
            title: "Algerian Raï & Maghreb Pulse".to_string(),
            subtitle: "Modern North African anthems for Liquid Glass listening.".to_string(),
            cover: maghreb_cover,
            accent: "#FA243C".to_string(),
            seed_track_id: "sLfqapBIqME".to_string(),
            tracks: rai.clone(),
        },
        EditorialSpotlight {
            id: "spotlight-cadence".to_string(),
            kicker: "A7 Spatial Mix".to_string(),
            title: "High-Cadence Electronic".to_string(),
            subtitle: "Crisp electronic anthems from the A7 Music catalog.".to_string(),
            cover: cadence_cover,
            accent: "#0071E3".to_string(),
            seed_track_id: "K4DyBUG242c".to_string(),
            tracks: energy.clone(),
        },
    ];

    let shelves = vec![
        Shelf {
            id: "shelf-rai".to_string(),
            title: "New This Week".to_string(),
            subtitle: "Maghreb & Raï selections".to_string(),
            tracks: rai,
        },
        Shelf {
            id: "shelf-energy".to_string(),
            title: "Recent Releases".to_string(),
            subtitle: "Electronic & high-cadence hits".to_string(),
            tracks: energy,
        },
        Shelf {
            id: "shelf-chill".to_string(),
            title: "Focus & Recovery".to_string(),
            subtitle: "Atmospheric chill grooves".to_string(),
            tracks: chill,
        },
    ];

    let stations = vec![
        RadioStation {
            id: "station-a7-one".to_string(),
            title: "A7 Music 1".to_string(),
            subtitle: "Global hits, Raï, and new discoveries".to_string(),
            mood: "hits".to_string(),
            query: "top music hits 2025 official audio".to_string(),
            gradient: "linear-gradient(135deg, #FA243C 0%, #FF375F 50%, #7C3AED 100%)".to_string(),
            seed_video_id: "sLfqapBIqME".to_string(),
        },
        RadioStation {
            id: "station-rai".to_string(),
            title: "Algiers Night Radio".to_string(),
            subtitle: "Continuous Raï & Maghreb urban mix".to_string(),
            mood: "rai".to_string(),
            query: "Soolking Djalil Palermo Algerian Rai music".to_string(),
            gradient: "linear-gradient(135deg, #F97316 0%, #FA243C 55%, #BE123C 100%)".to_string(),
            seed_video_id: "vU6qmNxOa44".to_string(),
        },
        RadioStation {
            id: "station-pulse".to_string(),
            title: "Cadence Pulse".to_string(),
            subtitle: "High-energy electronic & drive".to_string(),
            mood: "energy".to_string(),
            query: "Elektronomia Cartoon Warriyo NCS electronic".to_string(),
            gradient: "linear-gradient(135deg, #0071E3 0%, #2997FF 55%, #4F46E5 100%)".to_string(),
            seed_video_id: "K4DyBUG242c".to_string(),
        },
        RadioStation {
            id: "station-glass".to_string(),
            title: "Liquid Focus".to_string(),
            subtitle: "Ambient chill & studio clarity".to_string(),
            mood: "focus".to_string(),
            query: "chill electronic ambient study music".to_string(),
            gradient: "linear-gradient(135deg, #10B981 0%, #0EA5E9 55%, #0284C7 100%)".to_string(),
            seed_video_id: "SHFTHDncw0g".to_string(),
        },
    ];

    HomeFeedResponse {
        engine: "a7-rust-axum/1.2".to_string(),
        spotlights,
        quick_picks: curated,
        shelves,
        stations,
    }
}

fn curated_tracks() -> Vec<Track> {
    let specs = [
        ("sLfqapBIqME", "Suavemente", "Soolking", "Maghreb Essentials", 228, "rai", Some(138)),
        ("vU6qmNxOa44", "Courage", "Djalil Palermo", "Algiers Sessions", 205, "rai", Some(130)),
        ("r2Y2D-4cAdk", "Bébé allô", "Soolking", "Single", 302, "rai", Some(124)),
        ("z_Llfr0Ca3s", "Rockstar", "Soolking", "Single", 203, "rai", Some(132)),
        ("K4DyBUG242c", "On & On (feat. Daniel Levi)", "Cartoon & Jéja", "NCS Essentials", 208, "running", Some(160)),
        ("TW9d8vYrVFQ", "Sky High", "Elektronomia", "Cadence Vol. 1", 238, "running", Some(160)),
        ("TN_8D-79BZg", "Puzzle (High Cadence)", "RetroVision", "Cadence Vol. 1", 170, "running", Some(150)),
        ("jK2aIUmmdP4", "My Heart", "Different Heaven & EH!DE", "Electronic Drive", 267, "cardio", Some(145)),
        ("J2X5mJ3HDYE", "Invincible", "DEAF KEV", "Electronic Drive", 273, "cardio", Some(140)),
        ("yJg-Y5byMMw", "Mortals (feat. Laura Brehm)", "Warriyo", "Power Cadence", 230, "cardio", Some(140)),
        ("3nQNiWdeH2Q", "Heroes Tonight (feat. Johnning)", "Janji", "NCS Essentials", 208, "cardio", Some(138)),
        ("SHFTHDncw0g", "Dreams", "Lost Sky", "Walking Stride", 216, "walking", Some(120)),
        ("6FNHe3kf8_s", "Nekozilla", "Different Heaven", "Cool Down", 165, "focus", Some(128)),
    ];

    specs
        .into_iter()
        .map(|(vid, title, artist, album, sec, cat, bpm)| Track {
            id: vid.to_string(),
            video_id: vid.to_string(),
            title: title.to_string(),
            artist: artist.to_string(),
            channel_id: None,
            album: Some(album.to_string()),
            release_year: None,
            thumbnail: format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"),
            duration_sec: sec,
            duration_label: format_duration(sec),
            category: cat.to_string(),
            bpm,
            is_official: true,
            artwork_source: Some("fallback".to_string()),
            is_square_art: Some(false),
            source_kind: Some("official_video".to_string()),
            track_number: None,
            explicit: None,
            channel_verified: Some(true),
            channel_kind: Some("verified_artist".to_string()),
            palette: derive_palette(vid, cat),
        })
        .collect()
}

fn extract_innertube_tracks(root: &Value, limit: usize) -> Vec<Track> {
    let mut out = Vec::new();
    let sections = root
        .pointer("/contents/twoColumnSearchResultsRenderer/primaryContents/sectionListRenderer/contents")
        .and_then(|v| v.as_array());

    let Some(sections) = sections else {
        return out;
    };

    for section in sections {
        let Some(items) = section
            .pointer("/itemSectionRenderer/contents")
            .and_then(|v| v.as_array())
        else {
            continue;
        };

        for item in items {
            if out.len() >= limit {
                return out;
            }
            let Some(v) = item.get("videoRenderer") else {
                continue;
            };
            let Some(video_id) = v.get("videoId").and_then(|s| s.as_str()) else {
                continue;
            };
            let Some(title) = v.pointer("/title/runs/0/text").and_then(|s| s.as_str()) else {
                continue;
            };
            let artist = v
                .pointer("/ownerText/runs/0/text")
                .and_then(|s| s.as_str())
                .unwrap_or("Unknown Artist");
            let channel_id = v
                .pointer("/ownerText/runs/0/navigationEndpoint/browseEndpoint/browseId")
                .and_then(|s| s.as_str())
                .map(|s| s.to_string());
            let dur_label = v
                .pointer("/lengthText/simpleText")
                .and_then(|s| s.as_str())
                .unwrap_or("3:30");

            let duration_sec = parse_duration_seconds(dur_label);
            if duration_sec == 0 || duration_sec > 900 {
                continue;
            }

            let source_kind = classify_video_source(title, artist);
            let is_official = source_kind != "unofficial_upload";

            out.push(Track {
                id: video_id.to_string(),
                video_id: video_id.to_string(),
                title: title.to_string(),
                artist: artist.to_string(),
                channel_id,
                album: Some("YouTube Music".to_string()),
                release_year: None,
                thumbnail: format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"),
                duration_sec,
                duration_label: dur_label.to_string(),
                category: "search".to_string(),
                bpm: None,
                is_official,
                artwork_source: Some("fallback".to_string()),
                is_square_art: Some(false),
                source_kind: Some(source_kind.to_string()),
                track_number: None,
                explicit: None,
                channel_verified: None,
                channel_kind: None,
                palette: derive_palette(video_id, "search"),
            });
        }
    }

    out
}

fn parse_duration_seconds(label: &str) -> u32 {
    let parts: Vec<u32> = label
        .split(':')
        .filter_map(|p| p.trim().parse::<u32>().ok())
        .collect();
    match parts.as_slice() {
        [m, s] => m * 60 + s,
        [h, m, s] => h * 3600 + m * 60 + s,
        _ => 0,
    }
}

fn format_duration(sec: u32) -> String {
    format!("{}:{:02}", sec / 60, sec % 60)
}
