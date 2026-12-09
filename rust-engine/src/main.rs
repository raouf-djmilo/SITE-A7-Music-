mod channel_engine;
mod collection_engine;
mod color_engine;
mod cover_engine;
mod download_engine;
mod engine;
mod img_proxy;
mod models;
mod mp4_muxer;
mod search_engine;
mod stream_engine;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::{
    extract::{ConnectInfo, Query, Request, State},
    http::{header, HeaderMap, StatusCode, Uri},
    middleware::{self, Next},
    response::{Redirect, Response},
    routing::get,
    Json, Router,
};
use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};
use tracing_subscriber::EnvFilter;

use crate::color_engine::derive_palette;
use crate::engine::MusicEngine;
use crate::models::{
    AlbumDetailResponse, ArtistProfileResponse, AtmosphericPalette, CoverResolution,
    HealthResponse, HomeFeedResponse, PlaylistDetailResponse, RadioResponse, SearchResponse,
    SearchSuggestResponse, StreamResolution, StructuredSearchResponse, VideoFormatsResponse,
};

const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);
const RATE_LIMIT_MAX_REQ: u32 = 160;
const RATE_LIMIT_MAX_IPS: usize = 8192;

#[derive(Clone)]
struct AppState {
    engine: Arc<MusicEngine>,
    rate_buckets: Arc<DashMap<String, (Instant, u32)>>,
}

#[derive(Deserialize)]
struct SearchParams {
    q: Option<String>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
struct RadioParams {
    seed: Option<String>,
    mood: Option<String>,
}

#[derive(Deserialize)]
struct PaletteParams {
    id: Option<String>,
    category: Option<String>,
}

#[derive(Deserialize)]
struct CoverParams {
    #[serde(rename = "videoId")]
    video_id: Option<String>,
    title: Option<String>,
    artist: Option<String>,
}

#[derive(Deserialize)]
struct StreamParams {
    #[serde(rename = "videoId")]
    video_id: Option<String>,
    title: Option<String>,
    artist: Option<String>,
    #[serde(rename = "durationSec")]
    duration_sec: Option<u32>,
}

#[derive(Deserialize)]
struct ImgParams {
    url: Option<String>,
    mode: Option<String>,
}

#[derive(Deserialize)]
struct ArtistParams {
    name: Option<String>,
    #[serde(rename = "channelId")]
    channel_id: Option<String>,
}

#[derive(Deserialize)]
struct AlbumParams {
    title: Option<String>,
    artist: Option<String>,
    #[serde(rename = "collectionId")]
    collection_id: Option<String>,
}

#[derive(Deserialize)]
struct PlaylistParams {
    id: Option<String>,
    title: Option<String>,
    curator: Option<String>,
}

#[derive(Deserialize)]
struct DownloadAudioParams {
    #[serde(rename = "videoId")]
    video_id: Option<String>,
    title: Option<String>,
    artist: Option<String>,
    #[serde(rename = "durationSec")]
    duration_sec: Option<u32>,
    format: Option<String>,
}

#[derive(Deserialize)]
struct DownloadVideoParams {
    #[serde(rename = "videoId")]
    video_id: Option<String>,
    title: Option<String>,
    artist: Option<String>,
    #[serde(rename = "durationSec")]
    duration_sec: Option<u32>,
    quality: Option<String>,
    itag: Option<u32>,
}

/// Lightweight per-IP sliding-window rate limiter + request concurrency telemetry guard.
async fn stability_guard(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    let ip_key = req
        .headers()
        .get("cf-connecting-ip")
        .or_else(|| req.headers().get("x-forwarded-for"))
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(|s| s.trim().to_string())
        .or_else(|| {
            req.extensions()
                .get::<ConnectInfo<SocketAddr>>()
                .map(|ci| ci.0.ip().to_string())
        })
        .unwrap_or_else(|| "unknown".to_string());

    if state.rate_buckets.len() < RATE_LIMIT_MAX_IPS || state.rate_buckets.contains_key(&ip_key) {
        let mut entry = state
            .rate_buckets
            .entry(ip_key)
            .or_insert_with(|| (Instant::now(), 0));
        if entry.0.elapsed() >= RATE_LIMIT_WINDOW {
            entry.0 = Instant::now();
            entry.1 = 1;
        } else {
            entry.1 += 1;
            if entry.1 > RATE_LIMIT_MAX_REQ {
                return Err(StatusCode::TOO_MANY_REQUESTS);
            }
        }
    }

    state.engine.track_request_start();
    let res = next.run(req).await;
    state.engine.track_request_end();
    Ok(res)
}

async fn health(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok".to_string(),
        schema_version: "2.0".to_string(),
        engine: "a7-rust-axum".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        uptime_sec: state.engine.uptime_sec(),
        active_requests: state.engine.active_requests(),
        total_requests: state.engine.total_requests(),
        cache_entries: state.engine.cache_len(),
        stream_cache_entries: state.engine.stream_cache_len(),
        img_cache_bytes: state.engine.img_cache_bytes(),
        circuit_open: state.engine.is_stream_circuit_open().await,
    })
}

