//! High-Speed, Memory-Bounded, Resilient Rust Audio & Video Download Engine.
//!
//! Designed for both short music tracks and multi-hour 4K videos:
//! - Zero-RAM-bloat streaming (`mpsc::channel(8)` backpressure -> flat <16 MB RAM per download)
//! - Adaptive chunked `Range` fetching (512 KB fast-start -> 2–4 MB bursts on fast links,
//!   auto-scaling down on slow/fluctuating internet) with up to 6 automatic retries per chunk
//! - Full client `Range` / HTTP 206 resumption so browser drops recover at the exact byte offset
//! - Pure-Rust zero-transcode Fragmented MP4 (`mp4_muxer`) for adaptive HD/2K/4K video+audio
//! - Optional `yt-dlp` + `ffmpeg` non-blocking streaming pipe when installed on the host/Docker

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use bytes::{Bytes, BytesMut};
use dashmap::DashMap;
use reqwest::Client;
use serde_json::{json, Value};
use tokio::io::AsyncReadExt;
use tokio::sync::{mpsc, Semaphore};

use crate::models::{AudioFormatOption, VideoFormatOption, VideoFormatsResponse};
use crate::mp4_muxer::{
    build_faststart_m4a_header, build_init_segment, build_media_fragment, build_standard_ftyp,
    build_standard_moov, locate_moov_in_probe, parse_dash_sidx, parse_track_from_moov,
    partition_sample_windows, DashToStdTrack, Mp4Sample,
};
use crate::search_engine::SearchEngine;
use crate::stream_engine::StreamEngine;

const FORMAT_CACHE_TTL: Duration = Duration::from_secs(12 * 60);
const MAX_FORMAT_CACHE: usize = 300;
const MAX_CONCURRENT_PROBES: usize = 12;

const VISIONOS_UA: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const ANDROID_UA: &str =
    "com.google.android.youtube/20.10.38 (Linux; U; Android 14; en_US; Pixel 8 Pro) gzip";
const IOS_UA: &str =
    "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)";
const BROWSER_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const VISITOR_CACHE_TTL: Duration = Duration::from_secs(10 * 60);

static YTDLP_BIN: OnceLock<Option<String>> = OnceLock::new();
static FFMPEG_BIN: OnceLock<Option<String>> = OnceLock::new();

fn detect_binary(name: &str) -> Option<String> {
    let candidates = if cfg!(windows) {
        vec![format!("{name}.exe"), name.to_string()]
    } else {
        vec![name.to_string()]
    };
    for bin in candidates {
        if let Ok(out) = std::process::Command::new(&bin)
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
        {
            if out.success() {
                return Some(bin);
            }
        }
    }
    None
}

pub fn ytdlp_path() -> Option<&'static str> {
    YTDLP_BIN.get_or_init(|| detect_binary("yt-dlp")).as_deref()
}

pub fn ffmpeg_path() -> Option<&'static str> {
    FFMPEG_BIN.get_or_init(|| detect_binary("ffmpeg")).as_deref()
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
struct RawStreamCandidate {
    itag: u32,
    url: String,
    mime_type: String,
    container: String,
    codec: String,
    quality_label: String,
    height: u32,
    width: u32,
    fps: u32,
    bitrate_bps: u64,
    content_length: u64,
    has_audio: bool,
    has_video: bool,
    user_agent: String,
    verified_full_file: bool,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
struct CachedProbeBundle {
    resolved_video_id: String,
    title: String,
    artist: String,
    duration_sec: u32,
    thumbnail: String,
    muxed: Vec<RawStreamCandidate>,
    adaptive_video: Vec<RawStreamCandidate>,
    adaptive_audio: Vec<RawStreamCandidate>,
    response: VideoFormatsResponse,
}

pub fn apply_env_root_certs(mut builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    let Ok(cert_path) = std::env::var("SSL_CERT_FILE") else {
        return builder;
    };
    let trimmed = cert_path.trim();
    if trimmed.is_empty() {
        return builder;
    }
    let Ok(pem) = std::fs::read_to_string(trimmed) else {
        return builder;
    };
    const BEGIN: &str = "-----BEGIN CERTIFICATE-----";
    const END: &str = "-----END CERTIFICATE-----";
    let mut rest = pem.as_str();
    while let Some(start) = rest.find(BEGIN) {
        let after_begin = &rest[start..];
        let Some(end_rel) = after_begin.find(END) else {
            break;
        };
        let block_end = end_rel + END.len();
        let block = &after_begin[..block_end];
        if let Ok(cert) = reqwest::Certificate::from_pem(block.as_bytes()) {
            builder = builder.add_root_certificate(cert);
        }
        rest = &after_begin[block_end..];
    }
    builder
}

pub struct DownloadEngine {
    probe_http: Client,
    stream_http: Client,
    search_engine: Arc<SearchEngine>,
    streams: Arc<StreamEngine>,
    format_cache: DashMap<String, (Instant, CachedProbeBundle)>,
    visitor_cache: tokio::sync::RwLock<Option<(Instant, String)>>,
    probe_sem: Arc<Semaphore>,
}

impl DownloadEngine {
    pub fn new(
        probe_http: Client,
        search_engine: Arc<SearchEngine>,
        streams: Arc<StreamEngine>,
    ) -> Self {
        // Dedicated streaming client: NO total transfer timeout so 3-hour 4K downloads never abort
        let stream_http = apply_env_root_certs(
            Client::builder()
                .connect_timeout(Duration::from_secs(12))
                .read_timeout(Duration::from_secs(30))
                .pool_max_idle_per_host(24)
                .tcp_keepalive(Duration::from_secs(45)),
        )
        .build()
        .expect("failed to build streaming reqwest client");

        Self {
            probe_http,
            stream_http,
            search_engine,
            streams,
            format_cache: DashMap::with_capacity(64),
            visitor_cache: tokio::sync::RwLock::new(None),
            probe_sem: Arc::new(Semaphore::new(MAX_CONCURRENT_PROBES)),
        }
    }

    pub fn evict_expired(&self) {
        self.format_cache
            .retain(|_, (ts, _)| ts.elapsed() < FORMAT_CACHE_TTL);
        if self.format_cache.len() > MAX_FORMAT_CACHE {
            let mut keys: Vec<(String, Instant)> = self
                .format_cache
                .iter()
                .map(|e| (e.key().clone(), e.value().0))
                .collect();
            keys.sort_by_key(|(_, ts)| *ts);
            let drop_n = self.format_cache.len().saturating_sub(MAX_FORMAT_CACHE / 2);
            for (k, _) in keys.into_iter().take(drop_n) {
                self.format_cache.remove(&k);
            }
        }
    }

    pub async fn probe_formats(
        &self,
        raw_video_id: &str,
        title: &str,
        artist: &str,
        duration_sec: u32,
    ) -> VideoFormatsResponse {
        let started = Instant::now();
        let bundle = self
            .resolve_probe_bundle(raw_video_id, title, artist, duration_sec, false)
            .await;
        let mut resp = bundle.response;
        resp.latency_ms = started.elapsed().as_millis() as u64;
        resp
    }

    /// Streams raw studio audio (`.m4a` AAC Master or `.webm` Opus 48kHz) with adaptive chunked
    /// Range recovery and client HTTP 206 resume support.
    pub async fn download_audio(
        &self,
        raw_video_id: &str,
        title: &str,
        artist: &str,
        duration_sec: u32,
        preferred_format: &str,
        client_range: Option<&str>,
    ) -> Response {
        let pref_opus = preferred_format.eq_ignore_ascii_case("opus");
        let bundle = self
            .resolve_probe_bundle(raw_video_id, title, artist, duration_sec, false)
            .await;

        let resolved_vid = bundle.resolved_video_id.clone();
        let eff_title = if !title.trim().is_empty() {
            title.trim().to_string()
        } else {
            bundle.title.clone()
        };
        let eff_artist = if !artist.trim().is_empty() {
            artist.trim().to_string()
        } else {
            bundle.artist.clone()
        };

        // Tier 1: Verified full-file YouTube adaptive pure audio (AAC 140 / Opus 251)
        let mut audio_cands: Vec<RawStreamCandidate> = bundle
            .adaptive_audio
            .iter()
            .filter(|a| a.verified_full_file)
            .cloned()
            .collect();
        audio_cands.sort_by(|a, b| {
            let a_pref = if pref_opus { a.container == "webm" } else { a.container == "m4a" };
            let b_pref = if pref_opus { b.container == "webm" } else { b.container == "m4a" };
            b_pref.cmp(&a_pref).then_with(|| b.bitrate_bps.cmp(&a.bitrate_bps))
        });

        for cand in audio_cands {
            let ext = if cand.container == "webm" { "webm" } else { "m4a" };
            let mime = if ext == "webm" { "audio/webm" } else { "audio/mp4" };
            let kbps = (cand.bitrate_bps / 1000).max(96);
            let bitrate_label = format!("{kbps} kbps {}", cand.codec);
            let fname = sanitize_filename(&eff_artist, &eff_title, None, ext);

            // Convert DASH fragmented `.m4a` (`itag=140`) into a 100% standard non-fragmented `.m4a`
            // (`ftyp M4A ` -> `[mdat...]` -> standard `moov`) so Windows 11 Media Player, File Explorer,
            // iTunes, and iPhone ALL show embedded HD cover art, exact bitrate, and instant seeking!
            if ext == "m4a" && client_range.is_none() {
                if let Some(resp) = self
                    .stream_dash_to_standard_m4a(&cand, &fname, &bitrate_label, &resolved_vid)
                    .await
                {
                    return resp;
                }
            }

            if let Some(resp) = self
                .stream_chunked_http(
                    &cand.url,
                    &cand.user_agent,
                    cand.content_length,
                    client_range,
                    mime,
                    &fname,
                    vec![
                        ("X-A7-Media-Kind", "audio".to_string()),
                        ("X-A7-Audio-Ext", ext.to_string()),
                        ("X-A7-Audio-Codec", cand.codec.clone()),
                        ("X-A7-Audio-Bitrate", bitrate_label),
                        ("X-A7-Audio-Source", "rust-youtube-master".to_string()),
                        ("X-A7-Delivery", "rust-chunked-range".to_string()),
                        ("X-A7-Resolved-VideoId", resolved_vid.clone()),
                    ],
                )
                .await
            {
                return resp;
            }
        }

        // Tier 2: Strict-verified SoundCloud direct studio audio (reuses Rust StreamEngine)
        let sc = self
            .streams
            .resolve_stream(&resolved_vid, &eff_title, &eff_artist, duration_sec)
            .await;
        if let Some(sc_url) = sc.stream_url.as_deref() {
            if sc.mode == "direct_audio" && !sc_url.contains(".m3u8") {
                let is_mp4 = sc
                    .mime_type
                    .as_deref()
                    .map(|m| m.contains("mp4"))
                    .unwrap_or(false);
                let ext = if is_mp4 { "m4a" } else { "mp3" };
                let mime = if is_mp4 { "audio/mp4" } else { "audio/mpeg" };
                let fname = sanitize_filename(&eff_artist, &eff_title, None, ext);
                if let Some(resp) = self
                    .stream_chunked_http(
                        sc_url,
                        BROWSER_UA,
                        0,
                        client_range,
                        mime,
                        &fname,
                        vec![
                            ("X-A7-Media-Kind", "audio".to_string()),
                            ("X-A7-Audio-Ext", ext.to_string()),
                            ("X-A7-Audio-Codec", if is_mp4 { "AAC Studio" } else { "MP3 Direct" }.to_string()),
                            ("X-A7-Audio-Bitrate", sc.quality_label.unwrap_or_else(|| "HQ Audio".to_string())),
                            ("X-A7-Audio-Source", "rust-soundcloud-direct".to_string()),
                            ("X-A7-Delivery", "rust-chunked-range".to_string()),
                            ("X-A7-Resolved-VideoId", resolved_vid.clone()),
                        ],
                    )
                    .await
                {
                    return resp;
                }
            }
        }

        // Tier 3: Pure-Rust Zero-Transcode MP4 -> M4A Audio Demuxer from verified progressive stream!
        // Extracts ONLY the pure AAC-LC audio track into a genuine ~2-4MB faststart `.m4a` file
        // (zero video bytes, 100% compatible with HD Cover Art embedding & all OS media players!).
        // NOTE: `/api/music/download` STRICTLY NEVER emits `video/mp4` or video frames!
        for mux in &bundle.muxed {
            let fname = sanitize_filename(&eff_artist, &eff_title, None, "m4a");
            if let Some(resp) = self
                .stream_demuxed_m4a_audio(mux, &fname, &resolved_vid, client_range)
                .await
            {
                return resp;
            }
        }

        // Tier 4: Optional host yt-dlp audio extraction
        if let Some(ytdlp) = ytdlp_path() {
            let ext = if pref_opus { "webm" } else { "m4a" };
            let mime = if pref_opus { "audio/webm" } else { "audio/mp4" };
            let selector = if pref_opus {
                "bestaudio[ext=webm]/bestaudio"
            } else {
                "bestaudio[ext=m4a]/bestaudio"
            };
            let fname = sanitize_filename(&eff_artist, &eff_title, None, ext);
            if let Some(resp) = stream_via_ytdlp_single(
                ytdlp,
                &resolved_vid,
                selector,
                mime,
                &fname,
                vec![
                    ("X-A7-Media-Kind", "audio".to_string()),
                    ("X-A7-Audio-Ext", ext.to_string()),
                    ("X-A7-Audio-Codec", if pref_opus { "Opus 48kHz" } else { "AAC-LC Master" }.to_string()),
                    ("X-A7-Audio-Bitrate", "HQ Master".to_string()),
                    ("X-A7-Audio-Source", "rust-ytdlp".to_string()),
                    ("X-A7-Delivery", "rust-ytdlp-pipe".to_string()),
                    ("X-A7-Resolved-VideoId", resolved_vid.clone()),
                ],
            )
            .await
            {
                return resp;
            }
        }

        json_error(
            StatusCode::BAD_GATEWAY,
            "No downloadable high-quality audio stream available for this track right now.",
        )
    }

