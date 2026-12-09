use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use dashmap::DashMap;
use reqwest::Client;
use serde_json::{json, Value};
use tokio::sync::{broadcast, Semaphore};

use crate::channel_engine::{
    browse_youtube_channel_deep, classify_youtube_channel, merge_and_disambiguate_channels,
    normalize_channel_text, normalize_https_url, parse_playlist_node, parse_video_node,
    pick_best_exact_channel, strict_channel_track_score, strict_track_belongs_to_channel,
    upgrade_yt_avatar,
};
use crate::collection_engine::{
    browse_youtube_playlist, canonical_release_key, dedupe_artist_releases,
    format_full_duration_label, format_long_release_date, strict_album_track_match,
    strict_album_video_match, CatalogTrackMeta,
};
use crate::color_engine::derive_palette;
use crate::cover_engine::CoverEngine;
use crate::models::{
    AlbumDetailResponse, AlbumResult, ArtistProfileResponse, ArtistResult, PlaylistDetailResponse,
    PlaylistResult, SearchSuggestEntity, SearchSuggestResponse, StructuredSearchResponse,
    TopResultItem, Track,
};

const CACHE_TTL: Duration = Duration::from_secs(600);
const SUGGEST_CACHE_TTL: Duration = Duration::from_secs(300);
const MAX_CACHE_ENTRIES: usize = 400;
const MAX_CONCURRENT_SEARCHES: usize = 24;
const YT_CHANNEL_SEARCH_PARAMS: &str = "EgIQAg==";

pub struct SearchEngine {
    http: Client,
    covers: Arc<CoverEngine>,
    structured_cache: DashMap<String, (Instant, StructuredSearchResponse)>,
    suggest_cache: DashMap<String, (Instant, SearchSuggestResponse)>,
    artist_cache: DashMap<String, (Instant, ArtistProfileResponse)>,
    album_cache: DashMap<String, (Instant, AlbumDetailResponse)>,
    playlist_cache: DashMap<String, (Instant, PlaylistDetailResponse)>,
    in_flight_structured: DashMap<String, broadcast::Sender<StructuredSearchResponse>>,
    in_flight_suggest: DashMap<String, broadcast::Sender<SearchSuggestResponse>>,
    in_flight_artist: DashMap<String, broadcast::Sender<ArtistProfileResponse>>,
    in_flight_album: DashMap<String, broadcast::Sender<AlbumDetailResponse>>,
    in_flight_playlist: DashMap<String, broadcast::Sender<PlaylistDetailResponse>>,
    limit: Arc<Semaphore>,
}

impl SearchEngine {
    pub fn new(http: Client, covers: Arc<CoverEngine>) -> Self {
        Self {
            http,
            covers,
            structured_cache: DashMap::with_capacity(128),
            suggest_cache: DashMap::with_capacity(256),
            artist_cache: DashMap::with_capacity(64),
            album_cache: DashMap::with_capacity(64),
            playlist_cache: DashMap::with_capacity(64),
            in_flight_structured: DashMap::new(),
            in_flight_suggest: DashMap::new(),
            in_flight_artist: DashMap::new(),
            in_flight_album: DashMap::new(),
            in_flight_playlist: DashMap::new(),
            limit: Arc::new(Semaphore::new(MAX_CONCURRENT_SEARCHES)),
        }
    }

    pub fn cache_len(&self) -> usize {
        self.structured_cache.len()
            + self.suggest_cache.len()
            + self.artist_cache.len()
            + self.album_cache.len()
            + self.playlist_cache.len()
    }

    pub fn evict_expired(&self) {
        self.structured_cache
            .retain(|_, (ts, _)| ts.elapsed() < CACHE_TTL);
        self.suggest_cache
            .retain(|_, (ts, _)| ts.elapsed() < SUGGEST_CACHE_TTL);
        self.artist_cache
            .retain(|_, (ts, _)| ts.elapsed() < CACHE_TTL);
        self.album_cache
            .retain(|_, (ts, _)| ts.elapsed() < CACHE_TTL);
        self.playlist_cache
            .retain(|_, (ts, _)| ts.elapsed() < CACHE_TTL);
    }

    pub async fn suggest_search(&self, raw_query: &str) -> SearchSuggestResponse {
        let started = Instant::now();
        let trimmed = raw_query.trim();
        let key = trimmed.to_lowercase();
        if key.is_empty() {
            return SearchSuggestResponse {
                engine: "a7-rust-axum/2.3".to_string(),
                query: String::new(),
                cached: true,
                latency_ms: 0,
                queries: Vec::new(),
                items: Vec::new(),
            };
        }

        if let Some(entry) = self.suggest_cache.get(&key) {
            let (ts, data) = entry.value();
            if ts.elapsed() < SUGGEST_CACHE_TTL {
                let mut hit = data.clone();
                hit.cached = true;
                hit.latency_ms = started.elapsed().as_millis() as u64;
                return hit;
            }
        }

        if let Some(tx) = self.in_flight_suggest.get(&key) {
            let mut rx = tx.subscribe();
            drop(tx);
            if let Ok(mut hit) = rx.recv().await {
                hit.cached = true;
                hit.latency_ms = started.elapsed().as_millis() as u64;
                return hit;
            }
        }

        let (tx, _) = broadcast::channel(16);
        self.in_flight_suggest.insert(key.clone(), tx.clone());

        let result = self.run_suggest_search(trimmed, started).await;
        let _ = tx.send(result.clone());
        self.in_flight_suggest.remove(&key);

        if self.suggest_cache.len() >= MAX_CACHE_ENTRIES {
            self.suggest_cache
                .retain(|_, (ts, _)| ts.elapsed() < SUGGEST_CACHE_TTL);
        }
        self.suggest_cache
            .insert(key, (Instant::now(), result.clone()));
        result
    }

    async fn run_suggest_search(&self, query: &str, started: Instant) -> SearchSuggestResponse {
        let _permit = self.limit.acquire().await;
        let q_clean = query.trim().trim_start_matches('@');
        let (queries, deezer_artists, itunes_entities) = tokio::join!(
            self.fetch_youtube_autocomplete(q_clean),
            self.fetch_deezer_artists(q_clean, 4),
            self.fetch_itunes_suggest_entities(q_clean),
        );

        let artist_entities: Vec<SearchSuggestEntity> = deezer_artists
            .into_iter()
            .map(|a| SearchSuggestEntity {
                kind: "artist".to_string(),
                id: a.id,
                title: a.name.clone(),
                subtitle: "Artist".to_string(),
                image: a.avatar,
                artist: a.name,
                album: None,
                explicit: None,
                collection_id: None,
                track: None,
            })
            .collect();

        // Interleave top artist -> top 2 songs -> next artist -> remaining songs & albums (Apple Music feel)
        let mut items: Vec<SearchSuggestEntity> = Vec::with_capacity(9);
        let mut seen: HashSet<String> = HashSet::new();
        let mut a_iter = artist_entities.into_iter();
        let mut e_iter = itunes_entities.into_iter();

        if let Some(first_artist) = a_iter.next() {
            if seen.insert(format!("artist:{}", normalize_text(&first_artist.title))) {
                items.push(first_artist);
            }
        }
        for _ in 0..2 {
            if let Some(ent) = e_iter.next() {
                if seen.insert(format!("{}:{}:{}", ent.kind, normalize_text(&ent.title), normalize_text(&ent.artist))) {
                    items.push(ent);
                }
            }
        }
        if let Some(second_artist) = a_iter.next() {
            if seen.insert(format!("artist:{}", normalize_text(&second_artist.title))) {
                items.push(second_artist);
            }
        }
        for ent in e_iter {
            if items.len() >= 8 {
                break;
            }
            if seen.insert(format!("{}:{}:{}", ent.kind, normalize_text(&ent.title), normalize_text(&ent.artist))) {
                items.push(ent);
            }
        }
        for art in a_iter {
            if items.len() >= 9 {
                break;
            }
            if seen.insert(format!("artist:{}", normalize_text(&art.title))) {
                items.push(art);
            }
        }

        SearchSuggestResponse {
            engine: "a7-rust-axum/2.3".to_string(),
            query: query.to_string(),
            cached: false,
            latency_ms: started.elapsed().as_millis() as u64,
            queries,
            items,
        }
    }

    pub async fn search_structured(&self, raw_query: &str) -> StructuredSearchResponse {
        let started = Instant::now();
        let trimmed = raw_query.trim();
        let key = trimmed.to_lowercase();

        if let Some(entry) = self.structured_cache.get(&key) {
            let (ts, data) = entry.value();
            if ts.elapsed() < CACHE_TTL {
                let mut hit = data.clone();
                hit.cached = true;
                hit.latency_ms = started.elapsed().as_millis() as u64;
                return hit;
            }
        }

        if let Some(tx) = self.in_flight_structured.get(&key) {
            let mut rx = tx.subscribe();
            drop(tx);
            if let Ok(mut hit) = rx.recv().await {
                hit.cached = true;
                hit.latency_ms = started.elapsed().as_millis() as u64;
                return hit;
            }
        }

        let (tx, _) = broadcast::channel(16);
        self.in_flight_structured.insert(key.clone(), tx.clone());

        let result = self.run_structured_search(trimmed, started).await;
        let _ = tx.send(result.clone());
        self.in_flight_structured.remove(&key);

        if self.structured_cache.len() >= MAX_CACHE_ENTRIES {
            self.structured_cache
                .retain(|_, (ts, _)| ts.elapsed() < CACHE_TTL);
        }
        self.structured_cache
            .insert(key, (Instant::now(), result.clone()));

        result
    }

    async fn run_structured_search(
        &self,
        query: &str,
        started: Instant,
    ) -> StructuredSearchResponse {
        let _permit = self.limit.acquire().await;

        let q_clean = query.trim().trim_start_matches('@');
        let (yt_raw, yt_channels, catalog_artists, catalog_albums, ytm_albums, deezer_artists, shorts) = tokio::join!(
            self.fetch_youtube_entities(query, None),
            self.fetch_youtube_channels(query),
            self.fetch_catalog_artists(q_clean),
            self.fetch_catalog_albums(q_clean),
            self.fetch_ytmusic_albums(q_clean, 16),
            self.fetch_deezer_artists(q_clean, 8),
            self.fetch_youtube_shorts(query),
        );

        let (mut yt_inline_artists, yt_playlists, mut yt_songs, mut yt_videos) = yt_raw;
        yt_inline_artists.extend(yt_channels);

        self.covers.enrich_tracks(&mut yt_songs, 850).await;

        let mut artists =
            merge_and_disambiguate_channels(query, yt_inline_artists, &catalog_artists);
        merge_deezer_portraits(&mut artists, deezer_artists);

        annotate_tracks_with_channels(&mut yt_songs, &artists);
        annotate_tracks_with_channels(&mut yt_videos, &artists);

        let q_norm = normalize_text(q_clean);
        yt_songs.sort_by(|a, b| {
            let sa = score_track_relevance(a, &q_norm, &artists);
            let sb = score_track_relevance(b, &q_norm, &artists);
            sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
        });

        let mut albums = merge_search_albums(catalog_albums, ytm_albums);
        albums.sort_by(|a, b| {
            let sa = score_album_relevance(a, &q_norm, &artists, &yt_songs);
            let sb = score_album_relevance(b, &q_norm, &artists, &yt_songs);
            sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
        });
        albums.truncate(20);

        let mut playlists = yt_playlists;
        playlists.truncate(8);

        let top_results = build_top_results_grid(query, &artists, &albums, &yt_songs);
        let top_result = top_results
            .first()
            .cloned()
            .or_else(|| compute_top_result(query, &artists, &albums, &yt_songs));
        self.covers.enrich_tracks(&mut yt_videos, 450).await;

        StructuredSearchResponse {
            engine: "a7-rust-axum/2.3".to_string(),
            query: query.to_string(),
            cached: false,
            latency_ms: started.elapsed().as_millis() as u64,
            top_result,
            top_results,
            artists,
            albums,
            playlists,
            songs: yt_songs,
            videos: yt_videos,
            shorts,
        }
    }

    pub async fn artist_profile(
        &self,
        name: &str,
        channel_id: Option<&str>,
    ) -> ArtistProfileResponse {
        let key = format!(
            "{}::{}",
            name.trim().to_lowercase(),
            channel_id.unwrap_or("").trim().to_lowercase()
        );

        if let Some(entry) = self.artist_cache.get(&key) {
            let (ts, data) = entry.value();
            if ts.elapsed() < CACHE_TTL {
                let mut hit = data.clone();
                hit.cached = true;
                return hit;
            }
        }

        if let Some(tx) = self.in_flight_artist.get(&key) {
            let mut rx = tx.subscribe();
            drop(tx);
            if let Ok(mut hit) = rx.recv().await {
                hit.cached = true;
                return hit;
            }
        }

        let (tx, _) = broadcast::channel(16);
        self.in_flight_artist.insert(key.clone(), tx.clone());

        let result = self.build_artist_profile(name.trim(), channel_id).await;
        let _ = tx.send(result.clone());
        self.in_flight_artist.remove(&key);

        if self.artist_cache.len() >= MAX_CACHE_ENTRIES {
            self.artist_cache
                .retain(|_, (ts, _)| ts.elapsed() < CACHE_TTL);
        }
        self.artist_cache
            .insert(key, (Instant::now(), result.clone()));
        result
    }

