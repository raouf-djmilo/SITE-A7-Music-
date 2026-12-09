use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use dashmap::DashMap;
use reqwest::Client;
use serde_json::{json, Value};
use tokio::sync::{broadcast, Semaphore};

use crate::channel_engine::{
    browse_youtube_channel_deep, classify_youtube_channel, merge_and_disambiguate_channels,
    normalize_channel_text, parse_playlist_node, parse_video_node, pick_best_exact_channel,
    strict_channel_track_score, strict_track_belongs_to_channel, upgrade_yt_avatar,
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
    PlaylistResult, StructuredSearchResponse, TopResultItem, Track,
};

const CACHE_TTL: Duration = Duration::from_secs(600);
const MAX_CACHE_ENTRIES: usize = 400;
const MAX_CONCURRENT_SEARCHES: usize = 24;
const YT_CHANNEL_SEARCH_PARAMS: &str = "EgIQAg==";

pub struct SearchEngine {
    http: Client,
    covers: Arc<CoverEngine>,
    structured_cache: DashMap<String, (Instant, StructuredSearchResponse)>,
    artist_cache: DashMap<String, (Instant, ArtistProfileResponse)>,
    album_cache: DashMap<String, (Instant, AlbumDetailResponse)>,
    playlist_cache: DashMap<String, (Instant, PlaylistDetailResponse)>,
    in_flight_structured: DashMap<String, broadcast::Sender<StructuredSearchResponse>>,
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
            artist_cache: DashMap::with_capacity(64),
            album_cache: DashMap::with_capacity(64),
            playlist_cache: DashMap::with_capacity(64),
            in_flight_structured: DashMap::new(),
            in_flight_artist: DashMap::new(),
            in_flight_album: DashMap::new(),
            in_flight_playlist: DashMap::new(),
            limit: Arc::new(Semaphore::new(MAX_CONCURRENT_SEARCHES)),
        }
    }

    pub fn cache_len(&self) -> usize {
        self.structured_cache.len()
            + self.artist_cache.len()
            + self.album_cache.len()
            + self.playlist_cache.len()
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
        let (yt_raw, yt_channels, catalog_artists, catalog_albums) = tokio::join!(
            self.fetch_youtube_entities(query, None),
            self.fetch_youtube_channels(query),
            self.fetch_catalog_artists(q_clean),
            self.fetch_catalog_albums(q_clean),
        );

        let (mut yt_inline_artists, yt_playlists, mut yt_songs, mut yt_videos) = yt_raw;
        yt_inline_artists.extend(yt_channels);

        self.covers.enrich_tracks(&mut yt_songs, 850).await;

        let artists =
            merge_and_disambiguate_channels(query, yt_inline_artists, &catalog_artists);

        annotate_tracks_with_channels(&mut yt_songs, &artists);
        annotate_tracks_with_channels(&mut yt_videos, &artists);

        let q_norm = normalize_text(q_clean);
        yt_songs.sort_by(|a, b| {
            let sa = score_track_relevance(a, &q_norm, &artists);
            let sb = score_track_relevance(b, &q_norm, &artists);
            sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
        });

        let mut albums = catalog_albums;
        albums.sort_by(|a, b| {
            let sa = name_similarity(&normalize_text(&a.title), &q_norm)
                .max(name_similarity(&normalize_text(&a.artist), &q_norm) * 0.9);
            let sb = name_similarity(&normalize_text(&b.title), &q_norm)
                .max(name_similarity(&normalize_text(&b.artist), &q_norm) * 0.9);
            sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
        });
        albums.truncate(12);

        let mut playlists = yt_playlists;
        playlists.truncate(8);

        let top_result = compute_top_result(query, &artists, &albums, &yt_songs);
        self.covers.enrich_tracks(&mut yt_videos, 450).await;

        StructuredSearchResponse {
            engine: "a7-rust-axum/2.1".to_string(),
            query: query.to_string(),
            cached: false,
            latency_ms: started.elapsed().as_millis() as u64,
            top_result,
            artists,
            albums,
            playlists,
            songs: yt_songs,
            videos: yt_videos,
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
        let is_primary_artist_for_name = is_official_artist_tier
            && match (&resolved_channel_id, &top_homonym_cid) {
                (Some(rc), Some(tc)) => rc == tc,
                _ => true,
            };

        let allow_topic_supplement = is_primary_artist_for_name;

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

        // Attach iTunes studio discography ONLY for primary official artists (never studios or fan channels!)
        let (itunes_artist_id, genre_opt, raw_releases) = if is_primary_artist_for_name {
            self.fetch_exact_artist_discography(&final_name).await
        } else {
            (None, None, Vec::new())
        };
        let all_releases = dedupe_artist_releases(raw_releases);

        let latest_release = all_releases.first().cloned();
        let albums: Vec<AlbumResult> = all_releases
            .iter()
            .filter(|a| a.kind.as_deref() == Some("album"))
            .cloned()
            .collect();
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
        let yt_audio_query = format!("{artist} {title} official audio");
        let yt_mv_query = format!("{artist} {title} official music video");

        let (catalog_res, yt_audio_res, yt_mv_res, artist_discog_res) = tokio::join!(
            self.fetch_album_catalog_tracks(title, artist, collection_id),
            self.fetch_youtube_entities(&yt_audio_query, None),
            self.fetch_youtube_entities(&yt_mv_query, None),
            self.fetch_exact_artist_discography(artist),
        );

        let (album_meta, catalog_tracks) = catalog_res;
        let (_, _, mut yt_songs, yt_audio_vids) = yt_audio_res;
        let (_, _, mv_songs, mv_videos) = yt_mv_res;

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

        let mut final_tracks: Vec<Track> = Vec::new();
        for (idx, opt_yt) in resolved_pairs {
            if let Some(mut tr) = opt_yt {
                let meta = &catalog_tracks[idx];
                tr.title = meta.title.clone();
                tr.artist = meta.artist.clone();
                tr.album = Some(resolved_album_title.clone());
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
    ) -> (Option<String>, Option<String>, Vec<AlbumResult>) {
        let encoded = url_encode(artist_name);
        let search_url = format!(
            "https://itunes.apple.com/search?term={encoded}&media=music&entity=musicArtist&limit=8"
        );
        let Ok(resp) = self
            .http
            .get(&search_url)
            .timeout(Duration::from_millis(1400))
            .send()
            .await
        else {
            return (None, None, Vec::new());
        };
        let Ok(json) = resp.json::<Value>().await else {
            return (None, None, Vec::new());
        };
        let norm_target = normalize_text(artist_name);
        let exact_artist = json
            .get("results")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter().find(|r| {
                    r.get("artistName")
                        .and_then(|v| v.as_str())
                        .map(|n| normalize_text(n) == norm_target)
                        .unwrap_or(false)
                })
            });

        let Some(artist_obj) = exact_artist else {
            return (None, None, Vec::new());
        };

        let artist_id = artist_obj
            .get("artistId")
            .and_then(|v| v.as_u64())
            .map(|id| id.to_string());
        let genre = artist_obj
            .get("primaryGenreName")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let Some(aid) = artist_id.as_deref() else {
            return (None, genre, Vec::new());
        };

        let lookup_url =
            format!("https://itunes.apple.com/lookup?id={aid}&entity=album&limit=100");
        let Ok(lresp) = self
            .http
            .get(&lookup_url)
            .timeout(Duration::from_millis(1800))
            .send()
            .await
        else {
            return (artist_id, genre, Vec::new());
        };
        let Ok(ljson) = lresp.json::<Value>().await else {
            return (artist_id, genre, Vec::new());
        };

        let mut releases: Vec<(String, AlbumResult)> = Vec::new();
        let mut seen_titles: HashSet<String> = HashSet::new();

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
            if !seen_titles.insert(normalize_text(title)) {
                continue;
            }

            let raw_date = item
                .get("releaseDate")
                .and_then(|v| v.as_str())
                .unwrap_or("2020-01-01");
            let year = raw_date.get(0..4).unwrap_or("2025").to_string();
            let track_count = item.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
            let title_l = title.to_lowercase();
            let kind = if title_l.ends_with("- single") || track_count <= 3 {
                "single"
            } else if title_l.ends_with("- ep") || track_count <= 6 {
                "ep"
            } else {
                "album"
            };
            let cid = item
                .get("collectionId")
                .and_then(|v| v.as_u64())
                .map(|v| v.to_string());

            releases.push((
                raw_date.to_string(),
                AlbumResult {
                    id: cid
                        .as_ref()
                        .map(|c| format!("alb-{c}"))
                        .unwrap_or_else(|| format!("alb-{}", slugify(title))),
                    collection_id: cid,
                    title: title.trim().to_string(),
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
                    palette: derive_palette(title, "search"),
                },
            ));
        }

        releases.sort_by(|a, b| b.0.cmp(&a.0));
        let sorted: Vec<AlbumResult> = releases.into_iter().map(|(_, alb)| alb).collect();
        (artist_id, genre, sorted)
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
            "https://itunes.apple.com/search?term={encoded}&media=music&entity=album&limit=12"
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
            let Some(title) = item.get("collectionName").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(artist) = item.get("artistName").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(art) = item.get("artworkUrl100").and_then(|v| v.as_str()) else {
                continue;
            };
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
            let title_l = title.to_lowercase();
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
                    .unwrap_or_else(|| format!("alb-{}", slugify(title))),
                collection_id: cid,
                title: title.trim().to_string(),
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
                palette: derive_palette(title, "search"),
            });
        }
        out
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