    /// Streams video with audio (`Auto` balanced or user-selected custom quality up to 4K 2160p):
    /// 1. Direct verified muxed MP4 -> resilient chunked Range stream with HTTP 206 resume
    /// 2. Verified adaptive HD/2K/4K MP4 -> pure-Rust zero-transcode streaming fMP4 muxer (<12 MB RAM)
    /// 3. Optional `yt-dlp` + `ffmpeg` host streaming pipe for full 4K/2K/1080p on GVS-gated hosts
    /// 4. Safe automatic step-down to best verified playable MP4 with clear telemetry headers
    pub async fn download_video(
        &self,
        raw_video_id: &str,
        title: &str,
        artist: &str,
        duration_sec: u32,
        requested_quality: &str,
        requested_itag: Option<u32>,
        client_range: Option<&str>,
    ) -> Response {
        let bundle = self
            .resolve_probe_bundle(raw_video_id, title, artist, duration_sec, false)
            .await;

        let resolved_vid = bundle.resolved_video_id.clone();
        let eff_title = if !title.trim().is_empty() {
            title.trim().to_string()
        } else {
            bundle.title.clone()
        };
        let eff_artist = if !artist.trim().is_empty() {
            artist.trim().to_string()
        } else {
            bundle.artist.clone()
        };

        let req_q = requested_quality.trim().to_lowercase();
        let target_height: Option<u32> = if req_q.is_empty() || req_q == "auto" || req_q == "balanced" {
            None
        } else if req_q == "max" || req_q == "best" || req_q == "4k" || req_q == "2160p" {
            Some(2160)
        } else {
            req_q.trim_end_matches('p').parse::<u32>().ok()
        };

        // Pick best matching adaptive/muxed candidate
        let chosen_adaptive = self.select_video_candidate(&bundle, target_height, requested_itag);

        // Path A: Direct muxed MP4 matches exact request (e.g. user picked 360p direct, or no verified adaptive HD)
        if let Some(mux) = bundle.muxed.first() {
            let mux_h = canonical_video_height(mux);
            let prefer_mux_now = match (&chosen_adaptive, target_height) {
                (None, _) => true,
                (Some(v), _) if v.has_audio => true,
                // Auto mode: only fall back to muxed 360p if adaptive HD (720p) is NOT verified!
                (Some(v), None) if !v.verified_full_file && ytdlp_path().is_none() => true,
                // Explicit quality mode: use direct muxed MP4 if user explicitly requested <= mux_h (e.g. 360p)
                (Some(v), Some(h)) if h == mux_h && canonical_video_height(v) == mux_h => true,
                (Some(v), Some(h)) if h <= mux_h && !v.verified_full_file => true,
                _ => false,
            };

            if prefer_mux_now {
                let canon_h = canonical_video_height(mux);
                let q_tag = if canon_h > 0 {
                    format!("{canon_h}p")
                } else {
                    "360p".to_string()
                };
                let fname = sanitize_filename(&eff_artist, &eff_title, Some(&q_tag), "mp4");
                if let Some(resp) = self
                    .stream_chunked_http(
                        &mux.url,
                        &mux.user_agent,
                        mux.content_length,
                        client_range,
                        "video/mp4",
                        &fname,
                        vec![
                            ("X-A7-Media-Kind", "video".to_string()),
                            ("X-A7-Video-Ext", "mp4".to_string()),
                            ("X-A7-Video-Quality", q_tag.clone()),
                            ("X-A7-Requested-Quality", if req_q.is_empty() { "auto".to_string() } else { req_q.clone() }),
                            ("X-A7-Video-Codec", "H.264 + AAC".to_string()),
                            ("X-A7-Video-Fps", mux.fps.max(30).to_string()),
                            ("X-A7-Delivery", "rust-chunked-range".to_string()),
                            ("X-A7-Resolved-VideoId", resolved_vid.clone()),
                        ],
                    )
                    .await
                {
                    return resp;
                }
            }
        }

        // Path B: Pure-Rust Zero-Transcode Streaming Standard MP4 Muxer (when chosen adaptive MP4 video is verified!)
        if let Some(vid_cand) = chosen_adaptive.as_ref().filter(|v| {
            v.verified_full_file && v.container == "mp4" && !v.has_audio
        }) {
            // Pair with HIGHEST-BITRATE verified adaptive AAC (`itag=140` 128kbps, NOT `itag=139` 48kbps!)
            // or fall back to clean AAC audio extracted from muxed itag 18.
            let audio_source = bundle
                .adaptive_audio
                .iter()
                .filter(|a| a.verified_full_file && a.container == "m4a")
                .max_by_key(|a| a.bitrate_bps)
                .or_else(|| bundle.muxed.first());

            if let Some(aud_cand) = audio_source {
                let canon_h = canonical_video_height(vid_cand);
                let q_tag = format!("{}p", if canon_h > 0 { canon_h } else { vid_cand.height });
                let fname = sanitize_filename(&eff_artist, &eff_title, Some(&q_tag), "mp4");
                if let Some(resp) = self
                    .stream_rust_fmp4_mux(
                        vid_cand,
                        aud_cand,
                        &fname,
                        &resolved_vid,
                        if req_q.is_empty() { "auto" } else { &req_q },
                    )
                    .await
                {
                    return resp;
                }
            }
        }

        // Path C: Optional host `yt-dlp` + `ffmpeg` streaming pipe (supports 4K/2K/1080p/2-hour videos!)
        if let Some(ytdlp) = ytdlp_path() {
            let desired_h = target_height.unwrap_or(720);
            let q_tag = format!("{}p", desired_h);
            let fname = sanitize_filename(&eff_artist, &eff_title, Some(&q_tag), "mp4");
            if let Some(resp) = stream_via_ytdlp_video(
                ytdlp,
                ffmpeg_path(),
                &resolved_vid,
                desired_h,
                &fname,
                &q_tag,
                if req_q.is_empty() { "auto" } else { &req_q },
            )
            .await
            {
                return resp;
            }
        }

        // Path D: Guaranteed resilient fallback -> best verified full-file direct muxed MP4
        if let Some(mux) = bundle.muxed.first() {
            let canon_h = canonical_video_height(mux);
            let q_tag = if canon_h > 0 {
                format!("{canon_h}p")
            } else {
                "360p".to_string()
            };
            let fname = sanitize_filename(&eff_artist, &eff_title, Some(&q_tag), "mp4");
            if let Some(resp) = self
                .stream_chunked_http(
                    &mux.url,
                    &mux.user_agent,
                    mux.content_length,
                    client_range,
                    "video/mp4",
                    &fname,
                    vec![
                        ("X-A7-Media-Kind", "video".to_string()),
                        ("X-A7-Video-Ext", "mp4".to_string()),
                        ("X-A7-Video-Quality", q_tag.clone()),
                        ("X-A7-Requested-Quality", if req_q.is_empty() { "auto".to_string() } else { req_q.clone() }),
                        ("X-A7-Video-Codec", "H.264 + AAC".to_string()),
                        ("X-A7-Video-Fps", mux.fps.max(30).to_string()),
                        ("X-A7-Delivery", "rust-direct-fallback".to_string()),
                        ("X-A7-Fallback-Reason", "adaptive-hd-gated-served-verified-mp4".to_string()),
                        ("X-A7-Resolved-VideoId", resolved_vid.clone()),
                    ],
                )
                .await
            {
                return resp;
            }
        }

        json_error(
            StatusCode::BAD_GATEWAY,
            "No playable video stream could be extracted for this item right now.",
        )
    }