    async fn build_artist_profile(
        &self,
        artist_name: &str,
        requested_channel_id: Option<&str>,
    ) -> ArtistProfileResponse {
        let _permit = self.limit.acquire().await;

        // 1. Resolve exact real YouTube channel identity first (handles homonyms + subscriber rank)
        let discovered_channels = self.fetch_youtube_channels(artist_name).await;
        let requested_cid = requested_channel_id.filter(|s| !s.trim().is_empty());
        let matched_channel = if let Some(req_id) = requested_cid {
            discovered_channels
                .iter()
                .find(|c| c.channel_id.as_deref() == Some(req_id))
                .cloned()
        } else {
            pick_best_exact_channel(artist_name, &discovered_channels)
        };

        let resolved_channel_id = requested_cid
            .map(|s| s.to_string())
            .or_else(|| matched_channel.as_ref().and_then(|c| c.channel_id.clone()));

        let resolved_name = matched_channel
            .as_ref()
            .map(|c| c.name.clone())
            .unwrap_or_else(|| artist_name.to_string());

        let ranked_channels =
            merge_and_disambiguate_channels(&resolved_name, discovered_channels, &[]);
        let top_homonym_cid = ranked_channels
            .iter()
            .find(|c| {
                normalize_channel_text(&c.name) == normalize_channel_text(&resolved_name)
                    && c.verification_tier.as_deref() == Some("official_artist")
            })
            .and_then(|c| c.channel_id.clone());

        // 2. Deep channel browse (Home + Videos + Playlists tabs strictly bound to resolved_channel_id)
        let handle_hint = matched_channel
            .as_ref()
            .and_then(|c| c.channel_handle.clone())
            .unwrap_or_default();
        let search_seed = if !handle_hint.is_empty() {
            format!("{resolved_name} {handle_hint}")
        } else {
            format!("{resolved_name} official audio")
        };

        let (browse_opt, yt_songs_raw) = tokio::join!(
            async {
                if let Some(cid) = resolved_channel_id.as_deref() {
                    browse_youtube_channel_deep(&self.http, cid).await
                } else {
                    None
                }
            },
            self.fetch_youtube_entities(&search_seed, None),
        );

        let final_name = browse_opt
            .as_ref()
            .and_then(|b| b.name.clone())
            .unwrap_or_else(|| resolved_name.clone());
        let norm_artist = normalize_channel_text(&final_name);

        let handle = browse_opt
            .as_ref()
            .and_then(|b| b.handle.clone())
            .or_else(|| matched_channel.as_ref().and_then(|c| c.channel_handle.clone()));
        let subscriber_label = browse_opt
            .as_ref()
            .and_then(|b| b.subscribers.clone())
            .or_else(|| matched_channel.as_ref().and_then(|c| c.subscriber_label.clone()));
        let bio = browse_opt.as_ref().and_then(|b| b.bio.clone());

        let is_oac = browse_opt
            .as_ref()
            .map(|b| b.is_official_artist)
            .or_else(|| {
                matched_channel
                    .as_ref()
                    .map(|c| c.channel_kind == "verified_artist")
            })
            .unwrap_or(false);
        let verified = browse_opt
            .as_ref()
            .map(|b| b.verified || b.is_official_artist)
            .or_else(|| matched_channel.as_ref().map(|c| c.verified))
            .unwrap_or(false);

        let classification = classify_youtube_channel(
            &final_name,
            handle.as_deref(),
            bio.as_deref(),
            is_oac,
            verified,
        );

        let is_official_artist_tier = classification.verification_tier == "official_artist"
            || classification.verification_tier == "topic_artist";

        // Prevent homonym OACs (e.g. @KHALEDPXXRGVNG) from absorbing the primary OAC's (@ChebKhaledOfficielMusic) `- Topic` or iTunes catalog
        let is_not_secondary_homonym = match (&resolved_channel_id, &top_homonym_cid) {
            (Some(rc), Some(tc)) => rc == tc,
            _ => true,
        };
        let is_primary_artist_for_name = is_not_secondary_homonym
            && !classification.is_studio_or_label
            && (is_official_artist_tier
                || classification.verified
                || resolved_channel_id.is_none());

        let allow_topic_supplement = is_official_artist_tier && is_not_secondary_homonym;

        let (_, _, song_candidates, video_candidates) = yt_songs_raw;
        let mut combined_songs: Vec<Track> = Vec::new();
        let mut combined_videos: Vec<Track> = Vec::new();
        if let Some(b) = browse_opt.as_ref() {
            combined_songs.extend(b.tracks.clone());
            combined_videos.extend(b.videos.clone());
        }
        combined_songs.extend(song_candidates);
        combined_videos.extend(video_candidates);

        let mut seen_song_keys: HashSet<String> = HashSet::new();
        let mut top_songs: Vec<Track> = combined_songs
            .into_iter()
            .filter(|t| {
                strict_track_belongs_to_channel(
                    t,
                    resolved_channel_id.as_deref(),
                    &norm_artist,
                    allow_topic_supplement,
                )
            })
            .filter(|t| {
                let dedupe = normalize_song_key(&t.title);
                !dedupe.is_empty() && seen_song_keys.insert(dedupe)
            })
            .collect();

        top_songs.sort_by(|a, b| {
            let sa = strict_channel_track_score(a, resolved_channel_id.as_deref(), &norm_artist);
            let sb = strict_channel_track_score(b, resolved_channel_id.as_deref(), &norm_artist);
            sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
        });
        top_songs.truncate(14);
        for t in &mut top_songs {
            if t.channel_id.as_deref() == resolved_channel_id.as_deref() && resolved_channel_id.is_some() {
                t.channel_verified = Some(classification.verified);
                t.channel_kind = Some(classification.channel_kind.to_string());
            } else if t.source_kind.as_deref() == Some("art_track") {
                t.channel_verified = Some(true);
                t.channel_kind = Some("topic_artist".to_string());
            }
        }
        self.covers.enrich_tracks(&mut top_songs, 900).await;

        let mut seen_vid_ids: HashSet<String> = HashSet::new();
        let mut music_videos: Vec<Track> = combined_videos
            .into_iter()
            .filter(|v| {
                seen_vid_ids.insert(v.video_id.clone())
                    && strict_track_belongs_to_channel(
                        v,
                        resolved_channel_id.as_deref(),
                        &norm_artist,
                        false,
                    )
            })
            .collect();
        music_videos.truncate(8);
        for v in &mut music_videos {
            if v.channel_id.as_deref() == resolved_channel_id.as_deref() && resolved_channel_id.is_some() {
                v.channel_verified = Some(classification.verified);
                v.channel_kind = Some(classification.channel_kind.to_string());
            }
        }
        self.covers.enrich_tracks(&mut music_videos, 500).await;

        // Attach full studio discography (iTunes + YouTube Music supplement) for primary artists (never studios or secondary homonyms!)
        let (itunes_artist_id, genre_opt, raw_releases) = if is_primary_artist_for_name {
            let (itunes_discog, ytm_artist_albums) = tokio::join!(
                self.fetch_exact_artist_discography(&final_name, Some(artist_name)),
                self.fetch_ytmusic_albums(&final_name, 18),
            );
            let (aid, genre, mut rels) = itunes_discog;
            let aliases = build_artist_catalog_aliases(&final_name, Some(artist_name));
            for ytm_alb in ytm_artist_albums {
                if artist_matches_aliases(&ytm_alb.artist, &aliases) {
                    rels.push(ytm_alb);
                }
            }
            (aid, genre, rels)
        } else {
            (None, None, Vec::new())
        };
        let all_releases = dedupe_artist_releases(raw_releases);

        let latest_release = all_releases.first().cloned();
        let all_full_albums: Vec<AlbumResult> = all_releases
            .iter()
            .filter(|a| a.kind.as_deref() == Some("album"))
            .cloned()
            .collect();
        let live_albums: Vec<AlbumResult> = all_full_albums
            .iter()
            .filter(|a| is_live_album_title(&a.title))
            .cloned()
            .collect();
        let studio_albums: Vec<AlbumResult> = all_full_albums
            .iter()
            .filter(|a| !is_live_album_title(&a.title))
            .cloned()
            .collect();
        let albums: Vec<AlbumResult> = if studio_albums.is_empty() {
            all_full_albums
        } else {
            studio_albums
        };
        let singles: Vec<AlbumResult> = all_releases
            .iter()
            .filter(|a| a.kind.as_deref() != Some("album"))
            .cloned()
            .collect();
        let essential_albums: Vec<AlbumResult> = albums.iter().take(4).cloned().collect();

        // Channel-owned playlists strictly from channel browse (no unrelated playlist injection)
        let playlists = browse_opt
            .as_ref()
            .map(|b| b.playlists.clone())
            .unwrap_or_default();

        let real_avatar = browse_opt
            .as_ref()
            .and_then(|b| b.avatar.clone())
            .or_else(|| matched_channel.as_ref().map(|c| c.avatar.clone()))
            .filter(|u| !u.is_empty())
            .unwrap_or_default();

        let banner_cover = browse_opt
            .as_ref()
            .and_then(|b| b.banner.clone())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| real_avatar.clone());

        let primary = ArtistResult {
            id: resolved_channel_id
                .as_ref()
                .map(|cid| format!("yt-{cid}"))
                .unwrap_or_else(|| format!("artist-{}", slugify(&final_name))),
            name: final_name.clone(),
            channel_id: resolved_channel_id,
            channel_name: Some(final_name.clone()),
            channel_handle: handle.clone(),
            itunes_artist_id,
            avatar: real_avatar,
            verified: classification.verified,
            channel_kind: classification.channel_kind.to_string(),
            verification_tier: Some(classification.verification_tier.to_string()),
            is_studio_or_label: Some(classification.is_studio_or_label),
            channel_type_label: Some(classification.channel_type_label.to_string()),
            genre: genre_opt.unwrap_or_else(|| {
                if classification.is_studio_or_label {
                    "Studio / Label".to_string()
                } else {
                    "Music".to_string()
                }
            }),
            subtitle: build_channel_subtitle(
                handle.as_deref(),
                subscriber_label.as_deref(),
                classification.channel_type_label,
            ),
            subscriber_label,
            bio,
            score: 1.0,
            palette: derive_palette(&final_name, "search"),
        };

