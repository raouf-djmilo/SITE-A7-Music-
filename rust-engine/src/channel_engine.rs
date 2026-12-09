use std::collections::{HashMap, HashSet};
use std::time::Duration;

use reqwest::Client;
use serde_json::{json, Value};

use crate::color_engine::derive_palette;
use crate::cover_engine::classify_video_source;
use crate::models::{ArtistResult, PlaylistResult, Track};

pub const YT_CHANNEL_VIDEOS_PARAMS: &str = "EgZ2aWRlb3PyBgQKAjoA";
pub const YT_CHANNEL_PLAYLISTS_PARAMS: &str = "EglwbGF5bGlzdHPyBgQKAkIA";

#[derive(Debug, Clone)]
pub struct ChannelClassification {
    pub verification_tier: &'static str,
    pub channel_kind: &'static str,
    pub is_studio_or_label: bool,
    pub channel_type_label: &'static str,
    pub verified: bool,
}

pub struct ChannelBrowseBundle {
    pub name: Option<String>,
    pub handle: Option<String>,
    pub avatar: Option<String>,
    pub banner: Option<String>,
    pub subscribers: Option<String>,
    pub bio: Option<String>,
    pub verified: bool,
    pub is_official_artist: bool,
    #[allow(dead_code)]
    pub classification: ChannelClassification,
    pub tracks: Vec<Track>,
    pub videos: Vec<Track>,
    pub playlists: Vec<PlaylistResult>,
}

const STUDIO_CUES: &[&str] = &[
    "records",
    "recordings",
    "record label",
    "music group",
    "entertainment",
    "studio",
    "studios",
    "production",
    "productions",
    "vevo",
    "network",
    "distribution",
    "publishing",
    "media",
    "colors",
    "boiler room",
    "television",
];

const FAN_CUES: &[&str] = &[
    "fan",
    "fans",
    "fanpage",
    "lyrics",
    "paroles",
    "slowed",
    "reverb",
    "archive",
    "unofficial",
    "reupload",
    "clips",
    "highlights",
    "updates",
    "edits",
    "playlist",
    "playlists",
];

const PERSONA_MODIFIERS: &[&str] = &[
    "dj", "mc", "lil", "big", "young", "cheb", "cheba", "el", "mr", "dr", "ms", "sir", "king",
    "queen", "tv", "live", "hd", "home", "playz", "gaming", "clips", "fan", "fans", "remix",
    "vevo", "studio", "studios", "records", "official", "officiel",
];

pub fn classify_youtube_channel(
    raw_name: &str,
    handle: Option<&str>,
    bio: Option<&str>,
    is_official_artist: bool,
    is_verified: bool,
) -> ChannelClassification {
    let name_l = raw_name.to_lowercase();
    let is_topic = name_l.ends_with("- topic") || name_l.contains(" - topic");

    if is_official_artist {
        return ChannelClassification {
            verification_tier: "official_artist",
            channel_kind: "verified_artist",
            is_studio_or_label: false,
            channel_type_label: "Official Artist Channel",
            verified: true,
        };
    }

    if is_topic {
        return ChannelClassification {
            verification_tier: "topic_artist",
            channel_kind: "topic_artist",
            is_studio_or_label: false,
            channel_type_label: "Artist Topic Channel",
            verified: true,
        };
    }

    let combined = format!(
        "{} {} {}",
        raw_name.to_lowercase(),
        handle.unwrap_or("").to_lowercase(),
        bio.unwrap_or("").to_lowercase()
    );
    let has_fan_cue = FAN_CUES.iter().any(|kw| contains_word(&combined, kw));
    let has_studio_cue = STUDIO_CUES
        .iter()
        .any(|kw| combined.contains(kw) || contains_word(&combined, kw));

    if is_verified {
        let is_studio = has_studio_cue && !has_fan_cue;
        return ChannelClassification {
            verification_tier: "verified_channel",
            channel_kind: "verified_channel",
            is_studio_or_label: is_studio,
            channel_type_label: if is_studio {
                "Verified Studio / Label"
            } else {
                "Verified Channel"
            },
            verified: true,
        };
    }

    let is_studio = has_studio_cue && !has_fan_cue;
    ChannelClassification {
        verification_tier: "unofficial",
        channel_kind: "channel",
        is_studio_or_label: is_studio,
        channel_type_label: if has_fan_cue {
            "Fan / Unofficial Channel"
        } else if is_studio {
            "Studio / Media Channel"
        } else {
            "Unofficial / Community Channel"
        },
        verified: false,
    }
}