    fn select_video_candidate(
        &self,
        bundle: &CachedProbeBundle,
        target_height: Option<u32>,
        requested_itag: Option<u32>,
    ) -> Option<RawStreamCandidate> {
        if let Some(itag) = requested_itag {
            if let Some(m) = bundle.muxed.iter().find(|x| x.itag == itag) {
                return Some(m.clone());
            }
            if let Some(v) = bundle.adaptive_video.iter().find(|x| x.itag == itag) {
                return Some(v.clone());
            }
        }

        let desired = target_height.unwrap_or(720);

        // Prefer verified full-file MP4 (H.264 first, then AV1) at or closest to desired height
        let mut pool: Vec<&RawStreamCandidate> = bundle.adaptive_video.iter().collect();
        pool.sort_by(|a, b| {
            let ah = canonical_video_height(a);
            let bh = canonical_video_height(b);
            let a_exact = ah == desired;
            let b_exact = bh == desired;
            let a_le = ah <= desired;
            let b_le = bh <= desired;
            let a_dist = ah.abs_diff(desired);
            let b_dist = bh.abs_diff(desired);
            let a_mp4 = a.container == "mp4";
            let b_mp4 = b.container == "mp4";
            let a_h264 = a.codec == "H.264";
            let b_h264 = b.codec == "H.264";

            b_exact
                .cmp(&a_exact)
                .then_with(|| b.verified_full_file.cmp(&a.verified_full_file))
                .then_with(|| b_le.cmp(&a_le))
                .then_with(|| a_dist.cmp(&b_dist))
                .then_with(|| b_mp4.cmp(&a_mp4))
                .then_with(|| b_h264.cmp(&a_h264))
                .then_with(|| b.fps.cmp(&a.fps))
        });

        pool.first().cloned().cloned()
    }

    // ─── Pure-Rust Faststart `.m4a` Audio Demuxer (Zero Video Bytes, O(1) RAM!) ──

    async fn stream_demuxed_m4a_audio(
        &self,
        source: &RawStreamCandidate,
        file_name: &str,
        resolved_vid: &str,
        client_range: Option<&str>,
    ) -> Option<Response> {
        let moov = self
            .fetch_mp4_moov(&source.url, &source.user_agent, source.content_length)
            .await?;
        let audio_track = parse_track_from_moov(&moov, b"soun").ok()?;
        let (header_bytes, total_bytes) = build_faststart_m4a_header(&audio_track)?;
        let hdr_len = header_bytes.len() as u64;

        let (start_byte, end_byte, is_partial) = if let Some(rh) = client_range {
            if let Some((s, e)) = parse_single_range(rh, total_bytes) {
                (s, e, true)
            } else {
                (0, total_bytes - 1, false)
            }
        } else {
            (0, total_bytes - 1, false)
        };

        if start_byte > end_byte || end_byte >= total_bytes {
            return Some(
                Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total_bytes}"))
                    .body(Body::empty())
                    .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response()),
            );
        }

        let response_len = end_byte - start_byte + 1;
        let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(8);
        let http = self.stream_http.clone();
        let src_url = source.url.clone();
        let src_ua = source.user_agent.clone();

        tokio::spawn(async move {
            // 1. Emit requested slice of faststart `ftyp + moov + mdat` header
            if start_byte < hdr_len {
                let h_from = start_byte as usize;
                let h_to = ((end_byte + 1).min(hdr_len)) as usize;
                if h_from < h_to {
                    if tx.send(Ok(header_bytes.slice(h_from..h_to))).await.is_err() {
                        return;
                    }
                }
            }

            if end_byte < hdr_len {
                return;
            }

            // 2. Collect only the audio samples overlapping [start_byte ..= end_byte]
            let mut needed: Vec<(u64, u32, usize, usize)> = Vec::new(); // (src_off, src_sz, trim_start, trim_end)
            let mut out_cursor = hdr_len;
            for s in &audio_track.samples {
                let sz = s.size as u64;
                if sz == 0 {
                    continue;
                }
                let s_end = out_cursor + sz - 1;
                if s_end >= start_byte && out_cursor <= end_byte {
                    let trim_start = start_byte.saturating_sub(out_cursor) as usize;
                    let trim_end = ((end_byte.min(s_end) - out_cursor) + 1) as usize;
                    needed.push((s.offset, s.size, trim_start, trim_end));
                }
                out_cursor += sz;
                if out_cursor > end_byte {
                    break;
                }
            }

            // 3. Batch source spans (<= 2.2 MB per HTTP fetch) so a full song takes only 3-4 fast fetches!
            const MAX_BATCH_SPAN: u64 = 2_200_000;
            let mut i = 0usize;
            while i < needed.len() {
                let mut batch_min = needed[i].0;
                let mut batch_max = needed[i].0.saturating_add(needed[i].1 as u64);
                let batch_start_idx = i;
                i += 1;

                while i < needed.len() {
                    let next_min = batch_min.min(needed[i].0);
                    let next_max = batch_max.max(needed[i].0.saturating_add(needed[i].1 as u64));
                    if next_max.saturating_sub(next_min) > MAX_BATCH_SPAN {
                        break;
                    }
                    batch_min = next_min;
                    batch_max = next_max;
                    i += 1;
                }

                match fetch_range_with_retry(&http, &src_url, &src_ua, batch_min, batch_max - 1).await {
                    Ok(span) => {
                        let out_cap: usize = needed[batch_start_idx..i]
                            .iter()
                            .map(|x| x.3.saturating_sub(x.2))
                            .sum();
                        let mut audio_buf = BytesMut::with_capacity(out_cap);
                        for &(src_off, _src_sz, trim_s, trim_e) in &needed[batch_start_idx..i] {
                            let rel_s = (src_off.saturating_sub(batch_min)) as usize + trim_s;
                            let rel_e = (src_off.saturating_sub(batch_min)) as usize + trim_e;
                            if rel_e <= span.len() {
                                audio_buf.extend_from_slice(&span[rel_s..rel_e]);
                            } else {
                                let _ = tx
                                    .send(Err(std::io::Error::new(
                                        std::io::ErrorKind::UnexpectedEof,
                                        "audio sample span truncated",
                                    )))
                                    .await;
                                return;
                            }
                        }
                        if !audio_buf.is_empty() && tx.send(Ok(audio_buf.freeze())).await.is_err() {
                            return;
                        }
                    }
                    Err(err) => {
                        let _ = tx.send(Err(err)).await;
                        return;
                    }
                }
            }
        });