        ArtistProfileResponse {
            engine: "a7-rust-axum/2.1".to_string(),
            artist: primary,
            banner_cover,
            latest_release,
            top_songs,
            essential_albums,
            albums,
            singles,
            live_albums,
            appears_on: Vec::new(),
            music_videos,
            playlists,
            cached: false,
        }
    }

    pub async fn album_detail(
        &self,
        title: &str,
        artist: &str,
        collection_id: Option<&str>,
    ) -> AlbumDetailResponse {
        let key = format!(
            "{}::{}::{}",
            title.trim().to_lowercase(),
            artist.trim().to_lowercase(),
            collection_id.unwrap_or("").trim()
        );

        if let Some(entry) = self.album_cache.get(&key) {
            let (ts, data) = entry.value();
            if ts.elapsed() < CACHE_TTL {
                let mut hit = data.clone();
                hit.cached = true;
                return hit;
            }
        }

        if let Some(tx) = self.in_flight_album.get(&key) {
            let mut rx = tx.subscribe();
            drop(tx);
            if let Ok(mut hit) = rx.recv().await {
                hit.cached = true;
                return hit;
            }
        }

        let (tx, _) = broadcast::channel(16);
        self.in_flight_album.insert(key.clone(), tx.clone());

        let result = self
            .build_album_detail(title.trim(), artist.trim(), collection_id)
            .await;
        let _ = tx.send(result.clone());
        self.in_flight_album.remove(&key);

        if self.album_cache.len() >= MAX_CACHE_ENTRIES {
            self.album_cache
                .retain(|_, (ts, _)| ts.elapsed() < CACHE_TTL);
        }
        self.album_cache
            .insert(key, (Instant::now(), result.clone()));
        result
    }

    async fn build_album_detail(
        &self,
        title: &str,
        artist: &str,
        collection_id: Option<&str>,
    ) -> AlbumDetailResponse {
        let _permit = self.limit.acquire().await;
        let clean_cid = collection_id.map(|s| s.trim()).filter(|s| !s.is_empty());

        // Fast-path: Native YouTube Music MPREb_ album browse (instant exact playable tracks + HD cover!)
        if let Some(mpreb) = clean_cid.filter(|id| id.starts_with("MPREb_")) {
            let (ytm_opt, artist_discog_res) = tokio::join!(
                self.browse_ytmusic_album(mpreb, title, artist),
                self.fetch_exact_artist_discography(artist, None),
            );
            if let Some((ytm_album, ytm_tracks)) = ytm_opt {
                if !ytm_tracks.is_empty() {
                    let current_canon = canonical_release_key(&ytm_album.title);
                    let (_, _, raw_more) = artist_discog_res;
                    let more_by_artist: Vec<AlbumResult> = dedupe_artist_releases(raw_more)
                        .into_iter()
                        .filter(|a| {
                            a.collection_id.as_deref() != Some(mpreb)
                                && canonical_release_key(&a.title) != current_canon
                        })
                        .take(10)
                        .collect();
                    let total_sec: u32 = ytm_tracks.iter().map(|t| t.duration_sec).sum();
                    return AlbumDetailResponse {
                        engine: "a7-rust-axum/2.3".to_string(),
                        album: ytm_album,
                        total_duration_label: format_full_duration_label(total_sec),
                        tracks: ytm_tracks,
                        music_videos: Vec::new(),
                        more_by_artist,
                        cached: false,
                    };
                }
            }
        }

        let yt_audio_query = format!("{artist} {title} official audio");
        let yt_mv_query = format!("{artist} {title} official music video");

        let (catalog_res, yt_audio_res, yt_mv_res, artist_discog_res) = tokio::join!(
            self.fetch_album_catalog_tracks(title, artist, clean_cid),
            self.fetch_youtube_entities(&yt_audio_query, None),
            self.fetch_youtube_entities(&yt_mv_query, None),
            self.fetch_exact_artist_discography(artist, None),
        );

        let (album_meta, catalog_tracks) = catalog_res;
        let (_, _, mut yt_songs, yt_audio_vids) = yt_audio_res;
        let (_, _, mv_songs, mv_videos) = yt_mv_res;

        // If iTunes has no tracklist for this regional/indie album, try resolving directly from YouTube Music MPREb_!
        if catalog_tracks.is_empty() && !title.trim().is_empty() {
            let ytm_q = if artist.trim().is_empty() {
                title.to_string()
            } else {
                format!("{artist} {title}")
            };
            let ytm_hits = self.fetch_ytmusic_albums(&ytm_q, 6).await;
            let norm_t = normalize_text(title);
            let norm_a = normalize_text(artist);
            let best_mpreb = ytm_hits
                .into_iter()
                .filter(|a| {
                    a.collection_id
                        .as_deref()
                        .map(|id| id.starts_with("MPREb_"))
                        .unwrap_or(false)
                })
                .find(|a| {
                    name_similarity(&normalize_text(&a.title), &norm_t) >= 0.72
                        && (norm_a.is_empty()
                            || name_similarity(&normalize_text(&a.artist), &norm_a) >= 0.55)
                })
                .and_then(|a| a.collection_id);
            if let Some(mpreb) = best_mpreb {
                if let Some((ytm_album, ytm_tracks)) =
                    self.browse_ytmusic_album(&mpreb, title, artist).await
                {
                    if !ytm_tracks.is_empty() {
                        let current_canon = canonical_release_key(&ytm_album.title);
                        let (_, _, raw_more) = artist_discog_res;
                        let more_by_artist: Vec<AlbumResult> = dedupe_artist_releases(raw_more)
                            .into_iter()
                            .filter(|a| canonical_release_key(&a.title) != current_canon)
                            .take(10)
                            .collect();
                        let total_sec: u32 = ytm_tracks.iter().map(|t| t.duration_sec).sum();
                        return AlbumDetailResponse {
                            engine: "a7-rust-axum/2.3".to_string(),
                            album: ytm_album,
                            total_duration_label: format_full_duration_label(total_sec),
                            tracks: ytm_tracks,
                            music_videos: Vec::new(),
                            more_by_artist,
                            cached: false,
                        };
                    }
                }
            }
        }

        let cover = album_meta
            .as_ref()
            .map(|a| a.cover.clone())
            .filter(|c| !c.is_empty())
            .or_else(|| yt_songs.first().map(|t| t.thumbnail.clone()))
            .unwrap_or_default();

        let resolved_album_title = album_meta
            .as_ref()
            .map(|a| a.title.clone())
            .unwrap_or_else(|| title.to_string());
        let resolved_album_artist = album_meta
            .as_ref()
            .map(|a| a.artist.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| artist.to_string());

        let mut candidate_pool: Vec<Track> = Vec::new();
        for t in yt_songs.iter().chain(mv_songs.iter()) {
            if !candidate_pool.iter().any(|p| p.video_id == t.video_id) {
                candidate_pool.push(t.clone());
            }
        }

        // First-pass strict track matching from catalog tracks
        let mut resolved_pairs: Vec<(usize, Option<Track>)> = Vec::with_capacity(catalog_tracks.len());
        let mut used_ids: HashSet<String> = HashSet::new();

        for (idx, meta) in catalog_tracks.iter().enumerate() {
            let best = candidate_pool
                .iter()
                .filter(|yt| !used_ids.contains(&yt.video_id))
                .filter_map(|yt| {
                    let s = strict_album_track_match(yt, &meta.title, &resolved_album_artist, &meta.artist);
                    if s > 0.0 {
                        Some((s, yt))
                    } else {
                        None
                    }
                })
                .max_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal))
                .map(|(_, yt)| yt.clone());

            if let Some(m) = best {
                used_ids.insert(m.video_id.clone());
                resolved_pairs.push((idx, Some(m)));
            } else {
                resolved_pairs.push((idx, None));
            }
        }

        // Parallel per-track lookup for missing catalog songs (cap 8 concurrent queries so no album tracks are omitted)
        let missing_indices: Vec<usize> = resolved_pairs
            .iter()
            .filter_map(|(idx, opt)| if opt.is_none() { Some(*idx) } else { None })
            .take(8)
            .collect();

        if !missing_indices.is_empty() {
            let mut set = tokio::task::JoinSet::new();
            for idx in missing_indices {
                let meta = catalog_tracks[idx].clone();
                let q = format!("{} {} official audio", resolved_album_artist, meta.title);
                let http = self.http.clone();
                let alb_artist = resolved_album_artist.clone();
                set.spawn(async move {
                    let tracks = fetch_quick_yt_songs(&http, &q).await;
                    let found = tracks
                        .into_iter()
                        .filter_map(|yt| {
                            let s = strict_album_track_match(&yt, &meta.title, &alb_artist, &meta.artist);
                            if s > 0.0 { Some((s, yt)) } else { None }
                        })
                        .max_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal))
                        .map(|(_, yt)| yt);
                    (idx, found)
                });
            }
            while let Some(Ok((idx, found_opt))) = set.join_next().await {
                if let Some(found) = found_opt {
                    if used_ids.insert(found.video_id.clone()) {
                        resolved_pairs[idx].1 = Some(found);
                    }
                }
            }
        }

        let resolved_album_cid = album_meta
            .as_ref()
            .and_then(|a| a.collection_id.clone())
            .or_else(|| clean_cid.map(|s| s.to_string()));
        let resolved_album_kind = album_meta
            .as_ref()
            .and_then(|a| a.kind.clone())
            .unwrap_or_else(|| "album".to_string());

        let mut final_tracks: Vec<Track> = Vec::new();
        for (idx, opt_yt) in resolved_pairs {
            if let Some(mut tr) = opt_yt {
                let meta = &catalog_tracks[idx];
                tr.title = meta.title.clone();
                tr.artist = meta.artist.clone();
                tr.album = Some(resolved_album_title.clone());
                tr.album_id = resolved_album_cid.clone();
                tr.release_kind = Some(resolved_album_kind.clone());
                if !cover.is_empty() {
                    tr.thumbnail = cover.clone();
                    tr.is_square_art = Some(true);
                    tr.artwork_source = Some("studio".to_string());
                }
                tr.duration_sec = meta.duration_sec;
                tr.duration_label = format_duration(meta.duration_sec);
                tr.track_number = Some(meta.track_number);
                tr.explicit = Some(meta.explicit);
                final_tracks.push(tr);
            }
        }

        if final_tracks.len() < 3 && catalog_tracks.is_empty() {
            self.covers.enrich_tracks(&mut yt_songs, 700).await;
            final_tracks = yt_songs
                .into_iter()
                .take(16)
                .enumerate()
                .map(|(idx, mut tr)| {
                    tr.album = Some(resolved_album_title.clone());
                    tr.album_id = resolved_album_cid.clone();
                    tr.release_kind = Some(resolved_album_kind.clone());
                    if !cover.is_empty() && tr.artwork_source.as_deref() != Some("studio") {
                        tr.thumbnail = cover.clone();
                        tr.is_square_art = Some(true);
                    }
                    tr.track_number = Some((idx + 1) as u32);
                    tr
                })
                .collect();
        }

        // Strict album-bound Music Videos (only songs that belong to THIS album)
        let album_track_titles: Vec<String> = if !catalog_tracks.is_empty() {
            catalog_tracks.iter().map(|c| c.title.clone()).collect()
        } else {
            final_tracks.iter().map(|t| t.title.clone()).collect()
        };

        let mut seen_mv_ids: HashSet<String> = HashSet::new();
        let mut music_videos: Vec<Track> = mv_videos
            .into_iter()
            .chain(yt_audio_vids.into_iter())
            .chain(mv_songs.into_iter().filter(|t| t.category == "video"))
            .filter(|v| {
                seen_mv_ids.insert(v.video_id.clone())
                    && strict_album_video_match(v, &album_track_titles, &resolved_album_artist)
            })
            .collect();
        music_videos.truncate(10);
        for mv in &mut music_videos {
            mv.category = "video".to_string();
            mv.album = Some(resolved_album_title.clone());
            mv.album_id = resolved_album_cid.clone();
            mv.release_kind = Some(resolved_album_kind.clone());
        }

        let current_canon = canonical_release_key(&resolved_album_title);
        let (_, _, raw_more) = artist_discog_res;
        let more_by_artist: Vec<AlbumResult> = dedupe_artist_releases(raw_more)
            .into_iter()
            .filter(|a| {
                let same_cid = collection_id.is_some()
                    && a.collection_id.as_deref() == collection_id;
                !same_cid && canonical_release_key(&a.title) != current_canon
            })
            .take(10)
            .collect();

        let total_sec: u32 = final_tracks.iter().map(|t| t.duration_sec).sum();
        let total_duration_label = format_full_duration_label(total_sec);

        let album = album_meta.unwrap_or_else(|| AlbumResult {
            id: collection_id
                .map(|c| format!("alb-{c}"))
                .unwrap_or_else(|| format!("alb-{}", slugify(title))),
            collection_id: collection_id.map(|s| s.to_string()),
            title: title.to_string(),
            artist: artist.to_string(),
            cover,
            year: "2025".to_string(),
            release_date: None,
            kind: Some("album".to_string()),
            collection_type: Some("album".to_string()),
            genre: "Music".to_string(),
            track_count: final_tracks.len() as u32,
            is_official: true,
            explicit: None,
            copyright: None,
            editorial_note: None,
            palette: derive_palette(title, "search"),
        });

        AlbumDetailResponse {
            engine: "a7-rust-axum/2.2".to_string(),
            album,
            total_duration_label,
            tracks: final_tracks,
            music_videos,
            more_by_artist,
            cached: false,
        }
    }

    pub async fn playlist_detail(
        &self,
        id: &str,
        title: &str,
        curator: &str,
    ) -> PlaylistDetailResponse {
        let key = id.trim().to_lowercase();
        if let Some(entry) = self.playlist_cache.get(&key) {
            let (ts, data) = entry.value();
            if ts.elapsed() < CACHE_TTL {
                let mut hit = data.clone();
                hit.cached = true;
                return hit;
            }
        }
        if let Some(tx) = self.in_flight_playlist.get(&key) {
            let mut rx = tx.subscribe();
            drop(tx);
            if let Ok(mut hit) = rx.recv().await {
                hit.cached = true;
                return hit;
            }
        }

        let (tx, _) = broadcast::channel(16);
        self.in_flight_playlist.insert(key.clone(), tx.clone());
        let _permit = self.limit.acquire().await;
        let result = browse_youtube_playlist(&self.http, &self.covers, id, title, curator).await;
        let _ = tx.send(result.clone());
        self.in_flight_playlist.remove(&key);

        if self.playlist_cache.len() >= MAX_CACHE_ENTRIES {
            self.playlist_cache.retain(|_, (ts, _)| ts.elapsed() < CACHE_TTL);
        }
        self.playlist_cache.insert(key, (Instant::now(), result.clone()));
        result
    }

    async fn fetch_youtube_autocomplete(&self, query: &str) -> Vec<String> {
        let encoded = url_encode(query);
        let url = format!(
            "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q={encoded}"
        );
        let Ok(resp) = self
            .http
            .get(&url)
            .timeout(Duration::from_millis(1200))
            .send()
            .await
        else {
            return Vec::new();
        };
        let Ok(json) = resp.json::<Value>().await else {
            return Vec::new();
        };
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        if let Some(arr) = json.get(1).and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(s) = item.as_str() {
                    let clean = s.trim();
                    if !clean.is_empty() && seen.insert(clean.to_lowercase()) {
                        out.push(clean.to_string());
                        if out.len() >= 5 {
                            break;
                        }
                    }
                }
            }
        }
        out
    }

    async fn fetch_deezer_artists(&self, query: &str, limit: usize) -> Vec<ArtistResult> {
        let encoded = url_encode(query);
        let url = format!("https://api.deezer.com/search/artist?q={encoded}&limit={limit}");
        let Ok(resp) = self
            .http
            .get(&url)
            .timeout(Duration::from_millis(1300))
            .send()
            .await
        else {
            return Vec::new();
        };
        let Ok(json) = resp.json::<Value>().await else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for item in json
            .get("data")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let Some(name) = item.get("name").and_then(|v| v.as_str()) else {
                continue;
            };
            let avatar = item
                .get("picture_big")
                .or_else(|| item.get("picture_xl"))
                .or_else(|| item.get("picture_medium"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if avatar.is_empty() {
                continue;
            }
            let id = item
                .get("id")
                .and_then(|v| v.as_u64())
                .map(|n| format!("dz-{n}"))
                .unwrap_or_else(|| format!("dz-{}", slugify(name)));
            let fans = item.get("nb_fan").and_then(|v| v.as_u64()).unwrap_or(0);
            let sub_label = if fans >= 1_000_000 {
                Some(format!("{:.1}M fans", fans as f64 / 1_000_000.0))
            } else if fans >= 1_000 {
                Some(format!("{}K fans", fans / 1_000))
            } else {
                None
            };
            out.push(ArtistResult {
                id,
                name: name.trim().to_string(),
                channel_id: None,
                channel_name: Some(name.trim().to_string()),
                channel_handle: None,
                itunes_artist_id: None,
                avatar,
                verified: fans >= 5_000,
                channel_kind: "verified_artist".to_string(),
                verification_tier: Some(if fans >= 5_000 {
                    "official_artist".to_string()
                } else {
                    "verified_channel".to_string()
                }),
                is_studio_or_label: Some(false),
                channel_type_label: Some("Artist".to_string()),
                genre: "Music".to_string(),
                subtitle: "Artist".to_string(),
                subscriber_label: sub_label,
                bio: None,
                score: 0.78,
                palette: derive_palette(name, "search"),
            });
        }
        out
    }

    async fn fetch_itunes_suggest_entities(&self, query: &str) -> Vec<SearchSuggestEntity> {
        let encoded = url_encode(query);
        let url = format!(
            "https://itunes.apple.com/search?term={encoded}&media=music&entity=song,album&limit=10"
        );
        let Ok(resp) = self
            .http
            .get(&url)
            .timeout(Duration::from_millis(1400))
            .send()
            .await
        else {
            return Vec::new();
        };
        let Ok(json) = resp.json::<Value>().await else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for item in json
            .get("results")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let wrapper = item
                .get("wrapperType")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let artist = item
                .get("artistName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let art = item
                .get("artworkUrl100")
                .and_then(|v| v.as_str())
                .map(|u| u.replace("100x100bb", "600x600bb"))
                .unwrap_or_default();
            if artist.is_empty() || art.is_empty() {
                continue;
            }
            if wrapper == "track" {
                let Some(title) = item.get("trackName").and_then(|v| v.as_str()) else {
                    continue;
                };
                let tid = item
                    .get("trackId")
                    .and_then(|v| v.as_u64())
                    .map(|n| format!("it-song-{n}"))
                    .unwrap_or_else(|| format!("it-song-{}", slugify(title)));
                let album = item
                    .get("collectionName")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string());
                let explicit = item
                    .get("trackExplicitness")
                    .and_then(|v| v.as_str())
                    .map(|s| s.eq_ignore_ascii_case("explicit"));
                out.push(SearchSuggestEntity {
                    kind: "song".to_string(),
                    id: tid,
                    title: title.trim().to_string(),
                    subtitle: format!("Song · {artist}"),
                    image: art,
                    artist: artist.to_string(),
                    album,
                    explicit,
                    collection_id: item
                        .get("collectionId")
                        .and_then(|v| v.as_u64())
                        .map(|n| n.to_string()),
                    track: None,
                });
            } else if wrapper == "collection" {
                let Some(title) = item.get("collectionName").and_then(|v| v.as_str()) else {
                    continue;
                };
                let cid = item
                    .get("collectionId")
                    .and_then(|v| v.as_u64())
                    .map(|n| n.to_string());
                let explicit = item
                    .get("collectionExplicitness")
                    .and_then(|v| v.as_str())
                    .map(|s| s.eq_ignore_ascii_case("explicit"));
                out.push(SearchSuggestEntity {
                    kind: "album".to_string(),
                    id: cid
                        .as_ref()
                        .map(|c| format!("alb-{c}"))
                        .unwrap_or_else(|| format!("alb-{}", slugify(title))),
                    title: title.trim().to_string(),
                    subtitle: format!("Album · {artist}"),
                    image: art,
                    artist: artist.to_string(),
                    album: Some(title.trim().to_string()),
                    explicit,
                    collection_id: cid,
                    track: None,
                });
            }
        }
        out
    }

    async fn fetch_youtube_shorts(&self, query: &str) -> Vec<Track> {
        let payload = json!({
            "context": {
                "client": {
                    "clientName": "WEB",
                    "clientVersion": "2.20250101.00.00",
                    "hl": "en",
                    "gl": "US"
                }
            },
            "query": format!("{} music shorts", query.trim())
        });
        let Ok(resp) = self
            .http
            .post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false")
            .timeout(Duration::from_millis(3200))
            .json(&payload)
            .send()
            .await
        else {
            return Vec::new();
        };
        let Ok(root) = resp.json::<Value>().await else {
            return Vec::new();
        };
        let mut shorts = Vec::new();
        let mut seen = HashSet::new();
        let mut stack: Vec<&Value> = vec![&root];

        while let Some(node) = stack.pop() {
            if shorts.len() >= 10 {
                break;
            }
            if let Some(arr) = node.as_array() {
                for item in arr.iter().rev() {
                    stack.push(item);
                }
                continue;
            }
            let Some(map) = node.as_object() else {
                continue;
            };

            if let Some(lockup) = map.get("shortsLockupViewModel") {
                if let Some(vid) = lockup
                    .pointer("/onTap/innertubeCommand/reelWatchEndpoint/videoId")
                    .and_then(|v| v.as_str())
                {
                    if vid.len() == 11 && seen.insert(vid.to_string()) {
                        let title = lockup
                            .pointer("/overlayMetadata/primaryText/content")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Short Extract")
                            .trim()
                            .to_string();
                        let views = lockup
                            .pointer("/overlayMetadata/secondaryText/content")
                            .and_then(|v| v.as_str())
                            .unwrap_or("YouTube Short")
                            .trim()
                            .to_string();
                        let thumb = lockup
                            .pointer("/thumbnailViewModel/image/sources/0/url")
                            .or_else(|| {
                                lockup.pointer(
                                    "/onTap/innertubeCommand/reelWatchEndpoint/thumbnail/thumbnails/0/url",
                                )
                            })
                            .and_then(|v| v.as_str())
                            .map(|u| u.to_string())
                            .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{vid}/frame0.jpg"));
                        shorts.push(Track {
                            id: format!("short-{vid}"),
                            video_id: vid.to_string(),
                            title: title.clone(),
                            artist: views,
                            channel_id: None,
                            album: None,
                            album_id: None,
                            release_kind: Some("standalone".to_string()),
                            release_year: None,
                            thumbnail: thumb,
                            duration_sec: 45,
                            duration_label: "Short".to_string(),
                            category: "short".to_string(),
                            bpm: None,
                            is_official: false,
                            artwork_source: Some("hd_video".to_string()),
                            is_square_art: Some(false),
                            source_kind: Some("official_video".to_string()),
                            track_number: None,
                            explicit: None,
                            channel_verified: None,
                            channel_kind: None,
                            palette: derive_palette(&title, "video"),
                        });
                    }
                }
                continue;
            }

            if let Some(reel) = map.get("reelItemRenderer") {
                if let Some(vid) = reel.get("videoId").and_then(|v| v.as_str()) {
                    if vid.len() == 11 && seen.insert(vid.to_string()) {
                        let title = reel
                            .pointer("/headline/simpleText")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Short Extract")
                            .trim()
                            .to_string();
                        let views = reel
                            .pointer("/viewCountText/simpleText")
                            .and_then(|v| v.as_str())
                            .unwrap_or("YouTube Short")
                            .trim()
                            .to_string();
                        let thumb = reel
                            .pointer("/thumbnail/thumbnails/0/url")
                            .and_then(|v| v.as_str())
                            .map(|u| u.to_string())
                            .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{vid}/frame0.jpg"));
                        shorts.push(Track {
                            id: format!("short-{vid}"),
                            video_id: vid.to_string(),
                            title: title.clone(),
                            artist: views,
                            channel_id: None,
                            album: None,
                            album_id: None,
                            release_kind: Some("standalone".to_string()),
                            release_year: None,
                            thumbnail: thumb,
                            duration_sec: 45,
                            duration_label: "Short".to_string(),
                            category: "short".to_string(),
                            bpm: None,
                            is_official: false,
                            artwork_source: Some("hd_video".to_string()),
                            is_square_art: Some(false),
                            source_kind: Some("official_video".to_string()),
                            track_number: None,
                            explicit: None,
                            channel_verified: None,
                            channel_kind: None,
                            palette: derive_palette(&title, "video"),
                        });
                    }
                }
                continue;
            }

            for val in map.values() {
                if val.is_object() || val.is_array() {
                    stack.push(val);
                }
            }
        }
        shorts
    }

    async fn fetch_youtube_channels(&self, query: &str) -> Vec<ArtistResult> {
        let (artists, _, _, _) = self
            .fetch_youtube_entities(query, Some(YT_CHANNEL_SEARCH_PARAMS))
            .await;
        artists
    }

    async fn fetch_youtube_entities(
        &self,
        query: &str,
        params: Option<&str>,
    ) -> (Vec<ArtistResult>, Vec<PlaylistResult>, Vec<Track>, Vec<Track>) {
        let mut payload = json!({
            "context": {
                "client": {
                    "clientName": "WEB",
                    "clientVersion": "2.20250101.00.00",
                    "hl": "en",
                    "gl": "US"
                }
            },
            "query": query
        });
        if let Some(p) = params {
            payload["params"] = json!(p);
        }

        let resp = match self
            .http
            .post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false")
            .timeout(Duration::from_millis(5500))
            .json(&payload)
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r,
            _ => return (Vec::new(), Vec::new(), Vec::new(), Vec::new()),
        };

        let root: Value = match resp.json().await {
            Ok(v) => v,
            Err(_) => return (Vec::new(), Vec::new(), Vec::new(), Vec::new()),
        };

        let mut artists = Vec::new();
        let mut playlists = Vec::new();
        let mut songs = Vec::new();
        let mut videos = Vec::new();

        let Some(sections) = root
            .pointer("/contents/twoColumnSearchResultsRenderer/primaryContents/sectionListRenderer/contents")
            .and_then(|v| v.as_array())
        else {
            return (artists, playlists, songs, videos);
        };

        for section in sections {
            let Some(items) = section
                .pointer("/itemSectionRenderer/contents")
                .and_then(|v| v.as_array())
            else {
                continue;
            };

            for item in items {
                if let Some(ch) = item.get("channelRenderer") {
                    if let Some(a) = parse_channel_renderer(ch) {
                        artists.push(a);
                    }
                    continue;
                }

                if let Some(pl) = item.get("playlistRenderer") {
                    if let Some(p) = parse_playlist_node(pl, "") {
                        playlists.push(p);
                    }
                    continue;
                }

                if let Some(v) = item.get("videoRenderer") {
                    if let Some((track, is_mv)) = parse_video_node(v) {
                        if songs.len() < 18 {
                            songs.push(track.clone());
                        }
                        if is_mv && videos.len() < 10 {
                            videos.push(track);
                        }
                    }
                }
            }
        }

        (artists, playlists, songs, videos)
    }

    async fn fetch_exact_artist_discography(
        &self,
        artist_name: &str,
        requested_alias: Option<&str>,
    ) -> (Option<String>, Option<String>, Vec<AlbumResult>) {
        let aliases = build_artist_catalog_aliases(artist_name, requested_alias);
        if aliases.is_empty() {
            return (None, None, Vec::new());
        }
        let alias_norms: Vec<String> = aliases.iter().map(|a| normalize_text(a)).collect();
        let norm_primary = normalize_text(artist_name);

        // Query iTunes musicArtist across all clean aliases in parallel (e.g. "Cheb Khaled" + "Khaled", "Soolking Officiel" + "Soolking")
        let mut search_set = tokio::task::JoinSet::new();
        for (order, alias) in aliases.iter().cloned().enumerate() {
            let http = self.http.clone();
            search_set.spawn(async move {
                let encoded = url_encode(&alias);
                let url = format!(
                    "https://itunes.apple.com/search?term={encoded}&media=music&entity=musicArtist&limit=10"
                );
                let Ok(resp) = http.get(&url).timeout(Duration::from_millis(1600)).send().await else {
                    return (order, Vec::new());
                };
                let Ok(json) = resp.json::<Value>().await else {
                    return (order, Vec::new());
                };
                let mut found: Vec<(String, String, String)> = Vec::new();
                for item in json
                    .get("results")
                    .and_then(|v| v.as_array())
                    .into_iter()
                    .flatten()
                {
                    if let (Some(n), Some(aid)) = (
                        item.get("artistName").and_then(|v| v.as_str()),
                        item.get("artistId").and_then(|v| v.as_u64()),
                    ) {
                        let genre = item
                            .get("primaryGenreName")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Music")
                            .to_string();
                        found.push((n.trim().to_string(), aid.to_string(), genre));
                    }
                }
                (order, found)
            });
        }

        let mut ordered_lists: Vec<(usize, Vec<(String, String, String)>)> = Vec::new();
        while let Some(Ok(item)) = search_set.join_next().await {
            ordered_lists.push(item);
        }
        ordered_lists.sort_by_key(|(ord, _)| *ord);

        let mut exact_candidates: Vec<(String, String, String)> = Vec::new();
        let mut seen_ids: HashSet<String> = HashSet::new();
        for (_, list) in ordered_lists {
            for (cand_name, cand_id, cand_genre) in list {
                if seen_ids.contains(&cand_id) {
                    continue;
                }
                let c_norm = normalize_text(&cand_name);
                if alias_norms.iter().any(|an| an == &c_norm) || c_norm == norm_primary {
                    seen_ids.insert(cand_id.clone());
                    exact_candidates.push((cand_name, cand_id, cand_genre));
                }
            }
        }

        if exact_candidates.is_empty() {
            return (None, None, Vec::new());
        }

        let primary_id = exact_candidates[0].1.clone();
        let primary_genre = exact_candidates[0].2.clone();
        let primary_genre_norm = normalize_text(&primary_genre);

        // Fetch top 2 matching iTunes artist profiles (limit=200 each) to capture complete career discography
        let target_cands: Vec<(String, String, String)> = exact_candidates.into_iter().take(2).collect();
        let mut lookup_set = tokio::task::JoinSet::new();
        for (idx, (cand_name, aid, cand_genre)) in target_cands.into_iter().enumerate() {
            let http = self.http.clone();
            lookup_set.spawn(async move {
                let lookup_url = format!(
                    "https://itunes.apple.com/lookup?id={}&entity=album&limit=200",
                    url_encode(&aid)
                );
                let Ok(lresp) = http.get(&lookup_url).timeout(Duration::from_millis(2200)).send().await else {
                    return (idx, cand_name, cand_genre, None);
                };
                let json = lresp.json::<Value>().await.ok();
                (idx, cand_name, cand_genre, json)
            });
        }

        let mut releases: Vec<(String, AlbumResult)> = Vec::new();
        let mut seen_cids: HashSet<String> = HashSet::new();
        let mut seen_titles: HashSet<String> = HashSet::new();

        while let Some(Ok((idx, cand_name, cand_genre, json_opt))) = lookup_set.join_next().await {
            let Some(ljson) = json_opt else {
                continue;
            };
            // Guard against merging unrelated homonym genres on secondary alias ID
            let cand_genre_norm = normalize_text(&cand_genre);
            if idx > 0 && !primary_genre_norm.is_empty() && !cand_genre_norm.is_empty() && cand_genre_norm != primary_genre_norm {
                let shares_word = primary_genre_norm
                    .split_whitespace()
                    .any(|w| w.len() >= 3 && cand_genre_norm.contains(w));
                if !shares_word && normalize_text(&cand_name) != norm_primary {
                    continue;
                }
            }

            for item in ljson
                .get("results")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten()
            {
                if item.get("wrapperType").and_then(|v| v.as_str()) != Some("collection") {
                    continue;
                }
                let Some(title) = item.get("collectionName").and_then(|v| v.as_str()) else {
                    continue;
                };
                let Some(art) = item.get("artistName").and_then(|v| v.as_str()) else {
                    continue;
                };
                let Some(art_url) = item.get("artworkUrl100").and_then(|v| v.as_str()) else {
                    continue;
                };
                let clean_title = title.trim();
                if clean_title.is_empty() || is_catalog_knockoff(clean_title) {
                    continue;
                }
                let cid = item
                    .get("collectionId")
                    .and_then(|v| v.as_u64())
                    .map(|v| v.to_string());
                if let Some(ref c) = cid {
                    if !seen_cids.insert(c.clone()) {
                        continue;
                    }
                }
                if !seen_titles.insert(normalize_text(clean_title)) {
                    continue;
                }

                let raw_date = item
                    .get("releaseDate")
                    .and_then(|v| v.as_str())
                    .unwrap_or("2020-01-01");
                let year = raw_date.get(0..4).unwrap_or("2025").to_string();
                let track_count = item.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
                let title_l = clean_title.to_lowercase();
                let kind = if title_l.ends_with("- single") || track_count <= 3 {
                    "single"
                } else if title_l.ends_with("- ep") || track_count <= 6 {
                    "ep"
                } else {
                    "album"
                };

                releases.push((
                    raw_date.to_string(),
                    AlbumResult {
                        id: cid
                            .as_ref()
                            .map(|c| format!("alb-{c}"))
                            .unwrap_or_else(|| format!("alb-{}", slugify(clean_title))),
                        collection_id: cid,
                        title: clean_title.to_string(),
                        artist: art.trim().to_string(),
                        cover: art_url.replace("100x100bb", "600x600bb"),
                        year,
                        release_date: format_long_release_date(Some(raw_date))
                            .or_else(|| Some(raw_date.get(0..10).unwrap_or(raw_date).to_string())),
                        kind: Some(kind.to_string()),
                        collection_type: Some(kind.to_string()),
                        genre: item
                            .get("primaryGenreName")
                            .and_then(|v| v.as_str())
                            .unwrap_or(&cand_genre)
                            .to_string(),
                        track_count,
                        is_official: true,
                        explicit: item
                            .get("collectionExplicitness")
                            .and_then(|v| v.as_str())
                            .map(|s| s.eq_ignore_ascii_case("explicit")),
                        copyright: item
                            .get("copyright")
                            .and_then(|v| v.as_str())
                            .map(|s| s.trim().to_string()),
                        editorial_note: None,
                        palette: derive_palette(clean_title, "search"),
                    },
                ));
            }
        }

        releases.sort_by(|a, b| b.0.cmp(&a.0));
        let sorted: Vec<AlbumResult> = releases.into_iter().map(|(_, alb)| alb).collect();
        (Some(primary_id), Some(primary_genre), sorted)
    }

    async fn fetch_catalog_artists(&self, query: &str) -> Vec<(String, String, String)> {
        let encoded = url_encode(query);
        let url = format!(
            "https://itunes.apple.com/search?term={encoded}&media=music&entity=musicArtist&limit=8"
        );
        let Ok(resp) = self
            .http
            .get(&url)
            .timeout(Duration::from_millis(1300))
            .send()
            .await
        else {
            return Vec::new();
        };
        let Ok(json) = resp.json::<Value>().await else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for item in json
            .get("results")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            if let Some(name) = item.get("artistName").and_then(|v| v.as_str()) {
                let id = item
                    .get("artistId")
                    .and_then(|v| v.as_u64())
                    .map(|v| v.to_string())
                    .unwrap_or_default();
                let genre = item
                    .get("primaryGenreName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Music")
                    .to_string();
                out.push((name.trim().to_string(), id, genre));
            }
        }
        out
    }

    async fn fetch_catalog_albums(&self, query: &str) -> Vec<AlbumResult> {
        let encoded = url_encode(query);
        let url = format!(
            "https://itunes.apple.com/search?term={encoded}&media=music&entity=album&limit=20"
        );
        let Ok(resp) = self
            .http
            .get(&url)
            .timeout(Duration::from_millis(1600))
            .send()
            .await
        else {
            return Vec::new();
        };
        let Ok(json) = resp.json::<Value>().await else {
            return Vec::new();
        };
        let q_low = query.to_lowercase();
        let mut out = Vec::new();
        for item in json
            .get("results")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let Some(title) = item.get("collectionName").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(artist) = item.get("artistName").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(art) = item.get("artworkUrl100").and_then(|v| v.as_str()) else {
                continue;
            };
            let clean_title = title.trim();
            if is_catalog_knockoff(clean_title) && !q_low.contains("cover") && !q_low.contains("karaoke") {
                continue;
            }
            let cid = item
                .get("collectionId")
                .and_then(|v| v.as_u64())
                .map(|id| id.to_string());
            let raw_date = item
                .get("releaseDate")
                .and_then(|v| v.as_str())
                .unwrap_or("2025-01-01");
            let year = raw_date.get(0..4).unwrap_or("2025").to_string();
            let track_count = item.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
            let title_l = clean_title.to_lowercase();
            let kind = if title_l.ends_with("- single") || track_count <= 3 {
                "single"
            } else if title_l.ends_with("- ep") || track_count <= 6 {
                "ep"
            } else {
                "album"
            };
            out.push(AlbumResult {
                id: cid
                    .as_ref()
                    .map(|c| format!("alb-{c}"))
                    .unwrap_or_else(|| format!("alb-{}", slugify(clean_title))),
                collection_id: cid,
                title: clean_title.to_string(),
                artist: artist.trim().to_string(),
                cover: art.replace("100x100bb", "600x600bb"),
                year,
                release_date: format_long_release_date(Some(raw_date))
                    .or_else(|| Some(raw_date.get(0..10).unwrap_or(raw_date).to_string())),
                kind: Some(kind.to_string()),
                collection_type: Some(kind.to_string()),
                genre: item
                    .get("primaryGenreName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Music")
                    .to_string(),
                track_count,
                is_official: true,
                explicit: item
                    .get("collectionExplicitness")
                    .and_then(|v| v.as_str())
                    .map(|s| s.eq_ignore_ascii_case("explicit")),
                copyright: item
                    .get("copyright")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string()),
                editorial_note: None,
                palette: derive_palette(clean_title, "search"),
            });
        }
        dedupe_artist_releases(out)
    }

    /// Official YouTube Music (`WEB_REMIX`) Album Search (`params: EgWKAQIYAWoKEAkQChADEAUQBA==`).
    /// Unlocks complete Arabic, Raï, French, and regional albums (`MPREb_...`) alongside iTunes.
    async fn fetch_ytmusic_albums(&self, query: &str, limit: usize) -> Vec<AlbumResult> {
        let q = query.trim();
        if q.len() < 2 {
            return Vec::new();
        }
        let payload = json!({
            "context": {
                "client": {
                    "clientName": "WEB_REMIX",
                    "clientVersion": "1.20250101.01.00",
                    "hl": "en",
                    "gl": "US"
                }
            },
            "query": q,
            "params": "EgWKAQIYAWoKEAkQChADEAUQBA=="
        });
        let Ok(resp) = self
            .http
            .post("https://music.youtube.com/youtubei/v1/search?prettyPrint=false")
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .header("Origin", "https://music.youtube.com")
            .header("Referer", "https://music.youtube.com/")
            .timeout(Duration::from_millis(2400))
            .json(&payload)
            .send()
            .await
        else {
            return Vec::new();
        };
        if !resp.status().is_success() {
            return Vec::new();
        }
        let Ok(root) = resp.json::<Value>().await else {
            return Vec::new();
        };

        let mut albums: Vec<AlbumResult> = Vec::new();
        let mut seen_ids: HashSet<String> = HashSet::new();
        let mut stack: Vec<&Value> = vec![&root];

        while let Some(node) = stack.pop() {
            if albums.len() >= limit {
                break;
            }
            if let Some(arr) = node.as_array() {
                for item in arr.iter().rev() {
                    stack.push(item);
                }
                continue;
            }
            let Some(map) = node.as_object() else {
                continue;
            };
            if let Some(item) = map.get("musicResponsiveListItemRenderer") {
                let browse_id = item
                    .pointer("/navigationEndpoint/browseEndpoint/browseId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !browse_id.starts_with("MPREb_") || !seen_ids.insert(browse_id.to_string()) {
                    continue;
                }
                let title = item
                    .pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if title.is_empty() || is_catalog_knockoff(title) {
                    continue;
                }
                let sub_runs = item
                    .pointer("/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text/runs")
                    .and_then(|v| v.as_array());
                let mut kind = "album";
                let mut artist = String::new();
                let mut year = String::new();
                if let Some(runs) = sub_runs {
                    for run in runs {
                        let txt = run.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
                        if txt.is_empty() || txt == "•" || txt == "·" || txt == "," {
                            continue;
                        }
                        let tl = txt.to_lowercase();
                        if tl == "album" {
                            kind = "album";
                            continue;
                        }
                        if tl == "ep" {
                            kind = "ep";
                            continue;
                        }
                        if tl == "single" {
                            kind = "single";
                            continue;
                        }
                        if txt.len() == 4 && txt.chars().all(|c| c.is_ascii_digit()) {
                            year = txt.to_string();
                            continue;
                        }
                        if artist.is_empty() {
                            artist = txt.to_string();
                        }
                    }
                }
                if artist.is_empty() {
                    artist = "Unknown Artist".to_string();
                }
                let raw_thumb = item
                    .pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.last())
                    .and_then(|t| t.get("url"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let cover = upgrade_ytm_square_thumb(raw_thumb);
                let explicit = item
                    .get("badges")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter().any(|b| {
                            b.pointer("/musicInlineBadgeRenderer/icon/iconType")
                                .and_then(|v| v.as_str())
                                == Some("MUSIC_EXPLICIT_BADGE")
                        })
                    })
                    .unwrap_or(false);

                albums.push(AlbumResult {
                    id: format!("ytm-{browse_id}"),
                    collection_id: Some(browse_id.to_string()),
                    title: title.to_string(),
                    artist,
                    cover,
                    year: if year.is_empty() { "2024".to_string() } else { year },
                    release_date: None,
                    kind: Some(kind.to_string()),
                    collection_type: Some(kind.to_string()),
                    genre: "Music".to_string(),
                    track_count: if kind == "single" { 1 } else if kind == "ep" { 5 } else { 10 },
                    is_official: true,
                    explicit: Some(explicit),
                    copyright: None,
                    editorial_note: None,
                    palette: derive_palette(title, "search"),
                });
                continue;
            }
            for v in map.values() {
                if v.is_object() || v.is_array() {
                    stack.push(v);
                }
            }
        }
        albums
    }

    /// Direct YouTube Music `MPREb_` album browser returning verified ordered playable tracks.
    async fn browse_ytmusic_album(
        &self,
        browse_id: &str,
        fallback_title: &str,
        fallback_artist: &str,
    ) -> Option<(AlbumResult, Vec<Track>)> {
        let payload = json!({
            "context": {
                "client": {
                    "clientName": "WEB_REMIX",
                    "clientVersion": "1.20250101.01.00",
                    "hl": "en",
                    "gl": "US"
                }
            },
            "browseId": browse_id
        });
        let resp = self
            .http
            .post("https://music.youtube.com/youtubei/v1/browse?prettyPrint=false")
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .header("Origin", "https://music.youtube.com")
            .header("Referer", "https://music.youtube.com/")
            .timeout(Duration::from_millis(3200))
            .json(&payload)
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let root: Value = resp.json().await.ok()?;

        let mut album_title = fallback_title.trim().to_string();
        let mut album_artist = fallback_artist.trim().to_string();
        let mut album_cover = String::new();
        let mut album_year = String::new();
        let mut album_kind = "album".to_string();
        let mut tracks: Vec<Track> = Vec::new();
        let mut seen_vids: HashSet<String> = HashSet::new();

        // Walk header & shelf items iteratively
        let mut stack: Vec<&Value> = vec![&root];
        while let Some(node) = stack.pop() {
            if let Some(arr) = node.as_array() {
                for item in arr.iter().rev() {
                    stack.push(item);
                }
                continue;
            }
            let Some(map) = node.as_object() else {
                continue;
            };
            if let Some(hdr) = map
                .get("musicResponsiveHeaderRenderer")
                .or_else(|| map.get("musicDetailHeaderRenderer"))
            {
                if let Some(t) = hdr.pointer("/title/runs/0/text").and_then(|v| v.as_str()) {
                    if !t.trim().is_empty() {
                        album_title = t.trim().to_string();
                    }
                }
                if let Some(a) = hdr
                    .pointer("/straplineTextOne/runs/0/text")
                    .and_then(|v| v.as_str())
                {
                    if !a.trim().is_empty() {
                        album_artist = a.trim().to_string();
                    }
                }
                if let Some(sub_runs) = hdr.pointer("/subtitle/runs").and_then(|v| v.as_array()) {
                    for run in sub_runs {
                        let txt = run.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
                        let tl = txt.to_lowercase();
                        if tl == "single" {
                            album_kind = "single".to_string();
                        } else if tl == "ep" {
                            album_kind = "ep".to_string();
                        } else if tl == "album" {
                            album_kind = "album".to_string();
                        } else if txt.len() == 4 && txt.chars().all(|c| c.is_ascii_digit()) {
                            album_year = txt.to_string();
                        } else if album_artist.is_empty()
                            && !txt.is_empty()
                            && txt != "•"
                            && txt != "·"
                        {
                            album_artist = txt.to_string();
                        }
                    }
                }
                if let Some(thumb) = hdr
                    .pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")
                    .or_else(|| hdr.pointer("/thumbnail/croppedSquareThumbnailRenderer/thumbnail/thumbnails"))
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.last())
                    .and_then(|t| t.get("url"))
                    .and_then(|v| v.as_str())
                {
                    album_cover = upgrade_ytm_square_thumb(thumb);
                }
            }

            if let Some(item) = map.get("musicResponsiveListItemRenderer") {
                let vid = item
                    .pointer("/playlistItemData/videoId")
                    .or_else(|| item.pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId"))
                    .or_else(|| item.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/navigationEndpoint/watchEndpoint/videoId"))
                    .and_then(|v| v.as_str());
                if let Some(video_id) = vid {
                    if video_id.len() == 11 && seen_vids.insert(video_id.to_string()) {
                        let t_title = item
                            .pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/text")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        if !t_title.is_empty() {
                            let t_artist = item
                                .pointer("/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text/runs/0/text")
                                .and_then(|v| v.as_str())
                                .map(|s| s.trim())
                                .filter(|s| !s.is_empty() && !s.contains("plays") && !s.contains("views"))
                                .map(|s| s.to_string())
                                .unwrap_or_else(|| {
                                    if album_artist.is_empty() {
                                        "Unknown Artist".to_string()
                                    } else {
                                        album_artist.clone()
                                    }
                                });
                            let dur_label = item
                                .pointer("/fixedColumns/0/musicResponsiveListItemFixedColumnRenderer/text/runs/0/text")
                                .and_then(|v| v.as_str())
                                .unwrap_or("3:30")
                                .trim()
                                .to_string();
                            let dur_sec = parse_mmss_seconds(&dur_label).max(30);
                            let explicit = item
                                .get("badges")
                                .and_then(|v| v.as_array())
                                .map(|arr| {
                                    arr.iter().any(|b| {
                                        b.pointer("/musicInlineBadgeRenderer/icon/iconType")
                                            .and_then(|v| v.as_str())
                                            == Some("MUSIC_EXPLICIT_BADGE")
                                    })
                                })
                                .unwrap_or(false);
                            let track_num = (tracks.len() + 1) as u32;
                            tracks.push(Track {
                                id: video_id.to_string(),
                                video_id: video_id.to_string(),
                                title: t_title,
                                artist: t_artist,
                                channel_id: None,
                                album: Some(album_title.clone()),
                                album_id: Some(browse_id.to_string()),
                                release_kind: Some(album_kind.clone()),
                                release_year: if album_year.is_empty() { None } else { Some(album_year.clone()) },
                                thumbnail: if album_cover.is_empty() {
                                    format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg")
                                } else {
                                    album_cover.clone()
                                },
                                duration_sec: dur_sec,
                                duration_label: dur_label,
                                category: "song".to_string(),
                                bpm: None,
                                is_official: true,
                                artwork_source: Some(if album_cover.is_empty() { "fallback" } else { "studio" }.to_string()),
                                is_square_art: Some(!album_cover.is_empty()),
                                source_kind: Some("art_track".to_string()),
                                track_number: Some(track_num),
                                explicit: Some(explicit),
                                channel_verified: Some(true),
                                channel_kind: Some("verified_artist".to_string()),
                                palette: derive_palette(video_id, "search"),
                            });
                        }
                    }
                }
                continue;
            }

            for v in map.values() {
                if v.is_object() || v.is_array() {
                    stack.push(v);
                }
            }
        }

        if tracks.is_empty() {
            return None;
        }
        // Backfill album cover/title/artist onto tracks if header was visited after items
        if !album_cover.is_empty() {
            for t in &mut tracks {
                t.album = Some(album_title.clone());
                t.release_kind = Some(album_kind.clone());
                if t.thumbnail.contains("i.ytimg.com") {
                    t.thumbnail = album_cover.clone();
                    t.is_square_art = Some(true);
                    t.artwork_source = Some("studio".to_string());
                }
            }
        }

        let album = AlbumResult {
            id: format!("ytm-{browse_id}"),
            collection_id: Some(browse_id.to_string()),
            title: album_title.clone(),
            artist: if album_artist.is_empty() { "Unknown Artist".to_string() } else { album_artist },
            cover: album_cover,
            year: if album_year.is_empty() { "2024".to_string() } else { album_year },
            release_date: None,
            kind: Some(album_kind.clone()),
            collection_type: Some(album_kind),
            genre: "Music".to_string(),
            track_count: tracks.len() as u32,
            is_official: true,
            explicit: Some(tracks.iter().any(|t| t.explicit.unwrap_or(false))),
            copyright: None,
            editorial_note: None,
            palette: derive_palette(&album_title, "search"),
        };
        Some((album, tracks))
    }

    async fn fetch_album_catalog_tracks(
        &self,
        title: &str,
        artist: &str,
        collection_id: Option<&str>,
    ) -> (Option<AlbumResult>, Vec<CatalogTrackMeta>) {
        let mut resolved_cid = collection_id.filter(|s| !s.is_empty()).map(|s| s.to_string());
        if resolved_cid.is_none() && !title.trim().is_empty() {
            let term = url_encode(&format!("{artist} {title}"));
            let col_url = format!("https://itunes.apple.com/search?term={term}&media=music&entity=album&limit=4");
            if let Ok(resp) = self.http.get(&col_url).timeout(Duration::from_millis(1300)).send().await {
                if let Ok(json) = resp.json::<Value>().await {
                    let norm_title = normalize_text(title);
                    if let Some(best) = json.get("results").and_then(|v| v.as_array()).and_then(|arr| {
                        arr.iter().find(|r| {
                            r.get("collectionName")
                                .and_then(|v| v.as_str())
                                .map(|n| name_similarity(&normalize_text(n), &norm_title) >= 0.55)
                                .unwrap_or(false)
                        }).or_else(|| arr.first())
                    }) {
                        resolved_cid = best.get("collectionId").and_then(|v| v.as_u64()).map(|id| id.to_string());
                    }
                }
            }
        }

        let url = if let Some(cid) = resolved_cid.as_deref() {
            format!("https://itunes.apple.com/lookup?id={}&entity=song&limit=100", url_encode(cid))
        } else {
            let term = url_encode(&format!("{artist} {title}"));
            format!("https://itunes.apple.com/search?term={term}&media=music&entity=song&limit=30")
        };

        let Ok(resp) = self
            .http
            .get(&url)
            .timeout(Duration::from_millis(1600))
            .send()
            .await
        else {
            return (None, Vec::new());
        };
        let Ok(json) = resp.json::<Value>().await else {
            return (None, Vec::new());
        };

        let mut album_meta: Option<AlbumResult> = None;
        let mut tracks: Vec<CatalogTrackMeta> = Vec::new();
        for item in json
            .get("results")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            match item.get("wrapperType").and_then(|v| v.as_str()) {
                Some("collection") if album_meta.is_none() => {
                    if let Some(col_name) = item.get("collectionName").and_then(|v| v.as_str()) {
                        let art = item
                            .get("artworkUrl100")
                            .and_then(|v| v.as_str())
                            .map(|u| u.replace("100x100bb", "600x600bb"))
                            .unwrap_or_default();
                        let raw_date = item
                            .get("releaseDate")
                            .and_then(|v| v.as_str())
                            .unwrap_or("2025-01-01");
                        let track_count = item
                            .get("trackCount")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(1) as u32;
                        let title_l = col_name.to_lowercase();
                        let kind = if title_l.ends_with("- single") || track_count <= 3 {
                            "single"
                        } else if title_l.ends_with("- ep") || track_count <= 6 {
                            "ep"
                        } else {
                            "album"
                        };
                        let cid_out = item
                            .get("collectionId")
                            .and_then(|v| v.as_u64())
                            .map(|v| v.to_string())
                            .or_else(|| resolved_cid.clone());
                        album_meta = Some(AlbumResult {
                            id: cid_out
                                .as_ref()
                                .map(|c| format!("alb-{c}"))
                                .unwrap_or_else(|| format!("alb-{}", slugify(col_name))),
                            collection_id: cid_out,
                            title: col_name.to_string(),
                            artist: item
                                .get("artistName")
                                .and_then(|v| v.as_str())
                                .unwrap_or(artist)
                                .to_string(),
                            cover: art,
                            year: raw_date.get(0..4).unwrap_or("2025").to_string(),
                            release_date: format_long_release_date(Some(raw_date))
                                .or_else(|| Some(raw_date.get(0..10).unwrap_or(raw_date).to_string())),
                            kind: Some(kind.to_string()),
                            collection_type: Some(kind.to_string()),
                            genre: item
                                .get("primaryGenreName")
                                .and_then(|v| v.as_str())
                                .unwrap_or("Music")
                                .to_string(),
                            track_count,
                            is_official: true,
                            explicit: item
                                .get("collectionExplicitness")
                                .and_then(|v| v.as_str())
                                .map(|s| s.eq_ignore_ascii_case("explicit")),
                            copyright: item
                                .get("copyright")
                                .and_then(|v| v.as_str())
                                .map(|s| s.trim().to_string()),
                            editorial_note: item
                                .get("description")
                                .and_then(|v| v.as_str())
                                .map(|s| s.trim().to_string())
                                .filter(|s| !s.is_empty()),
                            palette: derive_palette(col_name, "search"),
                        });
                    }
                }
                Some("track") => {
                    if let Some(track_name) = item.get("trackName").and_then(|v| v.as_str()) {
                        let dur_ms = item
                            .get("trackTimeMillis")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(210_000);
                        let t_artist = item
                            .get("artistName")
                            .and_then(|v| v.as_str())
                            .unwrap_or(artist)
                            .to_string();
                        let track_num = item
                            .get("trackNumber")
                            .and_then(|v| v.as_u64())
                            .unwrap_or((tracks.len() + 1) as u64) as u32;
                        let disc_num = item
                            .get("discNumber")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(1) as u32;
                        let explicit = item
                            .get("trackExplicitness")
                            .and_then(|v| v.as_str())
                            .map(|s| s.eq_ignore_ascii_case("explicit"))
                            .unwrap_or(false);
                        tracks.push(CatalogTrackMeta {
                            title: track_name.to_string(),
                            artist: t_artist,
                            duration_sec: (dur_ms / 1000) as u32,
                            track_number: track_num,
                            disc_number: disc_num,
                            explicit,
                        });
                    }
                }
                _ => {}
            }
        }
        tracks.sort_by(|a, b| (a.disc_number, a.track_number).cmp(&(b.disc_number, b.track_number)));
        (album_meta, tracks)
    }
}