async fn home(State(state): State<AppState>) -> Json<HomeFeedResponse> {
    Json(state.engine.home_feed().await)
}

async fn search(
    State(state): State<AppState>,
    Query(params): Query<SearchParams>,
) -> Json<SearchResponse> {
    let q = params.q.unwrap_or_default();
    let limit = params.limit.unwrap_or(16).clamp(1, 30);
    let (tracks, cached) = state.engine.search(&q, limit).await;

    Json(SearchResponse {
        engine: "a7-rust-axum/2.0".to_string(),
        query: q,
        cached,
        tracks,
    })
}

async fn suggest(
    State(state): State<AppState>,
    Query(params): Query<SearchParams>,
) -> Json<SearchSuggestResponse> {
    let q = params.q.unwrap_or_default();
    Json(state.engine.suggest_search(&q).await)
}

async fn search_structured(
    State(state): State<AppState>,
    Query(params): Query<SearchParams>,
) -> Json<StructuredSearchResponse> {
    let q = params.q.unwrap_or_default();
    Json(state.engine.search_structured(&q).await)
}

async fn artist(
    State(state): State<AppState>,
    Query(params): Query<ArtistParams>,
) -> Json<ArtistProfileResponse> {
    let name = params.name.unwrap_or_default();
    Json(
        state
            .engine
            .artist_profile(&name, params.channel_id.as_deref())
            .await,
    )
}

async fn album(
    State(state): State<AppState>,
    Query(params): Query<AlbumParams>,
) -> Json<AlbumDetailResponse> {
    let title = params.title.unwrap_or_default();
    let artist = params.artist.unwrap_or_default();
    Json(
        state
            .engine
            .album_detail(&title, &artist, params.collection_id.as_deref())
            .await,
    )
}

async fn playlist(
    State(state): State<AppState>,
    Query(params): Query<PlaylistParams>,
) -> Json<PlaylistDetailResponse> {
    let id = params.id.unwrap_or_default();
    let title = params.title.unwrap_or_default();
    let curator = params.curator.unwrap_or_default();
    Json(state.engine.playlist_detail(&id, &title, &curator).await)
}

async fn radio(
    State(state): State<AppState>,
    Query(params): Query<RadioParams>,
) -> Json<RadioResponse> {
    let seed = params.seed.unwrap_or_default();
    let mood = params.mood.unwrap_or_else(|| "hits".to_string());
    let tracks = state.engine.radio(&seed, &mood).await;

    Json(RadioResponse {
        engine: "a7-rust-axum/2.0".to_string(),
        mood,
        seed,
        tracks,
    })
}