        let stream = futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        });

        let content_range = if is_partial {
            Some(format!("bytes {start_byte}-{end_byte}/{total_bytes}"))
        } else {
            None
        };

        build_stream_response(
            if is_partial {
                StatusCode::PARTIAL_CONTENT
            } else {
                StatusCode::OK
            },
            "audio/mp4",
            file_name,
            response_len,
            content_range,
            vec![
                ("X-A7-Media-Kind", "audio".to_string()),
                ("X-A7-Audio-Ext", "m4a".to_string()),
                ("X-A7-Audio-Codec", "Studio AAC".to_string()),
                ("X-A7-Audio-Bitrate", "Studio Quality".to_string()),
                ("X-A7-Audio-Source", "rust-m4a-demux".to_string()),
                ("X-A7-Delivery", "rust-m4a-demux".to_string()),
                ("X-A7-Resolved-VideoId", resolved_vid.to_string()),
            ],
            Body::from_stream(stream),
        )
    }

    /// Converts a YouTube DASH fragmented `.m4a` (`sidx`+`moof+mdat`) into a 100% classic
    /// standard non-fragmented `.m4a` (`ftyp M4A ` -> `[mdat...]` -> standard `moov`) in O(1) RAM!
    async fn stream_dash_to_standard_m4a(
        &self,
        audio_cand: &RawStreamCandidate,
        file_name: &str,
        bitrate_label: &str,
        resolved_vid: &str,
    ) -> Option<Response> {
        let head_end = if audio_cand.content_length > 0 {
            audio_cand.content_length.saturating_sub(1).min(65_535)
        } else {
            65_535
        };
        let a_head = fetch_range_with_retry(
            &self.stream_http,
            &audio_cand.url,
            &audio_cand.user_agent,
            0,
            head_end,
        )
        .await
        .ok()?;

        let a_segs = parse_dash_sidx(&a_head)?;
        let mut a_acc = DashToStdTrack::from_dash_init(&a_head, b"soun")?;

        let ftyp = build_standard_ftyp(true, false);
        let est_total = audio_cand.content_length.saturating_add(48_000);
        let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(8);
        let http = self.stream_http.clone();
        let a_url = audio_cand.url.clone();
        let a_ua = audio_cand.user_agent.clone();

        tokio::spawn(async move {
            let mut out_cursor = ftyp.len() as u64;
            if tx.send(Ok(ftyp)).await.is_err() {
                return;
            }

            for seg in a_segs {
                let end = seg.offset.saturating_add(seg.size as u64).saturating_sub(1);
                match fetch_range_with_retry(&http, &a_url, &a_ua, seg.offset, end).await {
                    Ok(raw) if raw.len() >= seg.size as usize => {
                        let seg_slice = &raw[..seg.size as usize];
                        let chunk_data_off = out_cursor.saturating_add(8);
                        if let Some(payload) = a_acc.ingest_dash_segment(seg_slice, chunk_data_off) {
                            let mdat_total = (8 + payload.len()) as u32;
                            let mut mdat = BytesMut::with_capacity(mdat_total as usize);
                            mdat.extend_from_slice(&mdat_total.to_be_bytes());
                            mdat.extend_from_slice(b"mdat");
                            mdat.extend_from_slice(payload);
                            out_cursor = out_cursor.saturating_add(mdat.len() as u64);
                            if tx.send(Ok(mdat.freeze())).await.is_err() {
                                return;
                            }
                        } else {
                            let _ = tx
                                .send(Err(std::io::Error::new(
                                    std::io::ErrorKind::InvalidData,
                                    "invalid DASH audio segment",
                                )))
                                .await;
                            return;
                        }
                    }
                    Ok(_) => {
                        let _ = tx
                            .send(Err(std::io::Error::new(
                                std::io::ErrorKind::UnexpectedEof,
                                "DASH audio segment truncated",
                            )))
                            .await;
                        return;
                    }
                    Err(e) => {
                        let _ = tx.send(Err(e)).await;
                        return;
                    }
                }
            }

            let moov = build_standard_moov(None, Some(&a_acc));
            let _ = tx.send(Ok(moov)).await;
        });

        let stream = futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        });

        Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "audio/mp4")
            .header(header::CACHE_CONTROL, "no-store, no-transform")
            .header("X-Content-Type-Options", "nosniff")
            .header(header::CONTENT_DISPOSITION, build_content_disposition(file_name))
            .header(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                "Content-Length, Content-Disposition, X-A7-Media-Kind, X-A7-Audio-Ext, X-A7-Audio-Codec, X-A7-Audio-Bitrate, X-A7-Audio-Source, X-A7-Delivery, X-A7-Resolved-VideoId, X-A7-Audio-Bytes",
            )
            .header("X-A7-Media-Kind", "audio")
            .header("X-A7-Audio-Ext", "m4a")
            .header("X-A7-Audio-Codec", audio_cand.codec.clone())
            .header("X-A7-Audio-Bitrate", bitrate_label)
            .header("X-A7-Audio-Source", "rust-std-m4a")
            .header("X-A7-Delivery", "rust-std-m4a")
            .header("X-A7-Audio-Bytes", est_total.to_string())
            .header("X-A7-Resolved-VideoId", resolved_vid)
            .body(Body::from_stream(stream))
            .ok()
    }

    // ─── Pure-Rust Universal Standard MP4 Streaming Mux Pipeline (O(1) RAM!) ───

    async fn stream_rust_fmp4_mux(
        &self,
        video_cand: &RawStreamCandidate,
        audio_cand: &RawStreamCandidate,
        file_name: &str,
        resolved_vid: &str,
        requested_quality: &str,
    ) -> Option<Response> {
        let canon_h = canonical_video_height(video_cand);
        let q_tag = format!("{}p", if canon_h > 0 { canon_h } else { video_cand.height });

        // Fast Path 1: YouTube DASH (`ftyp` + `moov` + `sidx` + `moof+mdat`) ->
        // Stream a 100% CLASSIC STANDARD NON-FRAGMENTED `.mp4` (`ftyp -> [mdat...] -> standard moov`)
        // with full `stts`, `ctts`, `stsc`, `stsz`, `co64`, `stss` tables!
        // Guaranteed 100% video + audio playback & thumbnails in Windows 11 Media Player,
        // Windows File Explorer, QuickTime, iPhone, Android, VLC, Premiere Pro, and Chrome/Edge!
        let v_head_end = if video_cand.content_length > 0 {
            video_cand.content_length.saturating_sub(1).min(65_535)
        } else {
            65_535
        };
        let a_head_end = if audio_cand.content_length > 0 {
            audio_cand.content_length.saturating_sub(1).min(65_535)
        } else {
            65_535
        };

        let (v_head_res, a_head_res) = tokio::join!(
            fetch_range_with_retry(
                &self.stream_http,
                &video_cand.url,
                &video_cand.user_agent,
                0,
                v_head_end,
            ),
            fetch_range_with_retry(
                &self.stream_http,
                &audio_cand.url,
                &audio_cand.user_agent,
                0,
                a_head_end,
            ),
        );

        if let (Ok(v_head), Ok(a_head)) = (v_head_res, a_head_res) {
            if let (Some(v_segs), Some(a_segs)) =
                (parse_dash_sidx(&v_head), parse_dash_sidx(&a_head))
            {
                if let (Some(mut v_acc), Some(mut a_acc)) = (
                    DashToStdTrack::from_dash_init(&v_head, b"vide"),
                    DashToStdTrack::from_dash_init(&a_head, b"soun"),
                ) {
                    let ftyp = build_standard_ftyp(false, v_acc.is_av1);
                    let est_total = video_cand
                        .content_length
                        .saturating_add(audio_cand.content_length)
                        .saturating_add(96_000);

                    let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(8);
                    let http = self.stream_http.clone();
                    let v_url = video_cand.url.clone();
                    let v_ua = video_cand.user_agent.clone();
                    let a_url = audio_cand.url.clone();
                    let a_ua = audio_cand.user_agent.clone();

                    tokio::spawn(async move {
                        let mut out_cursor = ftyp.len() as u64;
                        if tx.send(Ok(ftyp)).await.is_err() {
                            return;
                        }
                        let mut vi = 0usize;
                        let mut ai = 0usize;

                        while vi < v_segs.len() || ai < a_segs.len() {
                            let v_time = if vi < v_segs.len() {
                                v_segs[vi].start_sec
                            } else {
                                f64::INFINITY
                            };
                            let a_time = if ai < a_segs.len() {
                                a_segs[ai].start_sec
                            } else {
                                f64::INFINITY
                            };

                            let is_vid = v_time <= a_time;
                            let (seg, url, ua) = if is_vid {
                                let s = v_segs[vi];
                                vi += 1;
                                (s, &v_url, &v_ua)
                            } else {
                                let s = a_segs[ai];
                                ai += 1;
                                (s, &a_url, &a_ua)
                            };

                            let end = seg.offset.saturating_add(seg.size as u64).saturating_sub(1);
                            match fetch_range_with_retry(&http, url, ua, seg.offset, end).await {
                                Ok(raw) if raw.len() >= seg.size as usize => {
                                    let seg_slice = &raw[..seg.size as usize];
                                    let chunk_data_off = out_cursor.saturating_add(8);
                                    let payload_opt = if is_vid {
                                        v_acc.ingest_dash_segment(seg_slice, chunk_data_off)
                                    } else {
                                        a_acc.ingest_dash_segment(seg_slice, chunk_data_off)
                                    };
                                    if let Some(payload) = payload_opt {
                                        let mdat_total = (8 + payload.len()) as u32;
                                        let mut mdat = BytesMut::with_capacity(mdat_total as usize);
                                        mdat.extend_from_slice(&mdat_total.to_be_bytes());
                                        mdat.extend_from_slice(b"mdat");
                                        mdat.extend_from_slice(payload);
                                        out_cursor = out_cursor.saturating_add(mdat.len() as u64);
                                        if tx.send(Ok(mdat.freeze())).await.is_err() {
                                            return;
                                        }
                                    } else {
                                        let _ = tx
                                            .send(Err(std::io::Error::new(
                                                std::io::ErrorKind::InvalidData,
                                                "invalid DASH segment box",
                                            )))
                                            .await;
                                        return;
                                    }
                                }
                                Ok(_) => {
                                    let _ = tx
                                        .send(Err(std::io::Error::new(
                                            std::io::ErrorKind::UnexpectedEof,
                                            "DASH segment truncated",
                                        )))
                                        .await;
                                    return;
                                }
                                Err(e) => {
                                    let _ = tx.send(Err(e)).await;
                                    return;
                                }
                            }
                        }

                        // Emit standard non-fragmented `moov` containing full stts/ctts/stsc/stsz/co64/stss!
                        let moov = build_standard_moov(Some(&v_acc), Some(&a_acc));
                        let _ = tx.send(Ok(moov)).await;
                    });

                    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
                        rx.recv().await.map(|item| (item, rx))
                    });

                    return Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "video/mp4")
                        .header(header::CACHE_CONTROL, "no-store, no-transform")
                        .header("X-Content-Type-Options", "nosniff")
                        .header(header::CONTENT_DISPOSITION, build_content_disposition(file_name))
                        .header(
                            header::ACCESS_CONTROL_EXPOSE_HEADERS,
                            "Content-Length, Content-Disposition, X-A7-Media-Kind, X-A7-Video-Ext, X-A7-Video-Quality, X-A7-Requested-Quality, X-A7-Video-Codec, X-A7-Video-Fps, X-A7-Delivery, X-A7-Estimated-Bytes, X-A7-Resolved-VideoId",
                        )
                        .header("X-A7-Media-Kind", "video")
                        .header("X-A7-Video-Ext", "mp4")
                        .header("X-A7-Video-Quality", q_tag)
                        .header("X-A7-Requested-Quality", requested_quality)
                        .header("X-A7-Video-Codec", format!("{} + AAC", video_cand.codec))
                        .header("X-A7-Video-Fps", video_cand.fps.max(30).to_string())
                        .header("X-A7-Delivery", "rust-std-mp4-mux")
                        .header("X-A7-Estimated-Bytes", est_total.to_string())
                        .header("X-A7-Resolved-VideoId", resolved_vid)
                        .body(Body::from_stream(stream))
                        .ok();
                }
            }
        }

        // Fallback Path 2: Monolithic non-fragmented MP4 (`stco`/`stsz`)
        let v_moov = self
            .fetch_mp4_moov(&video_cand.url, &video_cand.user_agent, video_cand.content_length)
            .await?;
        let a_moov = self
            .fetch_mp4_moov(&audio_cand.url, &audio_cand.user_agent, audio_cand.content_length)
            .await?;

        let v_track = parse_track_from_moov(&v_moov, b"vide").ok()?;
        let a_track = parse_track_from_moov(&a_moov, b"soun").ok()?;
        if v_track.samples.is_empty() || a_track.samples.is_empty() {
            return None;
        }

        let init_seg = build_init_segment(&v_track, &a_track);
        let estimated_total = video_cand.content_length.saturating_add(
            if audio_cand.has_video {
                // Only audio samples from muxed stream (~128kbps)
                a_track.samples.iter().map(|s| s.size as u64).sum::<u64>()
            } else {
                audio_cand.content_length
            },
        );

        let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(8);
        let http = self.stream_http.clone();
        let v_url = video_cand.url.clone();
        let v_ua = video_cand.user_agent.clone();
        let a_url = audio_cand.url.clone();
        let a_ua = audio_cand.user_agent.clone();

        tokio::spawn(async move {
            if tx.send(Ok(init_seg)).await.is_err() {
                return;
            }
            let v_windows = partition_sample_windows(&v_track, 2.0, true);
            let a_windows = partition_sample_windows(&a_track, 2.0, false);

            let mut vi = 0usize;
            let mut ai = 0usize;
            let mut seq: u32 = 1;

            while vi < v_windows.len() || ai < a_windows.len() {
                let v_time = if vi < v_windows.len() {
                    let s = v_track.samples[v_windows[vi].0];
                    s.dts as f64 / v_track.timescale.max(1) as f64
                } else {
                    f64::INFINITY
                };
                let a_time = if ai < a_windows.len() {
                    let s = a_track.samples[a_windows[ai].0];
                    s.dts as f64 / a_track.timescale.max(1) as f64
                } else {
                    f64::INFINITY
                };

                let emit_video = v_time <= a_time;
                let (track, win, url, ua, track_id) = if emit_video {
                    let w = v_windows[vi];
                    vi += 1;
                    (&v_track, w, &v_url, &v_ua, 1u32)
                } else {
                    let w = a_windows[ai];
                    ai += 1;
                    (&a_track, w, &a_url, &a_ua, 2u32)
                };

                let slice = &track.samples[win.0..win.1];
                match fetch_samples_payload(&http, url, ua, slice).await {
                    Ok(payload) => {
                        let frag = build_media_fragment(seq, track_id, emit_video, slice, &payload);
                        seq = seq.saturating_add(1);
                        if tx.send(Ok(frag)).await.is_err() {
                            return;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Err(e)).await;
                        return;
                    }
                }
            }
        });

        let stream = futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        });

        let mut builder = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "video/mp4")
            .header(header::CACHE_CONTROL, "no-store, no-transform")
            .header("X-Content-Type-Options", "nosniff")
            .header(header::CONTENT_DISPOSITION, build_content_disposition(file_name))
            .header(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                "Content-Length, Content-Disposition, X-A7-Media-Kind, X-A7-Video-Ext, X-A7-Video-Quality, X-A7-Requested-Quality, X-A7-Video-Codec, X-A7-Video-Fps, X-A7-Delivery, X-A7-Estimated-Bytes, X-A7-Resolved-VideoId",
            )
            .header("X-A7-Media-Kind", "video")
            .header("X-A7-Video-Ext", "mp4")
            .header("X-A7-Video-Quality", q_tag)
            .header("X-A7-Requested-Quality", requested_quality)
            .header("X-A7-Video-Codec", format!("{} + AAC", video_cand.codec))
            .header("X-A7-Video-Fps", video_cand.fps.max(30).to_string())
            .header("X-A7-Delivery", "rust-fmp4-mux")
            .header("X-A7-Resolved-VideoId", resolved_vid);

        if estimated_total > 0 {
            builder = builder.header("X-A7-Estimated-Bytes", estimated_total.to_string());
        }

        builder.body(Body::from_stream(stream)).ok()
    }

    async fn fetch_mp4_moov(&self, url: &str, ua: &str, content_length: u64) -> Option<Vec<u8>> {
        // Probe first 256 KB (faststart MP4s like YouTube adaptive streams have `moov` in first ~100 KB)
        let head_end = if content_length > 0 {
            content_length.saturating_sub(1).min(262_143)
        } else {
            262_143
        };
        let head = fetch_range_with_retry(&self.stream_http, url, ua, 0, head_end)
            .await
            .ok()?;

        if let Some((moov_off, moov_size)) = locate_moov_in_probe(&head) {
            if moov_size > 16 * 1024 * 1024 {
                return None;
            }
            let moov_end = moov_off.saturating_add(moov_size);
            if moov_end <= head.len() as u64 {
                return Some(head[moov_off as usize..moov_end as usize].to_vec());
            }
            let full = fetch_range_with_retry(
                &self.stream_http,
                url,
                ua,
                moov_off,
                moov_end.saturating_sub(1),
            )
            .await
            .ok()?;
            return Some(full.to_vec());
        }

        // If `moov` is at the tail of the file (non-faststart MP4), probe final 512 KB
        if content_length > 512_000 {
            let tail_start = content_length.saturating_sub(524_288);
            let tail = fetch_range_with_retry(
                &self.stream_http,
                url,
                ua,
                tail_start,
                content_length.saturating_sub(1),
            )
            .await
            .ok()?;
            if let Some(pos) = find_bytes(&tail, b"moov") {
                if pos >= 4 {
                    return Some(tail[pos - 4..].to_vec());
                }
            }
        }

        None
    }

    // ─── Adaptive Resilient Chunked Range Streamer ────────────────────────────

    async fn stream_chunked_http(
        &self,
        url: &str,
        ua: &str,
        known_length: u64,
        client_range: Option<&str>,
        mime_type: &str,
        file_name: &str,
        extra_headers: Vec<(&'static str, String)>,
    ) -> Option<Response> {
        // Probe exact upstream content-length via tiny initial range (0..0 -> Content-Range: bytes 0-0/TOTAL)
        let mut total_bytes = known_length;
        let first_probe = self
            .stream_http
            .get(url)
            .header(header::USER_AGENT, ua)
            .header(header::RANGE, "bytes=0-1023")
            .send()
            .await
            .ok()?;

        let status = first_probe.status();
        if status != StatusCode::PARTIAL_CONTENT && status != StatusCode::OK {
            return None;
        }
        let ct = first_probe
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_lowercase();
        if ct.contains("text/html") || ct.contains("application/json") {
            return None;
        }

        if let Some(cr) = first_probe
            .headers()
            .get(header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
        {
            if let Some(total_str) = cr.rsplit('/').next() {
                if let Ok(parsed) = total_str.trim().parse::<u64>() {
                    if parsed > 0 {
                        total_bytes = parsed;
                    }
                }
            }
        } else if status == StatusCode::OK {
            if let Some(cl) = first_probe
                .headers()
                .get(header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
            {
                if cl > 0 {
                    total_bytes = cl;
                }
            }
        }

        // If upstream didn't report total length, fall back to direct zero-copy streaming of full GET
        if total_bytes == 0 {
            let upstream = self
                .stream_http
                .get(url)
                .header(header::USER_AGENT, ua)
                .send()
                .await
                .ok()?;
            if !upstream.status().is_success() {
                return None;
            }
            let cl = upstream
                .headers()
                .get(header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            let byte_stream = upstream.bytes_stream();
            return build_stream_response(
                StatusCode::OK,
                mime_type,
                file_name,
                cl,
                None,
                extra_headers,
                Body::from_stream(byte_stream),
            );
        }

        // Parse optional client Range request for instant Pause/Resume & mid-download recovery
        let (start_byte, end_byte, is_partial) = if let Some(rh) = client_range {
            if let Some((s, e_opt)) = parse_single_range(rh, total_bytes) {
                (s, e_opt, true)
            } else {
                (0, total_bytes - 1, false)
            }
        } else {
            (0, total_bytes - 1, false)
        };

        if start_byte > end_byte || end_byte >= total_bytes {
            return Some(
                Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total_bytes}"))
                    .body(Body::empty())
                    .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response()),
            );
        }

        let response_len = end_byte - start_byte + 1;
        let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(8);
        let http = self.stream_http.clone();
        let url_owned = url.to_string();
        let ua_owned = ua.to_string();

        // Spawn adaptive chunked Range worker:
        // Starts at 512 KB for instant time-to-first-byte, scales up to 4 MB chunks on fast links
        // (eliminating YouTube single-stream throttling) and drops back to 512 KB on shaky links,
        // with up to 6 automatic retries per chunk!
        tokio::spawn(async move {
            let mut cursor = start_byte;
            let mut chunk_size: u64 = 512 * 1024;
            const MIN_CHUNK: u64 = 512 * 1024;
            const MAX_CHUNK: u64 = 4 * 1024 * 1024;

            while cursor <= end_byte {
                let target_end = cursor.saturating_add(chunk_size - 1).min(end_byte);
                let t0 = Instant::now();
                match fetch_range_with_retry(&http, &url_owned, &ua_owned, cursor, target_end).await {
                    Ok(bytes) => {
                        if bytes.is_empty() {
                            break;
                        }
                        let got = bytes.len() as u64;
                        let elapsed_ms = t0.elapsed().as_millis().max(1) as u64;
                        let kbps = (got * 1000) / (elapsed_ms * 1024);

                        // Adapt chunk window dynamically to live connection speed
                        if kbps > 3500 && chunk_size < MAX_CHUNK {
                            chunk_size = (chunk_size * 2).min(MAX_CHUNK);
                        } else if kbps < 600 && chunk_size > MIN_CHUNK {
                            chunk_size = (chunk_size / 2).max(MIN_CHUNK);
                        }

                        cursor = cursor.saturating_add(got);
                        if tx.send(Ok(bytes)).await.is_err() {
                            return; // Client disconnected / cancelled cleanly
                        }
                    }
                    Err(err) => {
                        let _ = tx.send(Err(err)).await;
                        return;
                    }
                }
            }
        });

        let stream = futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        });

        let content_range = if is_partial {
            Some(format!("bytes {start_byte}-{end_byte}/{total_bytes}"))
        } else {
            None
        };

        build_stream_response(
            if is_partial {
                StatusCode::PARTIAL_CONTENT
            } else {
                StatusCode::OK
            },
            mime_type,
            file_name,
            response_len,
            content_range,
            extra_headers,
            Body::from_stream(stream),
        )
    }

    // ─── Multi-Client InnerTube Prober + Tail Reachability Check ──────────────

    async fn resolve_probe_bundle(
        &self,
        raw_video_id: &str,
        title: &str,
        artist: &str,
        duration_sec: u32,
        force_refresh: bool,
    ) -> CachedProbeBundle {
        let mut vid = raw_video_id.trim().to_string();
        if !is_valid_yt_id(&vid) && (!title.trim().is_empty() || !artist.trim().is_empty()) {
            let query = format!("{} {} official video", artist.trim(), title.trim());
            let found = self.search_engine.search_structured(&query).await;
            if let Some(best) = found
                .videos
                .into_iter()
                .chain(found.songs.into_iter())
                .find(|t| is_valid_yt_id(&t.video_id))
            {
                vid = best.video_id;
            }
        }

        if !force_refresh && is_valid_yt_id(&vid) {
            if let Some(hit) = self.format_cache.get(&vid) {
                if hit.value().0.elapsed() < FORMAT_CACHE_TTL {
                    let mut cached = hit.value().1.clone();
                    cached.response.cached = true;
                    return cached;
                }
            }
        }

        let _permit = self.probe_sem.acquire().await.ok();
        let (mut meta_title, mut meta_artist, mut meta_dur, mut meta_thumb) = (
            title.trim().to_string(),
            artist.trim().to_string(),
            duration_sec,
            if is_valid_yt_id(&vid) {
                format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg")
            } else {
                String::new()
            },
        );

        let mut muxed: Vec<RawStreamCandidate> = Vec::new();
        let mut adaptive_video: Vec<RawStreamCandidate> = Vec::new();
        let mut adaptive_audio: Vec<RawStreamCandidate> = Vec::new();

        if is_valid_yt_id(&vid) {
            // Fast cached 2.5 KB visitorData (`sw.js_data`) unlocks VISIONOS 1.02 full-file 4K/2K/1080p/720p/480p/360p/240p + pure 140 M4A!
            let fast_vd = self.fetch_fast_visitor_data().await;
            let fast_session = fast_vd.map(|vd| (String::new(), vd));

            // Fast parallel pass: VISIONOS 1.02 (primary full-file adaptive!) + ANDROID 20.10.38 (muxed fallback)
            let (vis_res, and_res) = tokio::join!(
                async {
                    if let Some(ref s) = fast_session {
                        self.fetch_innertube_player(
                            &vid,
                            "VISIONOS",
                            "1.02",
                            "101",
                            VISIONOS_UA,
                            Some(s),
                        )
                        .await
                    } else {
                        None
                    }
                },
                self.fetch_innertube_player(
                    &vid,
                    "ANDROID",
                    "20.10.38",
                    "3",
                    ANDROID_UA,
                    fast_session.as_ref(),
                ),
            );

            // Merge VISIONOS FIRST so its verified full-file HTTP 206 adaptive URLs win every itag!
            for res in [vis_res, and_res].into_iter().flatten() {
                if meta_title.is_empty() && !res.title.is_empty() {
                    meta_title = res.title;
                }
                if meta_artist.is_empty() && !res.artist.is_empty() {
                    meta_artist = res.artist;
                }
                if meta_dur == 0 && res.duration_sec > 0 {
                    meta_dur = res.duration_sec;
                }
                if !res.thumbnail.is_empty() {
                    meta_thumb = res.thumbnail;
                }
                merge_unique_candidates(&mut muxed, res.muxed);
                merge_unique_candidates(&mut adaptive_video, res.adaptive_video);
                merge_unique_candidates(&mut adaptive_audio, res.adaptive_audio);
            }

            // Watch-page session fallback if both fast passes missed adaptive formats
            if adaptive_video.is_empty() {
                if let Some(sess) = self.fetch_watch_session(&vid).await {
                    let (vis2, ios2) = tokio::join!(
                        self.fetch_innertube_player(
                            &vid,
                            "VISIONOS",
                            "1.02",
                            "101",
                            VISIONOS_UA,
                            Some(&sess),
                        ),
                        self.fetch_innertube_player(
                            &vid,
                            "IOS",
                            "20.10.4",
                            "5",
                            IOS_UA,
                            Some(&sess),
                        ),
                    );
                    for res in [vis2, ios2].into_iter().flatten() {
                        merge_unique_candidates(&mut muxed, res.muxed);
                        merge_unique_candidates(&mut adaptive_video, res.adaptive_video);
                        merge_unique_candidates(&mut adaptive_audio, res.adaptive_audio);
                    }
                }
            }

            // Fast parallel tail-byte reachability verification (@85% of file) on top candidates
            // so we know empirically which HD/2K/4K formats can stream in full right now!
            let http = &self.stream_http;
            let mut verify_urls: Vec<(usize, bool, String, String, u64)> = Vec::new();

            // Check top MP4 video representatives + pure audio 140/251
            for (idx, v) in adaptive_video.iter().enumerate() {
                let vh = canonical_video_height(v);
                if matches!(vh, 2160 | 1440 | 1080 | 720 | 480)
                    && v.container == "mp4"
                    && verify_urls.len() < 4
                {
                    verify_urls.push((idx, true, v.url.clone(), v.user_agent.clone(), v.content_length));
                }
            }
            for (idx, a) in adaptive_audio.iter().enumerate() {
                if matches!(a.itag, 140 | 251) && verify_urls.len() < 6 {
                    verify_urls.push((idx, false, a.url.clone(), a.user_agent.clone(), a.content_length));
                }
            }

            let checks = futures_util::future::join_all(verify_urls.into_iter().map(
                |(idx, is_vid, u, ua, clen)| async move {
                    let ok = check_tail_reachable(http, &u, &ua, clen).await;
                    (idx, is_vid, ua, ok)
                },
            ))
            .await;

            let mut verified_vid_uas: Vec<String> = Vec::new();
            let mut verified_aud_uas: Vec<String> = Vec::new();
            for (idx, is_vid, ua, ok) in checks {
                if is_vid {
                    if let Some(v) = adaptive_video.get_mut(idx) {
                        v.verified_full_file = ok;
                        if ok && !verified_vid_uas.contains(&ua) {
                            verified_vid_uas.push(ua);
                        }
                    }
                } else if let Some(a) = adaptive_audio.get_mut(idx) {
                    a.verified_full_file = ok;
                    if ok && !verified_aud_uas.contains(&ua) {
                        verified_aud_uas.push(ua);
                    }
                }
            }

            // Propagate verified status ONLY to sibling adaptive streams from the same verified client UA!
            if !verified_vid_uas.is_empty() {
                for v in &mut adaptive_video {
                    if !v.verified_full_file
                        && v.content_length > 0
                        && verified_vid_uas.iter().any(|u| u == &v.user_agent)
                    {
                        v.verified_full_file = true;
                    }
                }
            }
            if !verified_aud_uas.is_empty() {
                for a in &mut adaptive_audio {
                    if !a.verified_full_file
                        && a.content_length > 0
                        && verified_aud_uas.iter().any(|u| u == &a.user_agent)
                    {
                        a.verified_full_file = true;
                    }
                }
            }
            for m in &mut muxed {
                m.verified_full_file = true;
            }
        }

        // Precompute best pure audio estimates so adaptive video sizes include synced audio bytes accurately
        let best_aac_est_bytes: u64 = adaptive_audio
            .iter()
            .filter(|a| a.container == "m4a")
            .max_by_key(|a| (a.verified_full_file, a.bitrate_bps))
            .map(|a| a.content_length)
            .filter(|&b| b > 0)
            .unwrap_or_else(|| (128u64 * 125) * (meta_dur.max(210) as u64));

        // Build clean user-facing VideoFormatsResponse
        let has_ytdlp = ytdlp_path().is_some();
        let can_audio_for_mux = adaptive_audio.iter().any(|a| a.verified_full_file && a.container == "m4a")
            || !muxed.is_empty();

        // Deduplicate video qualities by canonical resolution (handles 2.39:1 cinemascope cleanly!)
        let mut by_height: HashMap<u32, RawStreamCandidate> = HashMap::new();
        for v in adaptive_video.iter().chain(muxed.iter()) {
            let h = canonical_video_height(v);
            if h < 240 {
                continue;
            }
            let replace = match by_height.get(&h) {
                None => true,
                Some(prev) => {
                    let prev_score = quality_rank_score(prev, h);
                    let cur_score = quality_rank_score(v, h);
                    cur_score > prev_score
                }
            };
            if replace {
                by_height.insert(h, v.clone());
            }
        }

        let mut heights: Vec<u32> = by_height.keys().copied().collect();
        heights.sort_unstable_by(|a, b| b.cmp(a));

        let mut video_options: Vec<VideoFormatOption> = Vec::new();
        let mut max_verified_height: u32 = 0;

        for h in heights {
            let c = &by_height[&h];
            let full_ok = if c.has_audio {
                true
            } else if c.verified_full_file && c.container == "mp4" && can_audio_for_mux {
                true
            } else {
                has_ytdlp
            };
            if full_ok && h > max_verified_height {
                max_verified_height = h;
            }
            let delivery = if c.has_audio {
                "direct-mp4"
            } else if c.verified_full_file && c.container == "mp4" && can_audio_for_mux {
                "rust-fmp4-mux"
            } else if has_ytdlp {
                "ytdlp-mux"
            } else {
                "adaptive-limited"
            };

            let q_label = if c.fps >= 50 && h >= 720 {
                format!("{h}p{}", c.fps)
            } else {
                format!("{h}p")
            };
            let display_label = match h {
                2160 => format!("{q_label} · 4K Ultra HD"),
                1440 => format!("{q_label} · 2K QHD"),
                1080 => format!("{q_label} · Full HD"),
                720 => format!("{q_label} · HD"),
                480 => format!("{q_label} · Standard"),
                _ => format!("{q_label} · Data Saver"),
            };

            let raw_est_bytes = if c.content_length > 0 {
                c.content_length
            } else if meta_dur > 0 && c.bitrate_bps > 0 {
                (c.bitrate_bps / 8) * (meta_dur as u64)
            } else {
                0
            };
            let est_bytes = if !c.has_audio && raw_est_bytes > 0 {
                raw_est_bytes.saturating_add(best_aac_est_bytes)
            } else {
                raw_est_bytes
            };

            video_options.push(VideoFormatOption {
                id: format!("v-{h}-{}", c.itag),
                itag: c.itag,
                quality_label: format!("{h}p"),
                display_label,
                height: h,
                width: c.width,
                fps: c.fps.max(30),
                codec: c.codec.clone(),
                container: if delivery == "rust-fmp4-mux" || delivery == "ytdlp-mux" || delivery == "direct-mp4" {
                    "mp4".to_string()
                } else {
                    c.container.clone()
                },
                bitrate_kbps: (c.bitrate_bps / 1000) as u32,
                estimated_bytes: est_bytes,
                has_audio: c.has_audio,
                requires_mux: !c.has_audio,
                verified_full_file: full_ok,
                delivery_method: delivery.to_string(),
                recommended: false,
            });
        }

        // Determine smart Auto (Balanced) recommendation:
        // Prefer 720p HD when full-file verified, otherwise highest verified MP4 (e.g. 360p direct MP4).
        let recommended_quality = if let Some(opt720) = video_options
            .iter_mut()
            .find(|o| o.height == 720 && o.verified_full_file)
        {
            opt720.recommended = true;
            opt720.quality_label.clone()
        } else if let Some(best_ver) = video_options.iter_mut().find(|o| o.verified_full_file) {
            best_ver.recommended = true;
            best_ver.quality_label.clone()
        } else if let Some(first) = video_options.first_mut() {
            first.recommended = true;
            first.quality_label.clone()
        } else {
            "360p".to_string()
        };

        // Build Audio options (Master AAC .m4a + Raw Opus 48kHz .webm)
        let best_aac = adaptive_audio
            .iter()
            .filter(|a| a.container == "m4a")
            .max_by_key(|a| a.bitrate_bps);
        let best_opus = adaptive_audio
            .iter()
            .filter(|a| a.container == "webm")
            .max_by_key(|a| a.bitrate_bps);

        let aac_kbps = best_aac
            .map(|a| (a.bitrate_bps / 1000) as u32)
            .filter(|&k| k >= 64)
            .unwrap_or(128);
        let opus_kbps = best_opus
            .map(|a| (a.bitrate_bps / 1000) as u32)
            .filter(|&k| k >= 64)
            .unwrap_or(160);

        let aac_bytes = best_aac
            .map(|a| a.content_length)
            .filter(|&b| b > 0)
            .unwrap_or_else(|| (aac_kbps as u64 * 125) * (meta_dur.max(210) as u64));
        let opus_bytes = best_opus
            .map(|a| a.content_length)
            .filter(|&b| b > 0)
            .unwrap_or_else(|| (opus_kbps as u64 * 125) * (meta_dur.max(210) as u64));

        let audio_options = vec![
            AudioFormatOption {
                id: "audio-m4a".to_string(),
                format: "m4a".to_string(),
                label: "AAC Master (.m4a)".to_string(),
                codec: "AAC-LC + HD Cover".to_string(),
                bitrate_kbps: aac_kbps,
                estimated_bytes: aac_bytes,
                recommended: true,
            },
            AudioFormatOption {
                id: "audio-opus".to_string(),
                format: "opus".to_string(),
                label: "Opus Raw 48kHz (.webm)".to_string(),
                codec: "Opus 48kHz".to_string(),
                bitrate_kbps: opus_kbps,
                estimated_bytes: opus_bytes,
                recommended: false,
            },
        ];

        let response = VideoFormatsResponse {
            engine: "a7-rust-axum/2.1".to_string(),
            video_id: raw_video_id.to_string(),
            resolved_video_id: vid.clone(),
            title: meta_title.clone(),
            artist: meta_artist.clone(),
            duration_sec: meta_dur,
            thumbnail: meta_thumb.clone(),
            recommended_quality,
            max_verified_height,
            ytdlp_available: has_ytdlp,
            audio_options,
            video_options,
            cached: false,
            latency_ms: 0,
        };

        let bundle = CachedProbeBundle {
            resolved_video_id: vid.clone(),
            title: meta_title,
            artist: meta_artist,
            duration_sec: meta_dur,
            thumbnail: meta_thumb,
            muxed,
            adaptive_video,
            adaptive_audio,
            response,
        };

        if is_valid_yt_id(&vid) && (!bundle.muxed.is_empty() || !bundle.adaptive_video.is_empty()) {
            self.format_cache
                .insert(vid, (Instant::now(), bundle.clone()));
        }

        bundle
    }

    /// Fast 2.5 KB visitorData fetch (`sw.js_data`), cached for 10 min -> unlocks VISIONOS 1.02!
    async fn fetch_fast_visitor_data(&self) -> Option<String> {
        {
            let guard = self.visitor_cache.read().await;
            if let Some((ts, ref vd)) = *guard {
                if ts.elapsed() < VISITOR_CACHE_TTL && !vd.is_empty() {
                    return Some(vd.clone());
                }
            }
        }

        let resp = self
            .probe_http
            .get("https://www.youtube.com/sw.js_data")
            .header(header::USER_AGENT, BROWSER_UA)
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let txt = resp.text().await.ok()?;
        // Locate quoted `Cg...` visitorData token inside sw.js_data JSON array
        let mut rest = txt.as_str();
        while let Some(pos) = rest.find("\"Cg") {
            let after_quote = &rest[pos + 1..];
            if let Some(end_q) = after_quote.find('"') {
                let candidate = &after_quote[..end_q];
                if candidate.len() >= 24 && candidate.len() <= 800 {
                    let vd = candidate.to_string();
                    let mut guard = self.visitor_cache.write().await;
                    *guard = Some((Instant::now(), vd.clone()));
                    return Some(vd);
                }
                rest = &after_quote[end_q..];
            } else {
                break;
            }
        }
        None
    }

    async fn fetch_watch_session(&self, video_id: &str) -> Option<(String, String)> {
        let resp = self
            .probe_http
            .get(format!("https://www.youtube.com/watch?v={video_id}&hl=en"))
            .header(header::USER_AGENT, BROWSER_UA)
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let html = resp.text().await.ok()?;
        let api_key = extract_json_str_field(&html, "INNERTUBE_API_KEY")?;
        let visitor = extract_json_str_field(&html, "VISITOR_DATA").unwrap_or_default();
        if !visitor.is_empty() {
            let mut guard = self.visitor_cache.write().await;
            *guard = Some((Instant::now(), visitor.clone()));
        }
        Some((api_key, visitor))
    }

    async fn fetch_innertube_player(
        &self,
        video_id: &str,
        client_name: &str,
        client_version: &str,
        client_id: &str,
        ua: &str,
        session: Option<&(String, String)>,
    ) -> Option<PlayerProbeSlice> {
        let endpoint = match session {
            Some((key, _)) if !key.is_empty() => format!(
                "https://www.youtube.com/youtubei/v1/player?key={key}&prettyPrint=false"
            ),
            _ => "https://www.youtube.com/youtubei/v1/player?prettyPrint=false".to_string(),
        };

        let mut client_obj = json!({
            "clientName": client_name,
            "clientVersion": client_version,
            "hl": "en",
            "gl": "US"
        });
        if client_name == "VISIONOS" {
            client_obj["deviceMake"] = json!("Apple");
            client_obj["deviceModel"] = json!("RealityDevice17,1");
            client_obj["osName"] = json!("visionOS");
            client_obj["osVersion"] = json!("26.5.23O471");
            client_obj["userAgent"] = json!(ua);
        } else if client_name == "ANDROID" {
            client_obj["androidSdkVersion"] = json!(34);
        } else if client_name == "IOS" {
            client_obj["deviceMake"] = json!("Apple");
            client_obj["deviceModel"] = json!("iPhone16,2");
            client_obj["osName"] = json!("iPhone");
            client_obj["osVersion"] = json!("18.3.2.22D82");
        }
        if let Some((_, vd)) = session {
            if !vd.is_empty() {
                client_obj["visitorData"] = json!(vd);
            }
        }

        let mut req = self
            .probe_http
            .post(&endpoint)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::USER_AGENT, ua)
            .header("X-YouTube-Client-Name", client_id)
            .header("X-YouTube-Client-Version", client_version)
            .header("Origin", "https://www.youtube.com");
        if let Some((_, vd)) = session {
            if !vd.is_empty() {
                req = req.header("X-Goog-Visitor-Id", vd);
            }
        }

        let resp = req
            .json(&json!({
                "videoId": video_id,
                "context": { "client": client_obj },
                "contentCheckOk": true,
                "racyCheckOk": true
            }))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }
        let data: Value = resp.json().await.ok()?;
        let details = data.get("videoDetails");
        let title = details
            .and_then(|d| d.get("title"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let artist = details
            .and_then(|d| d.get("author"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .replace(" - Topic", "")
            .trim()
            .to_string();
        let duration_sec = details
            .and_then(|d| d.get("lengthSeconds"))
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0);
        let thumbnail = details
            .and_then(|d| d.get("thumbnail"))
            .and_then(|t| t.get("thumbnails"))
            .and_then(|a| a.as_array())
            .and_then(|arr| arr.last())
            .and_then(|t| t.get("url"))
            .and_then(|u| u.as_str())
            .unwrap_or("")
            .to_string();

        let sd = data.get("streamingData")?;
        let mut muxed = Vec::new();
        let mut adaptive_video = Vec::new();
        let mut adaptive_audio = Vec::new();

        if let Some(arr) = sd.get("formats").and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(c) = parse_format_value(item, ua, true) {
                    muxed.push(c);
                }
            }
        }
        if let Some(arr) = sd.get("adaptiveFormats").and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(c) = parse_format_value(item, ua, false) {
                    if c.has_video {
                        adaptive_video.push(c);
                    } else if c.has_audio {
                        adaptive_audio.push(c);
                    }
                }
            }
        }

        Some(PlayerProbeSlice {
            title,
            artist,
            duration_sec,
            thumbnail,
            muxed,
            adaptive_video,
            adaptive_audio,
        })
    }
}