async fn fetch_quick_yt_songs(http: &Client, query: &str) -> Vec<Track> {
    let payload = json!({
        "context": {
            "client": {
                "clientName": "WEB",
                "clientVersion": "2.20250101.00.00",
                "hl": "en",
                "gl": "US"
            }
        },
        "query": query
    });
    let Ok(resp) = http
        .post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false")
        .timeout(Duration::from_millis(3200))
        .json(&payload)
        .send()
        .await
    else {
        return Vec::new();
    };
    let Ok(root) = resp.json::<Value>().await else {
        return Vec::new();
    };
    let mut tracks = Vec::new();
    if let Some(sections) = root
        .pointer("/contents/twoColumnSearchResultsRenderer/primaryContents/sectionListRenderer/contents")
        .and_then(|v| v.as_array())
    {
        for section in sections {
            if let Some(items) = section
                .pointer("/itemSectionRenderer/contents")
                .and_then(|v| v.as_array())
            {
                for item in items.iter().take(6) {
                    if let Some(v) = item.get("videoRenderer") {
                        if let Some((tr, _)) = parse_video_node(v) {
                            tracks.push(tr);
                        }
                    }
                }
            }
        }
    }
    tracks
}

fn parse_channel_renderer(ch: &Value) -> Option<ArtistResult> {
    let channel_id = ch.get("channelId")?.as_str()?.to_string();
    let raw_name = ch.pointer("/title/simpleText")?.as_str()?.trim();
    if raw_name.is_empty() {
        return None;
    }

    let badges = ch.get("ownerBadges").and_then(|v| v.as_array());
    let mut is_official_artist = false;
    let mut is_verified = false;
    if let Some(arr) = badges {
        for b in arr {
            let style = b
                .pointer("/metadataBadgeRenderer/style")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let tip = b
                .pointer("/metadataBadgeRenderer/tooltip")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            if style.contains("OFFICIAL_ARTIST")
                || style.contains("VERIFIED_ARTIST")
                || tip.contains("official artist")
            {
                is_official_artist = true;
                is_verified = true;
            } else if style.contains("VERIFIED") || tip.contains("verified") {
                is_verified = true;
            }
        }
    }

    let is_topic = raw_name.to_lowercase().ends_with("- topic");
    let clean_name = raw_name
        .trim_end_matches(" - Topic")
        .trim_end_matches(" - topic")
        .trim()
        .to_string();

    let raw_avatar = ch
        .pointer("/thumbnail/thumbnails")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let avatar = upgrade_yt_avatar(raw_avatar);

    // YouTube newer InnerTube swaps subscriberCountText (@handle) and videoCountText (11.8M subscribers)
    let sub_a = ch
        .pointer("/subscriberCountText/simpleText")
        .and_then(|v| v.as_str());
    let sub_b = ch
        .pointer("/videoCountText/simpleText")
        .and_then(|v| v.as_str());

    let mut handle: Option<String> = None;
    let mut subscriber_label: Option<String> = None;
    for candidate in [sub_a, sub_b].into_iter().flatten() {
        if candidate.starts_with('@') {
            handle = Some(candidate.to_string());
        } else if candidate.to_lowercase().contains("subscriber") {
            subscriber_label = Some(candidate.to_string());
        }
    }

    let classification = classify_youtube_channel(
        raw_name,
        handle.as_deref(),
        None,
        is_official_artist,
        is_verified,
    );

    Some(ArtistResult {
        id: format!("yt-{channel_id}"),
        name: clean_name.clone(),
        channel_id: Some(channel_id),
        channel_name: Some(raw_name.to_string()),
        channel_handle: handle.clone(),
        itunes_artist_id: None,
        avatar,
        verified: classification.verified,
        channel_kind: classification.channel_kind.to_string(),
        verification_tier: Some(classification.verification_tier.to_string()),
        is_studio_or_label: Some(classification.is_studio_or_label),
        channel_type_label: Some(classification.channel_type_label.to_string()),
        genre: if classification.is_studio_or_label {
            "Studio / Label".to_string()
        } else {
            "Music".to_string()
        },
        subtitle: build_channel_subtitle(
            handle.as_deref(),
            subscriber_label.as_deref(),
            classification.channel_type_label,
        ),
        subscriber_label,
        bio: None,
        score: if is_official_artist {
            1.15
        } else if is_topic {
            0.85
        } else if is_verified {
            0.7
        } else {
            0.25
        },
        palette: derive_palette(&clean_name, "search"),
    })
}