fn contains_word(haystack: &str, word: &str) -> bool {
    haystack
        .split(|c: char| !c.is_alphanumeric())
        .any(|tok| tok == word)
}

pub fn parse_subscriber_count(label: Option<&str>) -> u64 {
    let Some(raw) = label else {
        return 0;
    };
    let lower = raw.to_lowercase();
    let num_str: String = lower
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == ',' || c.is_whitespace())
        .filter(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let base: f64 = num_str.parse().unwrap_or(0.0);
    if base <= 0.0 {
        return 0;
    }
    let multiplier = if lower.contains('b') && !lower.starts_with('b') {
        1_000_000_000.0
    } else if lower.contains('m') {
        1_000_000.0
    } else if lower.contains('k') {
        1_000.0
    } else {
        1.0
    };
    (base * multiplier) as u64
}

pub fn normalize_channel_text(input: &str) -> String {
    input
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn name_similarity(a: &str, b: &str) -> f32 {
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

fn strip_channel_name_suffixes(norm_name: &str) -> String {
    let mut s = norm_name.trim().to_string();
    loop {
        let mut changed = false;
        for suffix in [" officiel", " official", " music", " vevo"] {
            if let Some(rest) = s.strip_suffix(suffix) {
                let r = rest.trim();
                if r.len() >= 2 {
                    s = r.to_string();
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
    s
}

/// Computes smart channel ranking score with strict persona disambiguation (`Khaled` vs `DJ Khaled`),
/// handle matching (`@ChebKhaledOfficielMusic`), verification tier weight, and subscriber authority.
pub fn score_channel_for_query(query: &str, ch: &ArtistResult) -> f32 {
    let q_trimmed = query.trim();
    let is_handle_query = q_trimmed.starts_with('@');
    let q_clean_raw = q_trimmed.trim_start_matches('@');
    let q_norm = normalize_channel_text(q_clean_raw);
    let name_norm = normalize_channel_text(&ch.name);
    let base_name_norm = strip_channel_name_suffixes(&name_norm);

    let mut score = name_similarity(&name_norm, &q_norm).max(name_similarity(&base_name_norm, &q_norm));

    if !q_norm.is_empty() && (name_norm == q_norm || base_name_norm == q_norm) {
        score += 0.65;
    }

    let subs = parse_subscriber_count(ch.subscriber_label.as_deref());
    let tier = ch
        .verification_tier
        .as_deref()
        .unwrap_or_else(|| match ch.channel_kind.as_str() {
            "verified_artist" => "official_artist",
            "topic_artist" => "topic_artist",
            "verified_channel" => "verified_channel",
            _ => "unofficial",
        });

    if let Some(handle) = ch.channel_handle.as_deref() {
        let h_norm = normalize_channel_text(handle.trim_start_matches('@'));
        let q_compact = q_norm.replace(' ', "");
        if !h_norm.is_empty() && (h_norm == q_compact || h_norm == q_norm) {
            if is_handle_query {
                score += 2.2;
            } else if tier != "unofficial" || subs >= 10_000 {
                score += 1.25;
            } else {
                score += 0.25;
            }
        } else if !q_compact.is_empty() && h_norm.contains(&q_compact) {
            score += if tier != "unofficial" || subs >= 10_000 { 0.45 } else { 0.10 };
        }
    }

    // Persona modifier penalty: prevent `DJ Khaled` or `Khaled Home` from hijacking `Khaled`
    let q_tokens: HashSet<&str> = q_norm.split_whitespace().collect();
    let c_tokens: HashSet<&str> = name_norm.split_whitespace().collect();
    let has_foreign_modifier = c_tokens.iter().any(|tok| {
        !q_tokens.contains(tok) && PERSONA_MODIFIERS.contains(tok)
    });
    if has_foreign_modifier && name_norm != q_norm {
        score -= 0.52;
    }

    let tier_boost = match tier {
        "official_artist" => 1.15,
        "verified_channel" => {
            if ch.is_studio_or_label.unwrap_or(false) {
                0.46
            } else {
                0.35
            }
        }
        "topic_artist" => 0.42,
        _ => {
            if !is_handle_query && subs < 1_000 {
                -0.35
            } else {
                0.0
            }
        }
    };
    score += tier_boost;

    if subs > 0 {
        score += ((subs as f32 + 10.0).log10() * 0.095).min(0.76);
    }

    score
}

pub fn merge_and_disambiguate_channels(
    query: &str,
    yt_channels: Vec<ArtistResult>,
    catalog_artists: &[(String, String, String)],
) -> Vec<ArtistResult> {
    let is_handle_query = query.trim().starts_with('@');
    let q_norm = normalize_channel_text(query.trim_start_matches('@'));
    let q_compact = q_norm.replace(' ', "");
    let q_tokens: Vec<&str> = q_norm.split_whitespace().filter(|t| t.len() >= 2).collect();
    let mut by_channel_id: HashMap<String, ArtistResult> = HashMap::new();

    for mut ch in yt_channels {
        let Some(cid) = ch.channel_id.clone() else {
            continue;
        };
        if ch.avatar.is_empty() {
            continue;
        }
        let name_norm = normalize_channel_text(&ch.name);
        let name_compact = name_norm.replace(' ', "");
        let sim = name_similarity(&name_norm, &q_norm);
        let handle_hit = ch
            .channel_handle
            .as_deref()
            .map(|h| {
                let h_norm = normalize_channel_text(h.trim_start_matches('@'));
                !h_norm.is_empty() && !q_compact.is_empty() && (h_norm.contains(&q_compact) || q_compact.contains(&h_norm))
            })
            .unwrap_or(false);
        let name_in_query = name_compact.len() >= 3 && q_compact.contains(&name_compact);
        let token_overlap = q_tokens.iter().any(|tok| contains_word(&name_norm, tok));

        if is_handle_query {
            if !handle_hit && !name_in_query && sim < 0.45 {
                continue;
            }
        } else if sim < 0.28 && !handle_hit && !token_overlap {
            continue;
        }

        // Enrich genre/itunesArtistId ONLY for official artist / topic accounts with exact normalized name equality
        let tier = ch
            .verification_tier
            .as_deref()
            .unwrap_or(ch.channel_kind.as_str());
        if tier == "official_artist" || tier == "verified_artist" || tier == "topic_artist" {
            if let Some((_, aid, genre)) = catalog_artists
                .iter()
                .find(|(cname, _, _)| normalize_channel_text(cname) == name_norm)
            {
                ch.genre = genre.clone();
                ch.itunes_artist_id = Some(aid.clone());
            }
        }

        ch.score = score_channel_for_query(query, &ch);

        by_channel_id
            .entry(cid)
            .and_modify(|existing| {
                if ch.score > existing.score {
                    *existing = ch.clone();
                }
            })
            .or_insert(ch);
    }

    // Collect verified official artist names so redundant empty `- Topic` duplicates don't crowd out real channels
    let verified_artist_names: HashSet<String> = by_channel_id
        .values()
        .filter(|a| a.channel_kind == "verified_artist")
        .map(|a| normalize_channel_text(&a.name))
        .collect();

    let mut ranked: Vec<ArtistResult> = by_channel_id
        .into_values()
        .filter(|a| {
            !(a.channel_kind == "topic_artist"
                && a.subscriber_label.is_none()
                && verified_artist_names.contains(&normalize_channel_text(&a.name)))
        })
        .collect();

    ranked.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    ranked.truncate(12);
    ranked
}

pub fn pick_best_exact_channel(name: &str, channels: &[ArtistResult]) -> Option<ArtistResult> {
    channels
        .iter()
        .max_by(|a, b| {
            let sa = score_channel_for_query(name, a);
            let sb = score_channel_for_query(name, b);
            sa.partial_cmp(&sb).unwrap_or(std::cmp::Ordering::Equal)
        })
        .cloned()
}

/// Strict zero-contamination ownership rule:
/// 1) Exact YouTube channelId match ALWAYS belongs.
/// 2) Tracks belonging to a DIFFERENT explicit non-Topic YouTube channel are REJECTED (eliminates DJ Khaled on Khaled & homonym leaks).
/// 3) Only for Official Artist / Topic channels, `- Topic` art tracks or exact-name VEVO channels with 100% exact normalized artist equality are accepted (ZERO startsWith/endsWith substring matching!).
pub fn strict_track_belongs_to_channel(
    track: &Track,
    target_channel_id: Option<&str>,
    norm_artist: &str,
    allow_topic_supplement: bool,
) -> bool {
    if let (Some(tc), Some(cid)) = (target_channel_id, track.channel_id.as_deref()) {
        if tc == cid {
            return true;
        }
        // Foreign channel upload: ONLY accept if topic supplementation is enabled AND this is an official auto-generated `- Topic` art track with exact artist equality
        if !allow_topic_supplement {
            return false;
        }
        let track_artist_norm = normalize_channel_text(&track.artist);
        if track.source_kind.as_deref() == Some("art_track") && track_artist_norm == norm_artist {
            return true;
        }
        let norm_compact = norm_artist.replace(' ', "");
        if !norm_compact.is_empty() && track_artist_norm == format!("{norm_compact}vevo") {
            return true;
        }
        return false;
    }

    if target_channel_id.is_some() {
        return false;
    }

    let track_artist_norm = normalize_channel_text(&track.artist);
    track_artist_norm == norm_artist
}

pub fn strict_channel_track_score(
    track: &Track,
    target_channel_id: Option<&str>,
    norm_artist: &str,
) -> f32 {
    let mut score = 0.0f32;
    if let (Some(tc), Some(cid)) = (target_channel_id, track.channel_id.as_deref()) {
        if tc == cid {
            score += 2.0;
        }
    }
    if normalize_channel_text(&track.artist) == norm_artist {
        score += 0.65;
    }
    if track.is_official {
        score += 0.3;
    }
    if track.source_kind.as_deref() == Some("art_track") {
        score += 0.25;
    }
    score
}

pub async fn browse_youtube_channel_deep(
    http: &Client,
    channel_id: &str,
) -> Option<ChannelBrowseBundle> {
    if !channel_id.starts_with("UC") || channel_id.len() < 12 {
        return None;
    }

    let (home_res, videos_res, playlists_res) = tokio::join!(
        post_browse(http, channel_id, None),
        post_browse(http, channel_id, Some(YT_CHANNEL_VIDEOS_PARAMS)),
        post_browse(http, channel_id, Some(YT_CHANNEL_PLAYLISTS_PARAMS)),
    );

    let root = home_res.or(videos_res.clone())?;
    let meta = root.pointer("/metadata/channelMetadataRenderer");

    let name = meta
        .and_then(|m| m.get("title"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string());
    let bio = meta
        .and_then(|m| m.get("description"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().chars().take(360).collect::<String>())
        .filter(|s| !s.is_empty());

    let meta_avatar = meta
        .and_then(|m| m.pointer("/avatar/thumbnails"))
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|v| v.as_str())
        .map(upgrade_yt_avatar);

    let c4 = root.pointer("/header/c4TabbedHeaderRenderer");
    let c4_banner = c4
        .and_then(|h| h.pointer("/banner/thumbnails"))
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|v| v.as_str())
        .map(normalize_https_url);

    let page_banner = root
        .pointer("/header/pageHeaderRenderer/content/pageHeaderViewModel/banner/imageBannerViewModel/image/sources")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|v| v.as_str())
        .map(normalize_https_url);

    let mut handle: Option<String> = None;
    let mut subscribers: Option<String> = None;
    if let Some(h) = c4
        .and_then(|c| c.pointer("/channelHandleText/runs/0/text"))
        .and_then(|v| v.as_str())
    {
        handle = Some(h.to_string());
    }
    if let Some(sub) = c4
        .and_then(|c| c.pointer("/subscriberCountText/simpleText"))
        .and_then(|v| v.as_str())
    {
        subscribers = Some(sub.to_string());
    }

    if let Some(rows) = root
        .pointer("/header/pageHeaderRenderer/content/pageHeaderViewModel/metadata/contentMetadataViewModel/metadataRows")
        .and_then(|v| v.as_array())
    {
        for row in rows {
            if let Some(parts) = row.get("metadataParts").and_then(|v| v.as_array()) {
                for part in parts {
                    if let Some(txt) = part.pointer("/text/content").and_then(|v| v.as_str()) {
                        if txt.starts_with('@') && handle.is_none() {
                            handle = Some(txt.to_string());
                        } else if txt.to_lowercase().contains("subscriber") && subscribers.is_none()
                        {
                            subscribers = Some(txt.to_string());
                        }
                    }
                }
            }
        }
    }

    let header_json_str = root
        .get("header")
        .map(|h| h.to_string())
        .unwrap_or_default();
    let is_official_artist = header_json_str.contains("OFFICIAL_ARTIST")
        || header_json_str.contains("VERIFIED_ARTIST")
        || header_json_str.contains("Official Artist")
        || header_json_str.contains("MUSIC_FILLED");
    let verified = is_official_artist
        || header_json_str.contains("VERIFIED")
        || header_json_str.contains("CHECK_CIRCLE_FILLED");

    let display_name = name.as_deref().unwrap_or("");
    let classification = classify_youtube_channel(
        display_name,
        handle.as_deref(),
        bio.as_deref(),
        is_official_artist,
        verified,
    );

    let mut videos_tab_tracks = Vec::new();
    let mut videos_tab_playlists = Vec::new();
    if let Some(vroot) = videos_res.as_ref() {
        collect_channel_items(
            vroot,
            channel_id,
            display_name,
            &classification,
            true,
            &mut videos_tab_tracks,
            &mut videos_tab_playlists,
        );
    }

    let mut home_tracks = Vec::new();
    let mut home_playlists = Vec::new();
    collect_channel_items(
        &root,
        channel_id,
        display_name,
        &classification,
        false,
        &mut home_tracks,
        &mut home_playlists,
    );

    let mut playlists_tab_items = Vec::new();
    let mut dummy_tracks = Vec::new();
    if let Some(proot) = playlists_res.as_ref() {
        collect_channel_items(
            proot,
            channel_id,
            display_name,
            &classification,
            true,
            &mut dummy_tracks,
            &mut playlists_tab_items,
        );
    }

    // Combine channel-owned uploads (Videos tab first, then verified Home tab items), deduplicating by video_id
    let mut seen_ids = HashSet::new();
    let mut tracks = Vec::new();
    let mut music_videos = Vec::new();

    for mut t in videos_tab_tracks.into_iter().chain(home_tracks.into_iter()) {
        if !seen_ids.insert(t.video_id.clone()) {
            continue;
        }
        t.channel_verified = Some(classification.verified);
        t.channel_kind = Some(classification.channel_kind.to_string());
        if classification.verified {
            t.is_official = true;
        }
        if t.category == "video" {
            music_videos.push(t.clone());
        }
        tracks.push(t);
        if tracks.len() >= 24 {
            break;
        }
    }

    let mut seen_pls = HashSet::new();
    let mut playlists = Vec::new();
    for pl in playlists_tab_items
        .into_iter()
        .chain(home_playlists.into_iter())
        .chain(videos_tab_playlists.into_iter())
    {
        if seen_pls.insert(pl.id.clone()) {
            playlists.push(pl);
            if playlists.len() >= 10 {
                break;
            }
        }
    }

    Some(ChannelBrowseBundle {
        name,
        handle,
        avatar: meta_avatar,
        banner: c4_banner.or(page_banner),
        subscribers,
        bio,
        verified: classification.verified,
        is_official_artist,
        classification,
        tracks,
        videos: music_videos,
        playlists,
    })
}

async fn post_browse(http: &Client, channel_id: &str, params: Option<&str>) -> Option<Value> {
    let mut payload = json!({
        "context": {
            "client": {
                "clientName": "WEB",
                "clientVersion": "2.20250101.00.00",
                "hl": "en",
                "gl": "US"
            }
        },
        "browseId": channel_id
    });
    if let Some(p) = params {
        payload["params"] = json!(p);
    }

    let resp = http
        .post("https://www.youtube.com/youtubei/v1/browse?prettyPrint=false")
        .timeout(Duration::from_millis(4800))
        .json(&payload)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json::<Value>().await.ok()
}

pub fn collect_channel_items(
    node: &Value,
    channel_id: &str,
    channel_name: &str,
    classification: &ChannelClassification,
    is_own_uploads_tab: bool,
    tracks: &mut Vec<Track>,
    playlists: &mut Vec<PlaylistResult>,
) {
    if tracks.len() >= 24 && playlists.len() >= 10 {
        return;
    }
    match node {
        Value::Object(map) => {
            if let Some(gv) = map
                .get("gridVideoRenderer")
                .or_else(|| map.get("videoRenderer"))
                .or_else(|| map.get("playlistVideoRenderer"))
                .or_else(|| map.get("compactVideoRenderer"))
            {
                if tracks.len() < 24 {
                    if let Some((mut t, _)) = parse_video_node(gv) {
                        let explicit_cid = t.channel_id.as_deref();
                        let belongs = match explicit_cid {
                            Some(cid) => cid == channel_id,
                            None => is_own_uploads_tab || normalize_channel_text(&t.artist) == normalize_channel_text(channel_name) || t.artist == "Unknown Artist",
                        };
                        if belongs {
                            if t.channel_id.is_none() {
                                t.channel_id = Some(channel_id.to_string());
                            }
                            if (t.artist == "Unknown Artist" || is_own_uploads_tab) && !channel_name.is_empty() {
                                t.artist = channel_name
                                    .trim_end_matches(" - Topic")
                                    .trim_end_matches(" - topic")
                                    .trim()
                                    .to_string();
                            }
                            t.channel_verified = Some(classification.verified);
                            t.channel_kind = Some(classification.channel_kind.to_string());
                            t.is_official = classification.verified;
                            tracks.push(t);
                        }
                    }
                }
            }
            if let Some(gp) = map
                .get("gridPlaylistRenderer")
                .or_else(|| map.get("playlistRenderer"))
            {
                if playlists.len() < 10 {
                    if let Some(pl) = parse_playlist_node(gp, channel_name) {
                        playlists.push(pl);
                    }
                }
            }
            if let Some(lockup) = map.get("lockupViewModel") {
                parse_lockup_node(
                    lockup,
                    channel_id,
                    channel_name,
                    classification,
                    is_own_uploads_tab,
                    tracks,
                    playlists,
                );
            }
            for v in map.values() {
                collect_channel_items(
                    v,
                    channel_id,
                    channel_name,
                    classification,
                    is_own_uploads_tab,
                    tracks,
                    playlists,
                );
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_channel_items(
                    v,
                    channel_id,
                    channel_name,
                    classification,
                    is_own_uploads_tab,
                    tracks,
                    playlists,
                );
            }
        }
        _ => {}
    }
}

fn parse_lockup_node(
    lockup: &Value,
    channel_id: &str,
    channel_name: &str,
    classification: &ChannelClassification,
    is_own_uploads_tab: bool,
    tracks: &mut Vec<Track>,
    playlists: &mut Vec<PlaylistResult>,
) {
    let Some(content_id) = lockup.get("contentId").and_then(|v| v.as_str()).map(str::trim) else {
        return;
    };
    if content_id.is_empty() {
        return;
    }
    let content_type = lockup
        .get("contentType")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let meta_vm = lockup.pointer("/metadata/lockupMetadataViewModel");
    let title = meta_vm
        .and_then(|m| m.pointer("/title/content"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    if title.is_empty() {
        return;
    }

    let mut explicit_uc_cid: Option<String> = None;
    let mut explicit_owner: Option<String> = None;
    if let Some(rows) = meta_vm
        .and_then(|m| m.pointer("/metadata/contentMetadataViewModel/metadataRows"))
        .and_then(|v| v.as_array())
    {
        for row in rows {
            for part in row
                .get("metadataParts")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten()
            {
                let txt = part
                    .pointer("/text/content")
                    .and_then(|v| v.as_str())
                    .map(str::trim);
                if let Some(cid) = part
                    .pointer("/text/commandRuns/0/onTap/innertubeCommand/browseEndpoint/browseId")
                    .and_then(|v| v.as_str())
                {
                    if cid.starts_with("UC") && explicit_uc_cid.is_none() {
                        explicit_uc_cid = Some(cid.to_string());
                        if let Some(t) = txt {
                            if !t.eq_ignore_ascii_case("playlist") {
                                explicit_owner = Some(t.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    let has_collection = lockup
        .pointer("/contentImage/collectionThumbnailViewModel")
        .is_some();
    let is_playlist = content_type == "LOCKUP_CONTENT_TYPE_PLAYLIST" || has_collection;
    let is_video = content_type == "LOCKUP_CONTENT_TYPE_VIDEO"
        || (!is_playlist && content_id.len() == 11);

    if is_playlist && playlists.len() < 10 {
        let belongs = explicit_uc_cid
            .as_deref()
            .map(|c| c == channel_id)
            .unwrap_or(true);
        if belongs {
            let primary_thumb = lockup.pointer("/contentImage/collectionThumbnailViewModel/primaryThumbnail/thumbnailViewModel");
            let cover = primary_thumb
                .and_then(|p| p.pointer("/image/sources"))
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.last())
                .and_then(|t| t.get("url"))
                .and_then(|v| v.as_str())
                .map(normalize_https_url)
                .unwrap_or_default();
            let count = primary_thumb
                .and_then(|p| p.get("overlays"))
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten()
                .find_map(|ov| {
                    ov.pointer("/thumbnailOverlayBadgeViewModel/thumbnailBadges/0/thumbnailBadgeViewModel/text")
                        .and_then(|v| v.as_str())
                })
                .and_then(|txt| {
                    txt.split_whitespace()
                        .find_map(|w| w.parse::<u32>().ok())
                })
                .unwrap_or(12);
            let curator = explicit_owner
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    if channel_name.is_empty() {
                        "YouTube Music".to_string()
                    } else {
                        channel_name.to_string()
                    }
                });
            let clean_id = content_id.strip_prefix("VL").unwrap_or(content_id);
            playlists.push(PlaylistResult {
                id: format!("pl-{clean_id}"),
                title: title.to_string(),
                curator: curator.clone(),
                cover,
                track_count: count,
                query: format!("{title} {curator} music"),
                palette: derive_palette(title, "search"),
            });
        }
    } else if is_video && tracks.len() < 24 {
        let belongs = match explicit_uc_cid.as_deref() {
            Some(cid) => cid == channel_id,
            None => is_own_uploads_tab || explicit_owner.is_none(),
        };
        if belongs {
            let thumb_vm = lockup.pointer("/contentImage/thumbnailViewModel");
            let dur_label = thumb_vm
                .and_then(|t| t.get("overlays"))
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten()
                .find_map(|ov| {
                    ov.pointer("/thumbnailBottomOverlayViewModel/badges/0/thumbnailBadgeViewModel/text")
                        .or_else(|| {
                            ov.pointer("/thumbnailOverlayBadgeViewModel/thumbnailBadges/0/thumbnailBadgeViewModel/text")
                        })
                        .and_then(|v| v.as_str())
                })
                .unwrap_or("3:30");
            let duration_sec = parse_duration_seconds(dur_label);
            if duration_sec > 0 && duration_sec <= 900 {
                let raw_thumb = thumb_vm
                    .and_then(|t| t.pointer("/image/sources"))
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.last())
                    .and_then(|s| s.get("url"))
                    .and_then(|v| v.as_str())
                    .map(normalize_https_url)
                    .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{content_id}/hqdefault.jpg"));
                let raw_artist = explicit_owner.as_deref().unwrap_or(channel_name);
                let clean_artist = raw_artist
                    .trim_end_matches(" - Topic")
                    .trim_end_matches(" - topic")
                    .trim()
                    .to_string();
                let title_l = title.to_lowercase();
                let is_mv = title_l.contains("official video")
                    || title_l.contains("official music video")
                    || title_l.contains("clip officiel")
                    || title_l.contains("video oficial")
                    || title_l.contains("videoclip oficial")
                    || title_l.contains("official visual")
                    || title_l.contains("music video");
                let source_kind = if classification.verified {
                    if classification.channel_kind == "topic_artist" {
                        "art_track"
                    } else {
                        "official_video"
                    }
                } else {
                    classify_video_source(title, &clean_artist)
                };

                tracks.push(Track {
                    id: content_id.to_string(),
                    video_id: content_id.to_string(),
                    title: title.to_string(),
                    artist: if clean_artist.is_empty() {
                        "Unknown Artist".to_string()
                    } else {
                        clean_artist
                    },
                    channel_id: Some(channel_id.to_string()),
                    album: None,
                    album_id: None,
                    release_kind: None,
                    release_year: None,
                    thumbnail: raw_thumb,
                    duration_sec,
                    duration_label: dur_label.to_string(),
                    category: if is_mv { "video" } else { "song" }.to_string(),
                    bpm: None,
                    is_official: classification.verified || source_kind != "unofficial_upload",
                    artwork_source: Some("fallback".to_string()),
                    is_square_art: Some(false),
                    source_kind: Some(source_kind.to_string()),
                    track_number: None,
                    explicit: None,
                    channel_verified: Some(classification.verified),
                    channel_kind: Some(classification.channel_kind.to_string()),
                    palette: derive_palette(content_id, "search"),
                });
            }
        }
    }
}

pub fn parse_video_node(v: &Value) -> Option<(Track, bool)> {
    let video_id = v.get("videoId")?.as_str()?;
    let title = v
        .pointer("/title/runs/0/text")
        .or_else(|| v.pointer("/title/simpleText"))
        .and_then(|s| s.as_str())?;
    let raw_artist = v
        .pointer("/ownerText/runs/0/text")
        .or_else(|| v.pointer("/shortBylineText/runs/0/text"))
        .and_then(|s| s.as_str())
        .unwrap_or("Unknown Artist");
    let channel_id = v
        .pointer("/ownerText/runs/0/navigationEndpoint/browseEndpoint/browseId")
        .or_else(|| v.pointer("/shortBylineText/runs/0/navigationEndpoint/browseEndpoint/browseId"))
        .and_then(|s| s.as_str())
        .map(|s| s.to_string());
    let dur_label = v
        .pointer("/lengthText/simpleText")
        .or_else(|| v.pointer("/thumbnailOverlays/0/thumbnailOverlayTimeStatusRenderer/text/simpleText"))
        .and_then(|s| s.as_str())
        .unwrap_or("3:30");

    let duration_sec = parse_duration_seconds(dur_label);
    if duration_sec == 0 || duration_sec > 900 {
        return None;
    }

    let source_kind = classify_video_source(title, raw_artist);
    let is_official = source_kind != "unofficial_upload";
    let title_l = title.to_lowercase();
    let is_mv = title_l.contains("official video")
        || title_l.contains("official music video")
        || title_l.contains("clip officiel")
        || title_l.contains("video oficial")
        || title_l.contains("videoclip oficial")
        || title_l.contains("official visual")
        || title_l.contains("music video");

    let clean_artist = raw_artist
        .trim_end_matches(" - Topic")
        .trim_end_matches(" - topic")
        .trim()
        .to_string();

    let track = Track {
        id: video_id.to_string(),
        video_id: video_id.to_string(),
        title: title.to_string(),
        artist: clean_artist,
        channel_id,
        album: None,
        album_id: None,
        release_kind: None,
        release_year: None,
        thumbnail: format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"),
        duration_sec,
        duration_label: dur_label.to_string(),
        category: if is_mv { "video" } else { "song" }.to_string(),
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
    };
    Some((track, is_mv))
}

pub fn parse_playlist_node(pl: &Value, fallback_curator: &str) -> Option<PlaylistResult> {
    let playlist_id = pl.get("playlistId")?.as_str()?;
    let title = pl
        .pointer("/title/simpleText")
        .or_else(|| pl.pointer("/title/runs/0/text"))
        .and_then(|v| v.as_str())?
        .trim();
    if title.is_empty() {
        return None;
    }
    let curator = pl
        .pointer("/shortBylineText/runs/0/text")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(if fallback_curator.is_empty() {
            "YouTube Music"
        } else {
            fallback_curator
        });
    let cover = pl
        .pointer("/thumbnails/0/thumbnails")
        .or_else(|| pl.pointer("/thumbnail/thumbnails"))
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|v| v.as_str())
        .map(normalize_https_url)
        .unwrap_or_default();
    let count = pl
        .get("videoCount")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(12);

    Some(PlaylistResult {
        id: format!("pl-{playlist_id}"),
        title: title.to_string(),
        curator: curator.to_string(),
        cover,
        track_count: count,
        query: format!("{title} {curator} music"),
        palette: derive_palette(title, "search"),
    })
}

pub fn normalize_https_url(url: &str) -> String {
    if url.starts_with("//") {
        format!("https:{url}")
    } else {
        url.to_string()
    }
}

pub fn upgrade_yt_avatar(raw: &str) -> String {
    let url = normalize_https_url(raw);
    if url.contains("yt3.googleusercontent.com") || url.contains("yt3.ggpht.com") {
        if let Some(eq_idx) = url.rfind('=') {
            return format!("{}=s800-c-k-c0x00ffffff-no-rj", &url[..eq_idx]);
        }
    }
    url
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

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_track(artist: &str, cid: &str, source_kind: &str) -> Track {
        Track {
            id: "v1".into(),
            video_id: "v1".into(),
            title: "Song".into(),
            artist: artist.into(),
            channel_id: Some(cid.into()),
            album: None,
            album_id: None,
            release_kind: None,
            release_year: None,
            thumbnail: String::new(),
            duration_sec: 180,
            duration_label: "3:00".into(),
            category: "song".into(),
            bpm: None,
            is_official: true,
            artwork_source: None,
            is_square_art: None,
            source_kind: Some(source_kind.into()),
            track_number: None,
            explicit: None,
            channel_verified: None,
            channel_kind: None,
            palette: derive_palette("v1", "search"),
        }
    }

    #[test]
    fn blocks_dj_khaled_from_cheb_khaled() {
        let dj_track = sample_track("DJ Khaled", "UC0Kgvj5t_c9EMWpEDWJuR1Q", "official_video");
        assert!(!strict_track_belongs_to_channel(
            &dj_track,
            Some("UCCcdzVT1LwAdD7pozFar8TA"),
            "khaled",
            true
        ));
    }

    #[test]
    fn blocks_homonym_channel_contamination() {
        let cheb_track = sample_track("Khaled", "UCCcdzVT1LwAdD7pozFar8TA", "official_video");
        assert!(!strict_track_belongs_to_channel(
            &cheb_track,
            Some("UCijVRonlrvpMxicEWNB_SGQ"),
            "khaled",
            false
        ));
    }

    #[test]
    fn classifies_official_vs_studio_vs_fan() {
        let oac = classify_youtube_channel("Khaled", Some("@ChebKhaledOfficielMusic"), None, true, true);
        assert_eq!(oac.verification_tier, "official_artist");

        let studio = classify_youtube_channel("Rotana Studios", Some("@Rotana"), None, false, true);
        assert_eq!(studio.verification_tier, "verified_channel");
        assert!(studio.is_studio_or_label);

        let fan = classify_youtube_channel("Khaled Fan Clips", None, None, false, false);
        assert_eq!(fan.verification_tier, "unofficial");
        assert_eq!(fan.channel_type_label, "Fan / Unofficial Channel");
    }
}
