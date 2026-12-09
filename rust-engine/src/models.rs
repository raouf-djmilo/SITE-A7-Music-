use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub video_id: String,
    pub title: String,
    pub artist: String,
    pub channel_id: Option<String>,
    pub album: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_kind: Option<String>,
    pub release_year: Option<String>,
    pub thumbnail: String,
    pub duration_sec: u32,
    pub duration_label: String,
    pub category: String,
    pub bpm: Option<u16>,
    pub is_official: bool,
    pub artwork_source: Option<String>,
    pub is_square_art: Option<bool>,
    pub source_kind: Option<String>,
    pub track_number: Option<u32>,
    pub explicit: Option<bool>,
    pub channel_verified: Option<bool>,
    pub channel_kind: Option<String>,
    pub palette: AtmosphericPalette,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverResolution {
    pub video_id: String,
    pub artwork_url: String,
    pub artwork_source: String,
    pub source_kind: String,
    pub is_square_art: bool,
    pub album: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_kind: Option<String>,
    pub cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtmosphericPalette {
    pub primary: String,
    pub secondary: String,
    pub glow: String,
    pub accent: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistResult {
    pub id: String,
    pub name: String,
    pub channel_id: Option<String>,
    pub channel_name: Option<String>,
    pub channel_handle: Option<String>,
    pub itunes_artist_id: Option<String>,
    pub avatar: String,
    pub verified: bool,
    pub channel_kind: String,
    pub verification_tier: Option<String>,
    pub is_studio_or_label: Option<bool>,
    pub channel_type_label: Option<String>,
    pub genre: String,
    pub subtitle: String,
    pub subscriber_label: Option<String>,
    pub bio: Option<String>,
    pub score: f32,
    pub palette: AtmosphericPalette,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumResult {
    pub id: String,
    pub collection_id: Option<String>,
    pub title: String,
    pub artist: String,
    pub cover: String,
    pub year: String,
    pub release_date: Option<String>,
    pub kind: Option<String>,
    pub collection_type: Option<String>,
    pub genre: String,
    pub track_count: u32,
    pub is_official: bool,
    pub explicit: Option<bool>,
    pub copyright: Option<String>,
    pub editorial_note: Option<String>,
    pub palette: AtmosphericPalette,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistResult {
    pub id: String,
    pub title: String,
    pub curator: String,
    pub cover: String,
    pub track_count: u32,
    pub query: String,
    pub palette: AtmosphericPalette,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopResultItem {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub image: String,
    pub verified: bool,
    pub verification_tier: Option<String>,
    pub channel_type_label: Option<String>,
    pub is_square_art: bool,
    pub artist: Option<ArtistResult>,
    pub album: Option<AlbumResult>,
    pub track: Option<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSuggestEntity {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub image: String,
    pub artist: String,
    pub album: Option<String>,
    pub explicit: Option<bool>,
    pub collection_id: Option<String>,
    pub track: Option<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSuggestResponse {
    pub engine: String,
    pub query: String,
    pub cached: bool,
    pub latency_ms: u64,
    pub queries: Vec<String>,
    pub items: Vec<SearchSuggestEntity>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StructuredSearchResponse {
    pub engine: String,
    pub query: String,
    pub cached: bool,
    pub latency_ms: u64,
    pub top_result: Option<TopResultItem>,
    #[serde(default)]
    pub top_results: Vec<TopResultItem>,
    pub artists: Vec<ArtistResult>,
    pub albums: Vec<AlbumResult>,
    pub playlists: Vec<PlaylistResult>,
    pub songs: Vec<Track>,
    pub videos: Vec<Track>,
    #[serde(default)]
    pub shorts: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistProfileResponse {
    pub engine: String,
    pub artist: ArtistResult,
    pub banner_cover: String,
    pub latest_release: Option<AlbumResult>,
    pub top_songs: Vec<Track>,
    pub essential_albums: Vec<AlbumResult>,
    pub albums: Vec<AlbumResult>,
    pub singles: Vec<AlbumResult>,
    #[serde(default)]
    pub live_albums: Vec<AlbumResult>,
    pub appears_on: Vec<AlbumResult>,
    pub music_videos: Vec<Track>,
    pub playlists: Vec<PlaylistResult>,
    pub cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumDetailResponse {
    pub engine: String,
    pub album: AlbumResult,
    pub total_duration_label: String,
    pub tracks: Vec<Track>,
    pub music_videos: Vec<Track>,
    pub more_by_artist: Vec<AlbumResult>,
    pub cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistDetailResponse {
    pub engine: String,
    pub playlist: PlaylistResult,
    pub description: Option<String>,
    pub total_duration_label: String,
    pub tracks: Vec<Track>,
    pub music_videos: Vec<Track>,
    pub cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorialSpotlight {
    pub id: String,
    pub kicker: String,
    pub title: String,
    pub subtitle: String,
    pub cover: String,
    pub accent: String,
    pub seed_track_id: String,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioStation {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub mood: String,
    pub query: String,
    pub gradient: String,
    pub seed_video_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shelf {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeFeedResponse {
    pub engine: String,
    pub spotlights: Vec<EditorialSpotlight>,
    pub quick_picks: Vec<Track>,
    pub shelves: Vec<Shelf>,
    pub stations: Vec<RadioStation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub engine: String,
    pub query: String,
    pub cached: bool,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioResponse {
    pub engine: String,
    pub mood: String,
    pub seed: String,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamResolution {
    pub schema_version: String,
    pub video_id: String,
    pub engine: String,
    pub mode: String, // "direct_audio" | "hls_audio" | "youtube_fallback"
    pub source: String,
    pub stream_url: Option<String>,
    pub mime_type: Option<String>,
    pub quality_label: Option<String>,
    pub duration_sec: Option<u32>,
    pub background_capable: bool,
    pub expires_at_ms: u64,
    pub cached: bool,
    pub latency_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: String,
    pub schema_version: String,
    pub engine: String,
    pub version: String,
    pub uptime_sec: u64,
    pub active_requests: usize,
    pub total_requests: u64,
    pub cache_entries: usize,
    pub stream_cache_entries: usize,
    pub img_cache_bytes: usize,
    pub circuit_open: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFormatOption {
    pub id: String,
    pub format: String, // "m4a" | "opus"
    pub label: String,
    pub codec: String,
    pub bitrate_kbps: u32,
    pub estimated_bytes: u64,
    pub recommended: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoFormatOption {
    pub id: String,
    pub itag: u32,
    pub quality_label: String, // e.g. "2160p", "1440p", "1080p", "720p", "480p", "360p"
    pub display_label: String, // e.g. "1080p Full HD", "2160p 4K", "720p HD"
    pub height: u32,
    pub width: u32,
    pub fps: u32,
    pub codec: String,         // e.g. "H.264", "AV1", "VP9"
    pub container: String,     // "mp4" | "webm"
    pub bitrate_kbps: u32,
    pub estimated_bytes: u64,
    pub has_audio: bool,
    pub requires_mux: bool,
    pub verified_full_file: bool,
    pub delivery_method: String, // "direct-mp4" | "rust-fmp4-mux" | "ytdlp-mux" | "adaptive-limited"
    pub recommended: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoFormatsResponse {
    pub engine: String,
    pub video_id: String,
    pub resolved_video_id: String,
    pub title: String,
    pub artist: String,
    pub duration_sec: u32,
    pub thumbnail: String,
    pub recommended_quality: String,
    pub max_verified_height: u32,
    pub ytdlp_available: bool,
    pub audio_options: Vec<AudioFormatOption>,
    pub video_options: Vec<VideoFormatOption>,
    pub cached: bool,
    pub latency_ms: u64,
}