fn annotate_tracks_with_channels(tracks: &mut [Track], artists: &[ArtistResult]) {
    for track in tracks.iter_mut() {
        let Some(cid) = track.channel_id.as_deref() else {
            continue;
        };
        if let Some(ch) = artists
            .iter()
            .find(|a| a.channel_id.as_deref() == Some(cid))
        {
            track.channel_verified = Some(ch.verified);
            track.channel_kind = Some(ch.channel_kind.clone());
            if ch.verified {
                track.is_official = true;
                if ch.channel_kind == "topic_artist" {
                    track.source_kind = Some("art_track".to_string());
                } else if track.source_kind.as_deref() == Some("unofficial_upload") {
                    track.source_kind = Some("official_video".to_string());
                }
            }
        }
    }
}

fn score_track_relevance(track: &Track, q_norm: &str, artists: &[ArtistResult]) -> f32 {
    let title_sim = name_similarity(&normalize_text(&track.title), q_norm);
    let artist_norm = normalize_text(&track.artist);
    let artist_sim = name_similarity(&artist_norm, q_norm);
    let mut score = title_sim.max(artist_sim * 0.92);
    if artist_norm == q_norm && !q_norm.is_empty() {
        score += 0.45;
    }
    if track.is_official {
        score += 0.25;
    }
    if track.artwork_source.as_deref() == Some("studio") {
        score += 0.22;
    }
    if track.source_kind.as_deref() == Some("art_track") {
        score += 0.18;
    }
    if let Some(cid) = track.channel_id.as_deref() {
        if let Some(idx) = artists.iter().position(|a| a.channel_id.as_deref() == Some(cid)) {
            if idx == 0 && artists[0].verified {
                score += 0.55;
            } else if artists[idx].verified {
                score += 0.30;
            }
        }
    }
    score
}