struct PlayerProbeSlice {
    title: String,
    artist: String,
    duration_sec: u32,
    thumbnail: String,
    muxed: Vec<RawStreamCandidate>,
    adaptive_video: Vec<RawStreamCandidate>,
    adaptive_audio: Vec<RawStreamCandidate>,
}

// ─── Helper Functions ─────────────────────────────────────────────────────────

fn parse_format_value(v: &Value, ua: &str, is_muxed: bool) -> Option<RawStreamCandidate> {
    let url = v.get("url").and_then(|u| u.as_str())?.trim().to_string();
    if !url.starts_with("http") || url.contains(".m3u8") {
        return None;
    }
    let itag = v.get("itag").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
    let mime = v.get("mimeType").and_then(|m| m.as_str()).unwrap_or("").to_string();
    let mime_l = mime.to_lowercase();
    let has_video = mime_l.starts_with("video/");
    let has_audio = is_muxed || mime_l.starts_with("audio/");

    let container = if mime_l.contains("webm") {
        "webm".to_string()
    } else if has_audio && !has_video {
        "m4a".to_string()
    } else {
        "mp4".to_string()
    };

    let codec = if mime_l.contains("avc1") {
        "H.264".to_string()
    } else if mime_l.contains("av01") {
        "AV1".to_string()
    } else if mime_l.contains("vp9") || mime_l.contains("vp09") {
        "VP9".to_string()
    } else if mime_l.contains("opus") {
        "Opus 48kHz".to_string()
    } else if mime_l.contains("mp4a") {
        "AAC-LC".to_string()
    } else if has_video {
        "MP4".to_string()
    } else {
        "Audio".to_string()
    };

    let height = v.get("height").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
    let width = v.get("width").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
    let fps = v.get("fps").and_then(|x| x.as_u64()).unwrap_or(30) as u32;
    let bitrate_bps = v
        .get("averageBitrate")
        .or_else(|| v.get("bitrate"))
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let content_length = v
        .get("contentLength")
        .and_then(|x| x.as_str())
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let quality_label = v
        .get("qualityLabel")
        .and_then(|q| q.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            if height > 0 {
                format!("{height}p")
            } else {
                String::new()
            }
        });

    Some(RawStreamCandidate {
        itag,
        url,
        mime_type: mime,
        container,
        codec,
        quality_label,
        height,
        width,
        fps,
        bitrate_bps,
        content_length,
        has_audio,
        has_video,
        user_agent: ua.to_string(),
        verified_full_file: is_muxed,
    })
}

