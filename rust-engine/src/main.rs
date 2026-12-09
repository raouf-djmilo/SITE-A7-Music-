mod channel_engine;
mod collection_engine;
mod color_engine;
mod cover_engine;
mod engine;
mod models;
mod search_engine;

use std::net::SocketAddr;
use std::sync::Arc;

use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};
use tracing_subscriber::EnvFilter;

use crate::color_engine::derive_palette;
use crate::engine::MusicEngine;
use crate::models::{
    AlbumDetailResponse, ArtistProfileResponse, AtmosphericPalette, CoverResolution,
    HealthResponse, HomeFeedResponse, PlaylistDetailResponse, RadioResponse, SearchResponse,
    StructuredSearchResponse,
};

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

async fn health(State(engine): State<Arc<MusicEngine>>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok".to_string(),
        engine: "a7-rust-axum".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        cache_entries: engine.cache_len(),
    })
}

async fn home(State(engine): State<Arc<MusicEngine>>) -> Json<HomeFeedResponse> {
    Json(engine.home_feed().await)
}

async fn search(
    State(engine): State<Arc<MusicEngine>>,
    Query(params): Query<SearchParams>,
) -> Json<SearchResponse> {
    let q = params.q.unwrap_or_default();
    let limit = params.limit.unwrap_or(16).clamp(1, 30);
    let (tracks, cached) = engine.search(&q, limit).await;

    Json(SearchResponse {
        engine: "a7-rust-axum/1.3".to_string(),
        query: q,
        cached,
        tracks,
    })
}

async fn search_structured(
    State(engine): State<Arc<MusicEngine>>,
    Query(params): Query<SearchParams>,
) -> Json<StructuredSearchResponse> {
    let q = params.q.unwrap_or_default();
    Json(engine.search_structured(&q).await)
}

async fn artist(
    State(engine): State<Arc<MusicEngine>>,
    Query(params): Query<ArtistParams>,
) -> Json<ArtistProfileResponse> {
    let name = params.name.unwrap_or_default();
    Json(
        engine
            .artist_profile(&name, params.channel_id.as_deref())
            .await,
    )
}

async fn album(
    State(engine): State<Arc<MusicEngine>>,
    Query(params): Query<AlbumParams>,
) -> Json<AlbumDetailResponse> {
    let title = params.title.unwrap_or_default();
    let artist = params.artist.unwrap_or_default();
    Json(
        engine
            .album_detail(&title, &artist, params.collection_id.as_deref())
            .await,
    )
}

async fn playlist(
    State(engine): State<Arc<MusicEngine>>,
    Query(params): Query<PlaylistParams>,
) -> Json<PlaylistDetailResponse> {
    let id = params.id.unwrap_or_default();
    let title = params.title.unwrap_or_default();
    let curator = params.curator.unwrap_or_default();
    Json(engine.playlist_detail(&id, &title, &curator).await)
}

async fn radio(
    State(engine): State<Arc<MusicEngine>>,
    Query(params): Query<RadioParams>,
) -> Json<RadioResponse> {
    let seed = params.seed.unwrap_or_default();
    let mood = params.mood.unwrap_or_else(|| "hits".to_string());
    let tracks = engine.radio(&seed, &mood).await;

    Json(RadioResponse {
        engine: "a7-rust-axum/1.3".to_string(),
        mood,
        seed,
        tracks,
    })
}

async fn cover(
    State(engine): State<Arc<MusicEngine>>,
    Query(params): Query<CoverParams>,
) -> Json<CoverResolution> {
    let video_id = params.video_id.unwrap_or_default();
    let title = params.title.unwrap_or_default();
    let artist = params.artist.unwrap_or_default();
    Json(engine.resolve_cover(&video_id, &title, &artist).await)
}

async fn palette(Query(params): Query<PaletteParams>) -> Json<AtmosphericPalette> {
    let id = params.id.unwrap_or_else(|| "a7music".to_string());
    let category = params.category.unwrap_or_else(|| "search".to_string());
    Json(derive_palette(&id, &category))
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let engine = Arc::new(MusicEngine::new());

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let app = Router::new()
        .route("/api/music/health", get(health))
        .route("/api/music/home", get(home))
        .route("/api/music/search", get(search))
        .route("/api/music/search/structured", get(search_structured))
        .route("/api/music/artist", get(artist))
        .route("/api/music/album", get(album))
        .route("/api/music/playlist", get(playlist))
        .route("/api/music/radio", get(radio))
        .route("/api/music/cover", get(cover))
        .route("/api/music/palette", get(palette))
        .layer(CompressionLayer::new())
        .layer(cors)
        .with_state(engine);

    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8080);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));

    tracing::info!("A7 Music Rust Engine listening on http://{addr}");

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind TCP listener");
    axum::serve(listener, app).await.expect("server error");
}