fn merge_deezer_portraits(artists: &mut Vec<ArtistResult>, deezer: Vec<ArtistResult>) {
    let mut existing: HashSet<String> = artists
        .iter()
        .map(|a| normalize_text(&a.name))
        .collect();

    for dz in deezer {
        let key = normalize_text(&dz.name);
        if let Some(found) = artists
            .iter_mut()
            .find(|a| normalize_text(&a.name) == key)
        {
            if found.avatar.is_empty() && !dz.avatar.is_empty() {
                found.avatar = dz.avatar;
            }
            continue;
        }
        if !key.is_empty() && existing.insert(key) && artists.len() < 14 {
            artists.push(dz);
        }
    }
}

fn build_top_results_grid(
    query: &str,
    artists: &[ArtistResult],
    albums: &[AlbumResult],
    songs: &[Track],
) -> Vec<TopResultItem> {
    let mut items: Vec<TopResultItem> = Vec::with_capacity(6);
    let mut seen: HashSet<String> = HashSet::new();

    if let Some(primary) = compute_top_result(query, artists, albums, songs) {
        seen.insert(format!("{}:{}", primary.kind, primary.id));
        items.push(primary);
    }

    // Fill with top songs (up to 3)
    let mut added_songs = if items.first().map(|i| i.kind == "song").unwrap_or(false) {
        1
    } else {
        0
    };
    for song in songs {
        if items.len() >= 6 || added_songs >= 3 {
            break;
        }
        let k = format!("song:{}", song.video_id);
        if seen.insert(k) {
            items.push(TopResultItem {
                kind: "song".to_string(),
                id: song.video_id.clone(),
                title: song.title.clone(),
                subtitle: format!("Song · {}", song.artist),
                image: song.thumbnail.clone(),
                verified: song.is_official,
                verification_tier: None,
                channel_type_label: None,
                is_square_art: song.is_square_art.unwrap_or(false),
                artist: None,
                album: None,
                track: Some(song.clone()),
            });
            added_songs += 1;
        }
    }

    // Add top album (1-2)
    for alb in albums.iter().take(2) {
        if items.len() >= 6 {
            break;
        }
        let k = format!("album:{}", alb.id);
        if seen.insert(k) {
            items.push(TopResultItem {
                kind: "album".to_string(),
                id: alb.id.clone(),
                title: alb.title.clone(),
                subtitle: format!("Album · {}", alb.artist),
                image: alb.cover.clone(),
                verified: alb.is_official,
                verification_tier: None,
                channel_type_label: None,
                is_square_art: true,
                artist: None,
                album: Some(alb.clone()),
                track: None,
            });
        }
    }

    // Backfill remaining slots up to 6 with next songs or artists
    for song in songs {
        if items.len() >= 6 {
            break;
        }
        let k = format!("song:{}", song.video_id);
        if seen.insert(k) {
            items.push(TopResultItem {
                kind: "song".to_string(),
                id: song.video_id.clone(),
                title: song.title.clone(),
                subtitle: format!("Song · {}", song.artist),
                image: song.thumbnail.clone(),
                verified: song.is_official,
                verification_tier: None,
                channel_type_label: None,
                is_square_art: song.is_square_art.unwrap_or(false),
                artist: None,
                album: None,
                track: Some(song.clone()),
            });
        }
    }
    for art in artists {
        if items.len() >= 6 {
            break;
        }
        let k = format!("artist:{}", art.id);
        if seen.insert(k) {
            items.push(TopResultItem {
                kind: "artist".to_string(),
                id: art.id.clone(),
                title: art.name.clone(),
                subtitle: art.subtitle.clone(),
                image: art.avatar.clone(),
                verified: art.verified,
                verification_tier: art.verification_tier.clone(),
                channel_type_label: art.channel_type_label.clone(),
                is_square_art: true,
                artist: Some(art.clone()),
                album: None,
                track: None,
            });
        }
    }

    items
}