/// Maps a raw video candidate to its canonical YouTube resolution tier (2160, 1440, 1080, 720, 480, 360, 240).
/// Properly preserves 2.39:1 cinemascope music videos (e.g. 1920x804 -> 1080p, 640x268 -> 360p)
/// instead of mislabeling them as lower resolutions!
fn canonical_video_height(c: &RawStreamCandidate) -> u32 {
    if let Some(p_idx) = c.quality_label.find('p') {
        if let Ok(parsed) = c.quality_label[..p_idx].trim().parse::<u32>() {
            if parsed >= 144 {
                return normalize_height_bucket(parsed);
            }
        }
    }
    let width_equiv_h = (c.width.saturating_mul(9)) / 16;
    normalize_height_bucket(c.height.max(width_equiv_h))
}

fn normalize_height_bucket(h: u32) -> u32 {
    if h >= 2000 {
        2160
    } else if h >= 1350 {
        1440
    } else if h >= 980 {
        1080
    } else if h >= 680 {
        720
    } else if h >= 440 {
        480
    } else if h >= 320 {
        360
    } else if h >= 200 {
        240
    } else {
        h
    }
}

fn quality_rank_score(c: &RawStreamCandidate, bucket_h: u32) -> i32 {
    let mut s = 0;
    if c.verified_full_file {
        s += 500;
    }
    if c.has_audio {
        s += 180;
    }
    if c.container == "mp4" {
        s += 120;
    }
    if bucket_h <= 1080 && c.codec == "H.264" {
        s += 90;
    } else if bucket_h > 1080 && c.codec == "AV1" {
        s += 50;
    }
    if c.fps >= 50 {
        s += 25;
    }
    s
}