async fn cover(
    State(state): State<AppState>,
    Query(params): Query<CoverParams>,
) -> Json<CoverResolution> {
    let video_id = params.video_id.unwrap_or_default();
    let title = params.title.unwrap_or_default();
    let artist = params.artist.unwrap_or_default();
    Json(state.engine.resolve_cover(&video_id, &title, &artist).await)
}

async fn stream(
    State(state): State<AppState>,
    Query(params): Query<StreamParams>,
) -> Json<StreamResolution> {
    let video_id = params.video_id.unwrap_or_default();
    let title = params.title.unwrap_or_default();
    let artist = params.artist.unwrap_or_default();
    let duration_sec = params.duration_sec.unwrap_or(0);
    Json(
        state
            .engine
            .resolve_stream(&video_id, &title, &artist, duration_sec)
            .await,
    )
}

async fn img(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(params): Query<ImgParams>,
) -> Response {
    let url = params.url.unwrap_or_default();
    let color_mode = params.mode.as_deref() == Some("color");
    let inm = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok());
    state.engine.proxy_image(&url, color_mode, inm).await
}

async fn palette(Query(params): Query<PaletteParams>) -> Json<AtmosphericPalette> {
    let id = params.id.unwrap_or_else(|| "a7music".to_string());
    let category = params.category.unwrap_or_else(|| "search".to_string());
    Json(derive_palette(&id, &category))
}

async fn video_formats(
    State(state): State<AppState>,
    Query(params): Query<DownloadVideoParams>,
) -> Json<VideoFormatsResponse> {
    let video_id = params.video_id.unwrap_or_default();
    let title = params.title.unwrap_or_default();
    let artist = params.artist.unwrap_or_default();
    let duration_sec = params.duration_sec.unwrap_or(0);
    Json(
        state
            .engine
            .probe_video_formats(&video_id, &title, &artist, duration_sec)
            .await,
    )
}

async fn download_audio(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(params): Query<DownloadAudioParams>,
) -> Response {
    let video_id = params.video_id.unwrap_or_default();
    let title = params.title.unwrap_or_default();
    let artist = params.artist.unwrap_or_default();
    let duration_sec = params.duration_sec.unwrap_or(0);
    let format = params.format.unwrap_or_else(|| "m4a".to_string());
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    state
        .engine
        .download_audio(&video_id, &title, &artist, duration_sec, &format, range)
        .await
}

async fn download_video(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(params): Query<DownloadVideoParams>,
) -> Response {
    let video_id = params.video_id.unwrap_or_default();
    let title = params.title.unwrap_or_default();
    let artist = params.artist.unwrap_or_default();
    let duration_sec = params.duration_sec.unwrap_or(0);
    let quality = params.quality.unwrap_or_else(|| "auto".to_string());
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    state
        .engine
        .download_video(
            &video_id,
            &title,
            &artist,
            duration_sec,
            &quality,
            params.itag,
            range,
        )
        .await
}

