use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use reqwest::Client;
use serde_json::{json, Value};

use crate::channel_engine::{normalize_channel_text, normalize_https_url, parse_video_node};
use crate::color_engine::derive_palette;
use crate::cover_engine::CoverEngine;
use crate::models::{AlbumResult, PlaylistDetailResponse, PlaylistResult, Track};

#[derive(Debug, Clone)]
pub struct CatalogTrackMeta {
    pub title: String,
    pub artist: String,
    pub duration_sec: u32,
    pub track_number: u32,
    pub disc_number: u32,
    pub explicit: bool,
}

const NOISE_VERSION_WORDS: &[&str] = &[
    "cover",
    "reaction",
    "tutorial",
    "karaoke",
    "instrumental",
    "nightcore",
    "8d audio",
    "slowed",
    "reverb",
    "mashup",
    "parody",
    "teaser",
    "trailer",
    "interview",
    "review",
    "unboxing",
    "behind the scenes",
];

pub fn normalize_collection_text(input: &str) -> String {
    input
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Strips clean/deluxe/edition tags so duplicate catalog entries collapse to one canonical release.
pub fn canonical_release_key(title: &str) -> String {
    let mut s = title.to_lowercase();
    for pat in [
        "(deluxe edition)",
        "(deluxe version)",
        "(deluxe)",
        "[deluxe]",
        "(expanded edition)",
        "(explicit)",
        "(clean)",
        "- single",
        "- ep",
        "(remastered)",
    ] {
        s = s.replace(pat, " ");
    }
    normalize_collection_text(&s)
}

/// Deduplicates clean/deluxe variants of the same artist release while preserving Albums vs Singles/EPs.
pub fn dedupe_artist_releases(releases: Vec<AlbumResult>) -> Vec<AlbumResult> {
    let mut best_by_key: HashMap<String, AlbumResult> = HashMap::new();
    let mut ordered_keys: Vec<String> = Vec::new();

    for alb in releases {
        let kind_tag = alb.kind.as_deref().unwrap_or("album");
        let key = format!("{kind_tag}::{}", canonical_release_key(&alb.title));
        if key.ends_with("::") {
            continue;
        }
        if let Some(existing) = best_by_key.get_mut(&key) {
            let new_explicit = alb.explicit.unwrap_or(false);
            let old_explicit = existing.explicit.unwrap_or(false);
            if (new_explicit && !old_explicit)
                || (new_explicit == old_explicit && alb.track_count > existing.track_count)
            {
                *existing = alb;
            }
        } else {
            ordered_keys.push(key.clone());
            best_by_key.insert(key, alb);
        }
    }

    ordered_keys
        .into_iter()
        .filter_map(|k| best_by_key.remove(&k))
        .collect()
}

pub fn clean_yt_track_title(raw_title: &str) -> String {
    let mut s = raw_title.to_string();
    for suffix in [
        "(Official Music Video)",
        "(Official Video)",
        "(Official Audio)",
        "(Official Visualizer)",
        "(Official Lyric Video)",
        "(Clip Officiel)",
        "(Video Oficial)",
        "(Videoclip Oficial)",
        "(Audio)",
        "(Lyrics)",
        "[Official Music Video]",
        "[Official Video]",
        "[Official Audio]",
    ] {
        if let Some(idx) = s.to_lowercase().find(&suffix.to_lowercase()) {
            let end = idx + suffix.len();
            s.replace_range(idx..end, " ");
        }
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn title_tokens(input: &str) -> HashSet<String> {
    normalize_collection_text(&clean_yt_track_title(input))
        .split_whitespace()
        .filter(|t| t.len() >= 2 && !matches!(*t, "feat" | "ft" | "with" | "official" | "video" | "audio"))
        .map(|s| s.to_string())
        .collect()
}

pub fn token_jaccard(a: &HashSet<String>, b: &HashSet<String>) -> f32 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let inter = a.intersection(b).count() as f32;
    let union = a.union(b).count().max(1) as f32;
    inter / union
}

/// Strictly scores how accurately a YouTube track matches a specific song from a specific album.
pub fn strict_album_track_match(
    yt: &Track,
    target_track_title: &str,
    album_artist: &str,
    track_artist: &str,
) -> f32 {
    let yt_title_l = yt.title.to_lowercase();
    let target_l = target_track_title.to_lowercase();

    for noise in NOISE_VERSION_WORDS {
        if yt_title_l.contains(noise) && !target_l.contains(noise) {
            return -1.0;
        }
    }
    if yt_title_l.contains("live") && !target_l.contains("live") {
        return -0.5;
    }
    if yt_title_l.contains("remix") && !target_l.contains("remix") {
        return -0.5;
    }

    let yt_toks = title_tokens(&yt.title);
    let tgt_toks = title_tokens(target_track_title);
    let title_sim = token_jaccard(&yt_toks, &tgt_toks);

    let yt_clean_norm = normalize_collection_text(&clean_yt_track_title(&yt.title));
    let tgt_norm = normalize_collection_text(target_track_title);
    let contains_exact = !tgt_norm.is_empty()
        && (yt_clean_norm == tgt_norm || yt_clean_norm.contains(&tgt_norm));

    if !contains_exact && title_sim < 0.48 {
        return -1.0;
    }

    let mut score = if yt_clean_norm == tgt_norm {
        1.25
    } else if contains_exact {
        0.95
    } else {
        title_sim
    };

    let alb_artist_norm = normalize_channel_text(album_artist);
    let trk_artist_norm = normalize_channel_text(track_artist);
    let yt_artist_norm = normalize_channel_text(&yt.artist);

    if (!alb_artist_norm.is_empty()
        && (yt_artist_norm.contains(&alb_artist_norm) || yt_title_l.contains(&alb_artist_norm)))
        || (!trk_artist_norm.is_empty() && yt_artist_norm.contains(&trk_artist_norm))
    {
        score += 0.55;
    }
    if yt.source_kind.as_deref() == Some("art_track") {
        score += 0.35;
    }
    if yt.is_official {
        score += 0.20;
    }

    score
}

/// Ensures official Music Videos displayed on an Album page belong ONLY to tracks inside THAT album.
pub fn strict_album_video_match(
    yt: &Track,
    album_track_titles: &[String],
    album_artist: &str,
) -> bool {
    let yt_title_l = yt.title.to_lowercase();
    for noise in NOISE_VERSION_WORDS {
        if yt_title_l.contains(noise) {
            return false;
        }
    }
    let alb_artist_norm = normalize_channel_text(album_artist);
    let yt_artist_norm = normalize_channel_text(&yt.artist);
    let artist_ok = alb_artist_norm.is_empty()
        || yt_artist_norm.contains(&alb_artist_norm)
        || normalize_channel_text(&yt.title).contains(&alb_artist_norm)
        || yt.is_official;
    if !artist_ok {
        return false;
    }

    let yt_toks = title_tokens(&yt.title);
    let yt_clean_norm = normalize_collection_text(&clean_yt_track_title(&yt.title));

    album_track_titles.iter().any(|t| {
        let tgt_norm = normalize_collection_text(t);
        let tgt_toks = title_tokens(t);
        (!tgt_norm.is_empty() && yt_clean_norm.contains(&tgt_norm))
            || token_jaccard(&yt_toks, &tgt_toks) >= 0.55
    })
}

pub fn format_full_duration_label(total_sec: u32) -> String {
    let total_mins = (total_sec / 60).max(1);
    let hours = total_mins / 60;
    let mins = total_mins % 60;
    if hours > 0 {
        let h_label = if hours == 1 { "hour" } else { "hours" };
        if mins > 0 {
            let m_label = if mins == 1 { "minute" } else { "minutes" };
            format!("{hours} {h_label} {mins} {m_label}")
        } else {
            format!("{hours} {h_label}")
        }
    } else {
        let m_label = if mins == 1 { "minute" } else { "minutes" };
        format!("{mins} {m_label}")
    }
}

pub fn format_long_release_date(iso_opt: Option<&str>) -> Option<String> {
    let iso = iso_opt?;
    let date_part = iso.get(0..10)?;
    let mut parts = date_part.split('-');
    let year = parts.next()?;
    let month: usize = parts.next()?.parse().ok()?;
    let day: u32 = parts.next()?.parse().ok()?;
    const MONTHS: [&str; 12] = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    ];
    let month_name = MONTHS.get(month.checked_sub(1)?)?;
    Some(format!("{month_name} {day}, {year}"))
}

/// Fetches a real YouTube Playlist via InnerTube browse (`VL` + playlistId), keeping strict ownership & order.
pub async fn browse_youtube_playlist(
    http: &Client,
    covers: &Arc<CoverEngine>,
    raw_id: &str,
    fallback_title: &str,
    fallback_curator: &str,
) -> PlaylistDetailResponse {
    let clean_id = raw_id
        .trim()
        .strip_prefix("pl-")
        .unwrap_or(raw_id.trim())
        .strip_prefix("VL")
        .unwrap_or(raw_id.trim().strip_prefix("pl-").unwrap_or(raw_id.trim()))
        .to_string();
    let browse_id = format!("VL{clean_id}");

    let payload = json!({
        "context": {
            "client": {
                "clientName": "WEB",
                "clientVersion": "2.20250101.00.00",
                "hl": "en",
                "gl": "US"
            }
        },
        "browseId": browse_id
    });

    let root_opt: Option<Value> = match http
        .post("https://www.youtube.com/youtubei/v1/browse?prettyPrint=false")
        .timeout(Duration::from_millis(5500))
        .json(&payload)
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r.json::<Value>().await.ok(),
        _ => None,
    };

    let mut title = if !fallback_title.trim().is_empty() {
        fallback_title.trim().to_string()
    } else {
        "Playlist".to_string()
    };
    let mut curator = if !fallback_curator.trim().is_empty() {
        fallback_curator.trim().to_string()
    } else {
        "YouTube Music".to_string()
    };
    let mut cover = String::new();
    let mut description: Option<String> = None;
    let mut tracks: Vec<Track> = Vec::new();

    if let Some(root) = root_opt.as_ref() {
        if let Some(hdr) = root.pointer("/header/playlistHeaderRenderer") {
            if let Some(t) = hdr.pointer("/title/simpleText").and_then(|v| v.as_str()) {
                if !t.trim().is_empty() {
                    title = t.trim().to_string();
                }
            }
            if let Some(o) = hdr
                .pointer("/ownerText/runs/0/text")
                .and_then(|v| v.as_str())
            {
                if !o.trim().is_empty() {
                    curator = o.trim().to_string();
                }
            }
            if let Some(d) = hdr
                .pointer("/descriptionText/simpleText")
                .and_then(|v| v.as_str())
            {
                let dt = d.trim();
                if !dt.is_empty() {
                    description = Some(dt.chars().take(420).collect());
                }
            }
            if let Some(c) = hdr
                .pointer("/playlistHeaderBanner/heroPlaylistThumbnailRenderer/thumbnail/thumbnails")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.last())
                .and_then(|t| t.get("url"))
                .and_then(|v| v.as_str())
            {
                cover = normalize_https_url(c);
            }
        } else if let Some(ph) = root.pointer("/header/pageHeaderRenderer/content/pageHeaderViewModel") {
            if let Some(t) = ph.pointer("/title/dynamicTextViewModel/text/content").and_then(|v| v.as_str()) {
                if !t.trim().is_empty() {
                    title = t.trim().to_string();
                }
            }
            if let Some(c) = ph
                .pointer("/heroImage/contentPreviewImageViewModel/image/sources")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.last())
                .and_then(|t| t.get("url"))
                .and_then(|v| v.as_str())
            {
                cover = normalize_https_url(c);
            }
        }

        collect_playlist_videos(root, &mut tracks);
    }

    // Re-number sequentially 1..N (leave album empty before enrichment so each song resolves its REAL studio album)
    for (idx, tr) in tracks.iter_mut().enumerate() {
        tr.track_number = Some((idx + 1) as u32);
        tr.album = None;
        tr.album_id = None;
    }

    covers.enrich_tracks(&mut tracks, 950).await;

    // Songs inside a playlist that don't belong to any studio album are tagged as playlist tracks (not bogus albums)
    for tr in &mut tracks {
        if tr.album.as_deref().unwrap_or("").is_empty() && tr.release_kind.is_none() {
            tr.release_kind = Some("playlist".to_string());
        }
    }

    if cover.is_empty() {
        cover = tracks
            .first()
            .map(|t| t.thumbnail.clone())
            .unwrap_or_default();
    }

    let music_videos: Vec<Track> = tracks
        .iter()
        .filter(|t| t.category == "video")
        .take(12)
        .cloned()
        .collect();

    let total_sec: u32 = tracks.iter().map(|t| t.duration_sec).sum();
    let total_duration_label = format_full_duration_label(total_sec);

    let playlist = PlaylistResult {
        id: format!("pl-{clean_id}"),
        title: title.clone(),
        curator,
        cover,
        track_count: tracks.len() as u32,
        query: format!("{title} music"),
        palette: derive_palette(&title, "search"),
    };

    PlaylistDetailResponse {
        engine: "a7-rust-axum/2.2".to_string(),
        playlist,
        description,
        total_duration_label,
        tracks,
        music_videos,
        cached: false,
    }
}

fn collect_playlist_videos(node: &Value, tracks: &mut Vec<Track>) {
    if tracks.len() >= 50 {
        return;
    }
    match node {
        Value::Object(map) => {
            if let Some(pvr) = map.get("playlistVideoRenderer") {
                if let Some((tr, _)) = parse_video_node(pvr) {
                    if !tracks.iter().any(|existing| existing.video_id == tr.video_id) {
                        tracks.push(tr);
                    }
                }
            }
            for v in map.values() {
                collect_playlist_videos(v, tracks);
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_playlist_videos(v, tracks);
            }
        }
        _ => {}
    }
}