fn compute_top_result(
    query: &str,
    artists: &[ArtistResult],
    albums: &[AlbumResult],
    songs: &[Track],
) -> Option<TopResultItem> {
    let q_norm = normalize_text(query.trim_start_matches('@'));
    if let Some(best_artist) = artists.first() {
        let sim = name_similarity(&normalize_text(&best_artist.name), &q_norm);
        let handle_hit = best_artist
            .channel_handle
            .as_deref()
            .map(|h| {
                normalize_text(h.trim_start_matches('@')) == q_norm.replace(' ', "")
            })
            .unwrap_or(false);
        if (sim >= 0.65 || handle_hit) && (best_artist.verified || best_artist.channel_kind == "verified_artist") {
            return Some(TopResultItem {
                kind: "artist".to_string(),
                id: best_artist.id.clone(),
                title: best_artist.name.clone(),
                subtitle: best_artist.subtitle.clone(),
                image: best_artist.avatar.clone(),
                verified: best_artist.verified,
                verification_tier: best_artist.verification_tier.clone(),
                channel_type_label: best_artist.channel_type_label.clone(),
                is_square_art: true,
                artist: Some(best_artist.clone()),
                album: None,
                track: None,
            });
        }
    }
    // Promote exact-match official Album queries (e.g. "Sahra", "GNX", "After Hours") directly to Top Result!
    if let Some(best_album) = albums.first() {
        let alb_sim = name_similarity(&normalize_text(&best_album.title), &q_norm);
        let combined_sim = name_similarity(
            &normalize_text(&format!("{} {}", best_album.artist, best_album.title)),
            &q_norm,
        );
        if (alb_sim >= 0.88 || combined_sim >= 0.85) && best_album.kind.as_deref() != Some("single") {
            let kind_label = if best_album.kind.as_deref() == Some("ep") { "EP" } else { "Album" };
            return Some(TopResultItem {
                kind: "album".to_string(),
                id: best_album.id.clone(),
                title: best_album.title.clone(),
                subtitle: format!("{kind_label} · {}", best_album.artist),
                image: best_album.cover.clone(),
                verified: best_album.is_official,
                verification_tier: None,
                channel_type_label: None,
                is_square_art: true,
                artist: None,
                album: Some(best_album.clone()),
                track: None,
            });
        }
    }
    if let Some(best_song) = songs.first() {
        return Some(TopResultItem {
            kind: "song".to_string(),
            id: best_song.video_id.clone(),
            title: best_song.title.clone(),
            subtitle: format!("Song · {}", best_song.artist),
            image: best_song.thumbnail.clone(),
            verified: best_song.is_official,
            verification_tier: None,
            channel_type_label: None,
            is_square_art: best_song.is_square_art.unwrap_or(false),
            artist: None,
            album: None,
            track: Some(best_song.clone()),
        });
    }
    if let Some(best_album) = albums.first() {
        return Some(TopResultItem {
            kind: "album".to_string(),
            id: best_album.id.clone(),
            title: best_album.title.clone(),
            subtitle: format!("Album · {}", best_album.artist),
            image: best_album.cover.clone(),
            verified: best_album.is_official,
            verification_tier: None,
            channel_type_label: None,
            is_square_art: true,
            artist: None,
            album: Some(best_album.clone()),
            track: None,
        });
    }
    None
}