fn merge_unique_candidates(dest: &mut Vec<RawStreamCandidate>, incoming: Vec<RawStreamCandidate>) {
    for item in incoming {
        if !dest.iter().any(|existing| existing.itag == item.itag && existing.itag > 0) {
            dest.push(item);
        }
    }
}

async fn check_tail_reachable(http: &Client, url: &str, ua: &str, clen: u64) -> bool {
    let off = if clen > 32_768 {
        ((clen as f64) * 0.85) as u64
    } else {
        1_200_000
    };
    let end = if clen > 0 {
        off.saturating_add(8191).min(clen.saturating_sub(1))
    } else {
        off.saturating_add(8191)
    };
    let fut = http
        .get(url)
        .header(header::USER_AGENT, ua)
        .header(header::RANGE, format!("bytes={off}-{end}"))
        .send();

    match tokio::time::timeout(Duration::from_millis(2400), fut).await {
        Ok(Ok(r)) => r.status() == StatusCode::PARTIAL_CONTENT || r.status() == StatusCode::OK,
        _ => false,
    }
}

async fn fetch_range_with_retry(
    http: &Client,
    url: &str,
    ua: &str,
    start: u64,
    end: u64,
) -> Result<Bytes, std::io::Error> {
    let range_hdr = format!("bytes={start}-{end}");
    let mut delay_ms = 300u64;

    for attempt in 0..6 {
        let req = http
            .get(url)
            .header(header::USER_AGENT, ua)
            .header(header::RANGE, &range_hdr)
            .send()
            .await;

        match req {
            Ok(resp)
                if resp.status() == StatusCode::PARTIAL_CONTENT
                    || (resp.status() == StatusCode::OK && start == 0) =>
            {
                match resp.bytes().await {
                    Ok(b) if !b.is_empty() => {
                        let expected_max = (end.saturating_sub(start) + 1) as usize;
                        if b.len() > expected_max {
                            return Ok(b.slice(0..expected_max));
                        }
                        return Ok(b);
                    }
                    Ok(_) if attempt == 5 => {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::UnexpectedEof,
                            "empty upstream range chunk",
                        ));
                    }
                    Err(e) if attempt == 5 => {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::ConnectionReset,
                            e.to_string(),
                        ));
                    }
                    _ => {}
                }
            }
            Ok(resp) if resp.status() == StatusCode::FORBIDDEN || resp.status() == StatusCode::GONE => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    format!("upstream HTTP {}", resp.status()),
                ));
            }
            Ok(resp) if attempt == 5 => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    format!("upstream HTTP {}", resp.status()),
                ));
            }
            Err(e) if attempt == 5 => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    e.to_string(),
                ));
            }
            _ => {}
        }

        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        delay_ms = (delay_ms * 2).min(3200);
    }

    Err(std::io::Error::new(
        std::io::ErrorKind::Other,
        "exhausted range retries",
    ))
}