#[derive(Deserialize)]
struct PlayableParams {
    #[serde(rename = "videoId")]
    video_id: Option<String>,
    title: Option<String>,
    artist: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlayableResponse {
    video_id: String,
    query: String,
    candidates: Vec<crate::models::Track>,
    embeddable_count: usize,
    latency_ms: u64,
    cached: bool,
}

async fn playable(
    State(state): State<AppState>,
    Query(params): Query<PlayableParams>,
) -> Json<PlayableResponse> {
    let started = Instant::now();
    let video_id = params.video_id.unwrap_or_default().trim().to_string();
    let title = params.title.unwrap_or_default().trim().to_string();
    let artist = params.artist.unwrap_or_default().trim().to_string();
    let query = format!("{title} {artist}").trim().to_string();

    let (candidates, cached) = if !query.is_empty() {
        let (items, was_cached) = state.engine.search(&query, 8).await;
        let filtered = items
            .into_iter()
            .filter(|t| !t.video_id.is_empty() && t.video_id != video_id)
            .collect::<Vec<_>>();
        (filtered, was_cached)
    } else {
        (Vec::new(), false)
    };

    let embeddable_count = candidates.len();
    Json(PlayableResponse {
        video_id,
        query,
        candidates,
        embeddable_count,
        latency_ms: started.elapsed().as_millis() as u64,
        cached,
    })
}

async fn redirect_legacy_to_root(uri: Uri) -> Redirect {
    match uri.query() {
        Some(q) if !q.is_empty() => Redirect::permanent(&format!("/?{q}")),
        _ => Redirect::permanent("/"),
    }
}

fn resolve_web_dist_dir() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(custom) = std::env::var("WEB_DIST_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    candidates.push(PathBuf::from("dist/app/browser"));
    candidates.push(PathBuf::from("../dist/app/browser"));

    candidates
        .into_iter()
        .find(|dir| dir.join("index.html").is_file())
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let engine = Arc::new(MusicEngine::new());
    engine.spawn_memory_reaper();

    let rate_buckets: Arc<DashMap<String, (Instant, u32)>> = Arc::new(DashMap::with_capacity(256));
    let buckets_bg = Arc::clone(&rate_buckets);
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(120));
        loop {
            interval.tick().await;
            buckets_bg.retain(|_, (ts, _)| ts.elapsed() < RATE_LIMIT_WINDOW);
        }
    });

    let state = AppState {
        engine,
        rate_buckets,
    };

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    // JSON API routes benefit from gzip compression
    let json_routes = Router::new()
        .route("/api/music/health", get(health))
        .route("/api/music/home", get(home))
        .route("/api/music/search", get(search))
        .route("/api/music/suggest", get(suggest))
        .route("/api/music/search/structured", get(search_structured))
        .route("/api/music/artist", get(artist))
        .route("/api/music/album", get(album))
        .route("/api/music/playlist", get(playlist))
        .route("/api/music/radio", get(radio))
        .route("/api/music/cover", get(cover))
        .route("/api/music/stream", get(stream))
        .route("/api/music/playable", get(playable))
        .route("/api/music/video-formats", get(video_formats))
        .route("/api/music/palette", get(palette))
        .layer(CompressionLayer::new());

    // Binary streaming routes MUST NEVER be gzip-compressed: keeps exact Content-Length,
    // preserves Accept-Ranges / HTTP 206 resume, and prevents abrupt gzip EOF stream drops!
    let binary_routes = Router::new()
        .route("/api/music/download", get(download_audio))
        .route("/api/music/download-video", get(download_video))
        .route("/api/music/img", get(img));

    let api_routes = Router::new()
        .merge(json_routes)
        .merge(binary_routes)
        .layer(middleware::from_fn_with_state(state.clone(), stability_guard))
        .with_state(state);

    let mut app = Router::new().merge(api_routes);

    let web_dist_dir = resolve_web_dist_dir();
    if let Some(ref web_dir) = web_dist_dir {
        let index_file = web_dir.join("index.html");
        let static_service = ServeDir::new(web_dir)
            .append_index_html_on_directories(true)
            .fallback(ServeFile::new(index_file));

        app = app
            .route("/listen", get(redirect_legacy_to_root))
            .route("/listen/", get(redirect_legacy_to_root))
            .route("/overview", get(redirect_legacy_to_root))
            .route("/overview/", get(redirect_legacy_to_root))
            .fallback_service(static_service);
    }

    let app = app.layer(cors);

    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8080);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));

    tracing::info!("A7 Music Rust Engine v2.0 listening on http://{addr}");
    if let Some(ref web_dir) = web_dist_dir {
        tracing::info!(
            "A7 Music Web Player ready at http://localhost:{port}/ (serving {})",
            web_dir.display()
        );
    }

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind TCP listener");
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        let _ = tokio::signal::ctrl_c().await;
        tracing::info!("Shutting down A7 Music Rust Engine gracefully...");
    })
    .await
    .expect("server error");
}