fn build_channel_subtitle(
    handle: Option<&str>,
    subscribers: Option<&str>,
    type_label: &str,
) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(h) = handle {
        parts.push(h.to_string());
    }
    if let Some(s) = subscribers {
        parts.push(s.to_string());
    }
    if parts.is_empty() {
        type_label.to_string()
    } else {
        parts.join(" · ")
    }
}

fn normalize_text(input: &str) -> String {
    input
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn normalize_song_key(title: &str) -> String {
    let cleaned = title
        .to_lowercase()
        .replace("(official audio)", "")
        .replace("(official video)", "")
        .replace("(official music video)", "")
        .replace("[official audio]", "")
        .replace("[official video]", "")
        .replace("(audio)", "")
        .replace("(lyric video)", "");
    normalize_text(&cleaned)
}

fn name_similarity(a: &str, b: &str) -> f32 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    if a == b {
        return 1.0;
    }
    if a.starts_with(b) || b.starts_with(a) {
        return 0.86;
    }
    if a.contains(b) || b.contains(a) {
        return 0.72;
    }
    let a_toks: HashSet<&str> = a.split_whitespace().collect();
    let b_toks: HashSet<&str> = b.split_whitespace().collect();
    let inter = a_toks.intersection(&b_toks).count() as f32;
    let union = a_toks.union(&b_toks).count().max(1) as f32;
    inter / union
}

fn slugify(input: &str) -> String {
    let s: String = input
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    s.trim_matches('-').to_string()
}

fn format_duration(sec: u32) -> String {
    format!("{}:{:02}", sec / 60, sec % 60)
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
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

fn build_artist_catalog_aliases(primary_name: &str, requested_name: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push_unique = |raw: &str| {
        let clean = raw.trim();
        if clean.len() < 2 {
            return;
        }
        let norm = normalize_text(clean);
        if !norm.is_empty() && !out.iter().any(|x| normalize_text(x) == norm) {
            out.push(clean.to_string());
        }
    };

    push_unique(primary_name);

    // Strip common YouTube channel suffixes (Officiel, Official, Music, VEVO, TV, Channel)
    let mut stripped = primary_name.trim().to_string();
    for suffix in [
        " Officiel",
        " officiel",
        " Official",
        " official",
        " Music",
        " music",
        " VEVO",
        " vevo",
        " Channel",
        " TV",
    ] {
        if let Some(s) = stripped.strip_suffix(suffix) {
            stripped = s.trim().to_string();
        }
    }
    push_unique(&stripped);

    // Handle North African honorific prefix ("Cheb Khaled" <-> "Khaled") safely
    let lower_stripped = stripped.to_lowercase();
    if let Some(rest) = lower_stripped.strip_prefix("cheb ") {
        if rest.trim().len() >= 3 {
            let orig_rest = stripped[5..].trim();
            push_unique(orig_rest);
        }
    }

    if let Some(req) = requested_name {
        let req_clean = req.trim();
        let req_norm = normalize_text(req_clean);
        let prim_norm = normalize_text(&stripped);
        if !req_norm.is_empty() && req_norm != prim_norm {
            let shares_identity = req_norm.contains(&prim_norm)
                || prim_norm.contains(&req_norm)
                || req_norm.strip_prefix("cheb ") == Some(prim_norm.as_str())
                || prim_norm.strip_prefix("cheb ") == Some(req_norm.as_str());
            // Block persona-modifier clashes like "dj khaled" vs "khaled"
            let has_clash = ["dj ", "mc ", "lil ", "big ", "young ", "dr ", "mr "]
                .iter()
                .any(|p| req_norm.starts_with(p) != prim_norm.starts_with(p));
            if shares_identity && !has_clash {
                push_unique(req_clean);
            }
        }
    }
    out
}

fn artist_matches_aliases(candidate_artist: &str, aliases: &[String]) -> bool {
    let cand_norm = normalize_text(candidate_artist);
    if cand_norm.is_empty() {
        return false;
    }
    // Check each alias strictly (allowing "Cheb Khaled" <-> "Khaled" while blocking "DJ Khaled")
    let has_persona = |s: &str| {
        ["dj ", "mc ", "lil ", "big ", "young ", "dr ", "mr "]
            .iter()
            .any(|p| s.starts_with(p) || s.contains(&format!(" {p}")))
    };
    for alias in aliases {
        let a_norm = normalize_text(alias);
        if a_norm.is_empty() {
            continue;
        }
        if cand_norm == a_norm {
            return true;
        }
        if has_persona(&cand_norm) != has_persona(&a_norm) {
            continue;
        }
        if cand_norm.strip_prefix("cheb ") == Some(a_norm.as_str())
            || a_norm.strip_prefix("cheb ") == Some(cand_norm.as_str())
        {
            return true;
        }
    }
    false
}

fn is_live_album_title(title: &str) -> bool {
    let l = title.to_lowercase();
    l.contains(" live")
        || l.starts_with("live ")
        || l.contains("(live")
        || l.contains("en concert")
        || l.contains("olympia")
        || l.contains("bercy")
        || l.contains("unplugged")
        || l.contains("hafla")
        || l.contains("mtv live")
}

fn is_catalog_knockoff(title: &str) -> bool {
    let tl = title.to_lowercase();
    tl.contains("(cover")
        || tl.contains("tribute to")
        || tl.contains("karaoke")
        || tl.contains("made famous by")
        || tl.contains("piano version")
        || tl.contains("lullaby")
        || tl.contains("8-bit")
}

fn merge_search_albums(
    itunes_albums: Vec<AlbumResult>,
    ytm_albums: Vec<AlbumResult>,
) -> Vec<AlbumResult> {
    let mut out: Vec<AlbumResult> = Vec::with_capacity(itunes_albums.len() + ytm_albums.len());
    let mut seen: HashSet<String> = HashSet::new();

    for alb in itunes_albums.into_iter().chain(ytm_albums.into_iter()) {
        let key = format!(
            "{}::{}",
            canonical_release_key(&alb.title),
            normalize_text(&alb.artist)
        );
        if key.starts_with("::") || !seen.insert(key) {
            continue;
        }
        out.push(alb);
    }
    out
}

fn score_album_relevance(
    alb: &AlbumResult,
    q_norm: &str,
    artists: &[ArtistResult],
    songs: &[Track],
) -> f32 {
    let title_norm = normalize_text(&alb.title);
    let artist_norm = normalize_text(&alb.artist);
    let combined_norm = format!("{artist_norm} {title_norm}");

    let title_sim = name_similarity(&title_norm, q_norm);
    let artist_sim = name_similarity(&artist_norm, q_norm);
    let combined_sim = name_similarity(&combined_norm, q_norm);

    let mut score = title_sim
        .max(artist_sim * 0.90)
        .max(combined_sim * 0.96);

    if title_norm == q_norm && !q_norm.is_empty() {
        score += 0.55;
    }

    // Authority signal: strongly boost albums whose artist matches a top artist or song returned for this query
    // (e.g. searching "GNX" -> Kendrick Lamar's official GNX album beats obscure homonym albums!)
    if !artist_norm.is_empty() {
        let matches_top_song_artist = songs.iter().take(6).any(|s| {
            let s_art = normalize_text(&s.artist);
            !s_art.is_empty() && (s_art == artist_norm || s_art.contains(&artist_norm) || artist_norm.contains(&s_art))
        });
        let matches_top_artist = artists.iter().take(4).any(|a| {
            let a_norm = normalize_text(&a.name);
            !a_norm.is_empty() && (a_norm == artist_norm || a_norm.contains(&artist_norm) || artist_norm.contains(&a_norm))
        });
        if matches_top_song_artist {
            score += 0.45;
        }
        if matches_top_artist {
            score += 0.30;
        }
    }

    // Prefer full albums & EPs over 1-track singles in the Albums rail
    match alb.kind.as_deref() {
        Some("album") => score += 0.22,
        Some("ep") => score += 0.12,
        _ => {}
    }
    score += (alb.track_count.min(20) as f32) * 0.012;
    score
}

fn upgrade_ytm_square_thumb(raw_url: &str) -> String {
    let mut url = normalize_https_url(raw_url);
    if url.contains("lh3.googleusercontent.com") || url.contains("yt3.googleusercontent.com") {
        if let Some(eq_idx) = url.rfind('=') {
            url.truncate(eq_idx);
            url.push_str("=w600-h600-l90-rj");
        }
    }
    url
}

fn parse_mmss_seconds(label: &str) -> u32 {
    let parts: Vec<u32> = label
        .split(':')
        .filter_map(|p| p.trim().parse::<u32>().ok())
        .collect();
    match parts.as_slice() {
        [m, s] => m * 60 + s,
        [h, m, s] => h * 3600 + m * 60 + s,
        _ => 210,
    }
}