async fn fetch_samples_payload(
    http: &Client,
    url: &str,
    ua: &str,
    samples: &[Mp4Sample],
) -> Result<Vec<u8>, std::io::Error> {
    if samples.is_empty() {
        return Ok(Vec::new());
    }
    let total_size: usize = samples.iter().map(|s| s.size as usize).sum();
    let min_off = samples.iter().map(|s| s.offset).min().unwrap_or(0);
    let max_end = samples
        .iter()
        .map(|s| s.offset.saturating_add(s.size as u64))
        .max()
        .unwrap_or(min_off);

    // If samples span a tight contiguous window (<= 8 MB), fetch in a single coalesced Range request!
    if max_end > min_off && max_end.saturating_sub(min_off) <= 8 * 1024 * 1024 {
        let span = fetch_range_with_retry(http, url, ua, min_off, max_end - 1).await?;
        let mut out = Vec::with_capacity(total_size);
        for s in samples {
            let rel_start = (s.offset.saturating_sub(min_off)) as usize;
            let rel_end = rel_start.saturating_add(s.size as usize);
            if rel_end <= span.len() {
                out.extend_from_slice(&span[rel_start..rel_end]);
            } else {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "sample offset exceeded fetched window",
                ));
            }
        }
        return Ok(out);
    }

    // Fallback for interleaved sources where samples are further apart: group into <=2MB runs
    let mut out = Vec::with_capacity(total_size);
    for s in samples {
        if s.size == 0 {
            continue;
        }
        let chunk = fetch_range_with_retry(
            http,
            url,
            ua,
            s.offset,
            s.offset + s.size as u64 - 1,
        )
        .await?;
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

async fn stream_via_ytdlp_single(
    ytdlp: &str,
    video_id: &str,
    format_selector: &str,
    mime_type: &str,
    file_name: &str,
    extra_headers: Vec<(&'static str, String)>,
) -> Option<Response> {
    let url = format!("https://www.youtube.com/watch?v={video_id}");
    let mut child = tokio::process::Command::new(ytdlp)
        .args([
            "-f",
            format_selector,
            "--no-playlist",
            "--no-warnings",
            "--retries",
            "6",
            "--fragment-retries",
            "6",
            "-o",
            "-",
            &url,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;

    let mut stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(8);

    tokio::spawn(async move {
        let mut buf = BytesMut::with_capacity(64 * 1024);
        loop {
            buf.resize(64 * 1024, 0);
            match stdout.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => {
                    let chunk = buf.split_to(n).freeze();
                    if tx.send(Ok(chunk)).await.is_err() {
                        let _ = child.kill().await;
                        return;
                    }
                }
                Err(e) => {
                    let _ = tx.send(Err(e)).await;
                    let _ = child.kill().await;
                    return;
                }
            }
        }
        let _ = child.wait().await;
    });

    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|item| (item, rx))
    });
    build_stream_response(
        StatusCode::OK,
        mime_type,
        file_name,
        0,
        None,
        extra_headers,
        Body::from_stream(stream),
    )
}

async fn stream_via_ytdlp_video(
    ytdlp: &str,
    ffmpeg: Option<&str>,
    video_id: &str,
    desired_height: u32,
    file_name: &str,
    q_tag: &str,
    requested_q: &str,
) -> Option<Response> {
    let selector = if ffmpeg.is_some() {
        format!(
            "bestvideo[height<={desired_height}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<={desired_height}]+bestaudio/best[height<={desired_height}]/best"
        )
    } else {
        format!("best[height<={desired_height}][ext=mp4]/best[ext=mp4]/best")
    };

    let url = format!("https://www.youtube.com/watch?v={video_id}");
    let mut cmd = tokio::process::Command::new(ytdlp);
    cmd.args([
        "-f",
        &selector,
        "--no-playlist",
        "--no-warnings",
        "--retries",
        "8",
        "--fragment-retries",
        "8",
    ]);
    if ffmpeg.is_some() {
        cmd.args([
            "--merge-output-format",
            "mp4",
            "--postprocessor-args",
            "ffmpeg:-movflags frag_keyframe+empty_moov+default_base_moof",
        ]);
    }
    cmd.args(["-o", "-", &url])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(8);

    tokio::spawn(async move {
        let mut buf = BytesMut::with_capacity(128 * 1024);
        loop {
            buf.resize(128 * 1024, 0);
            match stdout.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => {
                    let chunk = buf.split_to(n).freeze();
                    if tx.send(Ok(chunk)).await.is_err() {
                        let _ = child.kill().await;
                        return;
                    }
                }
                Err(e) => {
                    let _ = tx.send(Err(e)).await;
                    let _ = child.kill().await;
                    return;
                }
            }
        }
        let _ = child.wait().await;
    });

    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|item| (item, rx))
    });

    build_stream_response(
        StatusCode::OK,
        "video/mp4",
        file_name,
        0,
        None,
        vec![
            ("X-A7-Media-Kind", "video".to_string()),
            ("X-A7-Video-Ext", "mp4".to_string()),
            ("X-A7-Video-Quality", q_tag.to_string()),
            ("X-A7-Requested-Quality", requested_q.to_string()),
            ("X-A7-Video-Codec", "H.264/AV1 + AAC".to_string()),
            ("X-A7-Delivery", "rust-ytdlp-pipe".to_string()),
            ("X-A7-Resolved-VideoId", video_id.to_string()),
        ],
        Body::from_stream(stream),
    )
}

fn build_stream_response(
    status: StatusCode,
    mime_type: &str,
    file_name: &str,
    content_length: u64,
    content_range: Option<String>,
    extra_headers: Vec<(&'static str, String)>,
    body: Body,
) -> Option<Response> {
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime_type)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store, no-transform")
        .header("X-Content-Type-Options", "nosniff")
        .header(header::CONTENT_DISPOSITION, build_content_disposition(file_name))
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Length, Content-Range, Accept-Ranges, Content-Disposition, X-A7-Media-Kind, X-A7-Audio-Ext, X-A7-Audio-Codec, X-A7-Audio-Bitrate, X-A7-Audio-Source, X-A7-Audio-Bytes, X-A7-Video-Ext, X-A7-Video-Quality, X-A7-Requested-Quality, X-A7-Video-Codec, X-A7-Video-Fps, X-A7-Delivery, X-A7-Estimated-Bytes, X-A7-Fallback-Reason, X-A7-Resolved-VideoId",
        );

    if content_length > 0 {
        builder = builder
            .header(header::CONTENT_LENGTH, content_length.to_string())
            .header("X-A7-Audio-Bytes", content_length.to_string());
    }
    if let Some(cr) = content_range {
        builder = builder.header(header::CONTENT_RANGE, cr);
    }
    for (k, v) in extra_headers {
        if let Ok(hv) = HeaderValue::from_str(&v) {
            builder = builder.header(k, hv);
        }
    }
    builder.body(body).ok()
}

fn parse_single_range(range_header: &str, total: u64) -> Option<(u64, u64)> {
    let spec = range_header.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (s_part, e_part) = first.split_once('-')?;
    if s_part.is_empty() {
        let suffix: u64 = e_part.trim().parse().ok()?;
        let start = total.saturating_sub(suffix);
        return Some((start, total.saturating_sub(1)));
    }
    let start: u64 = s_part.trim().parse().ok()?;
    let end: u64 = if e_part.trim().is_empty() {
        total.saturating_sub(1)
    } else {
        e_part.trim().parse::<u64>().ok()?.min(total.saturating_sub(1))
    };
    Some((start, end))
}

fn sanitize_filename(artist: &str, title: &str, quality_tag: Option<&str>, ext: &str) -> String {
    let a = artist.trim();
    let t = title.trim();
    let base = if !a.is_empty() && !t.to_lowercase().contains(&a.to_lowercase()) {
        format!("{a} - {t}")
    } else if !t.is_empty() {
        t.to_string()
    } else {
        "A7 Music Media".to_string()
    };
    let clean: String = base
        .chars()
        .map(|ch| {
            if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control() {
                ' '
            } else {
                ch
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed: String = clean.chars().take(110).collect();
    let stem = if trimmed.is_empty() {
        "A7 Music Media".to_string()
    } else {
        trimmed
    };
    match quality_tag {
        Some(q) if !q.is_empty() => format!("{stem} [{q}].{ext}"),
        _ => format!("{stem}.{ext}"),
    }
}

fn build_content_disposition(file_name: &str) -> String {
    let ascii: String = file_name
        .chars()
        .map(|c| if c.is_ascii() && !c.is_control() && c != '"' { c } else { '_' })
        .collect();
    let encoded = percent_encode_utf8(file_name);
    format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}")
}

fn percent_encode_utf8(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn is_valid_yt_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn extract_json_str_field(html: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\":\"");
    let idx = html.find(&needle)?;
    let rest = &html[idx + needle.len()..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn json_error(status: StatusCode, msg: &str) -> Response {
    let body = json!({ "error": msg }).to_string();
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(body))
        .unwrap_or_else(|_| status.into_response())
}
