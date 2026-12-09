use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::Response;
use dashmap::DashMap;
use reqwest::Client;

const MAX_IMG_CACHE_ITEMS: usize = 160;
const MAX_IMG_CACHE_BYTES: usize = 16 * 1024 * 1024;
const IMG_CACHE_TTL: Duration = Duration::from_secs(6 * 3600);
const MAX_SINGLE_IMG_BYTES: usize = 2 * 1024 * 1024;

const ALLOWED_HOSTS: &[&str] = &[
    "yt3.googleusercontent.com",
    "yt3.ggpht.com",
    "lh3.googleusercontent.com",
    "i.ytimg.com",
    "is1-ssl.mzstatic.com",
    "is2-ssl.mzstatic.com",
    "is3-ssl.mzstatic.com",
    "is4-ssl.mzstatic.com",
    "is5-ssl.mzstatic.com",
    "cdn-images.dzcdn.net",
    "e-cdns-images.dzcdn.net",
    "e-cdn-images.dzcdn.net",
];

#[derive(Clone)]
struct CachedImg {
    bytes: Vec<u8>,
    content_type: String,
    etag: String,
    ts: Instant,
}

pub struct ImgProxy {
    http: Client,
    cache: DashMap<String, CachedImg>,
    total_bytes: AtomicUsize,
}

impl ImgProxy {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            cache: DashMap::with_capacity(64),
            total_bytes: AtomicUsize::new(0),
        }
    }

    pub fn cached_bytes(&self) -> usize {
        self.total_bytes.load(Ordering::Relaxed)
    }

    pub fn evict_expired(&self) {
        let mut removed_bytes = 0usize;
        self.cache.retain(|_, v| {
            let keep = v.ts.elapsed() < IMG_CACHE_TTL;
            if !keep {
                removed_bytes += v.bytes.len();
            }
            keep
        });
        if removed_bytes > 0 {
            self.total_bytes.fetch_sub(
                removed_bytes.min(self.total_bytes.load(Ordering::Relaxed)),
                Ordering::Relaxed,
            );
        }
    }

    pub async fn fetch_image(
        &self,
        raw_url: &str,
        color_mode: bool,
        if_none_match: Option<&str>,
    ) -> Response {
        let trimmed = raw_url.trim();
        if trimmed.is_empty() || !trimmed.starts_with("https://") {
            return empty_status(StatusCode::BAD_REQUEST);
        }

        let Some(host) = extract_https_host(trimmed) else {
            return empty_status(StatusCode::BAD_REQUEST);
        };
        if !ALLOWED_HOSTS.contains(&host) {
            return empty_status(StatusCode::FORBIDDEN);
        }

        let fetch_url = if color_mode {
            downscale_for_color(trimmed, host)
        } else {
            trimmed.to_string()
        };

        if let Some(entry) = self.cache.get(&fetch_url) {
            if entry.ts.elapsed() < IMG_CACHE_TTL {
                if if_none_match == Some(entry.etag.as_str()) {
                    return Response::builder()
                        .status(StatusCode::NOT_MODIFIED)
                        .header(header::ETAG, &entry.etag)
                        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                        .header(
                            header::CACHE_CONTROL,
                            "public, max-age=86400, s-maxage=604800, immutable",
                        )
                        .body(Body::empty())
                        .unwrap();
                }
                return build_img_response(&entry.bytes, &entry.content_type, &entry.etag);
            }
        }

        let mut upstream = self
            .http
            .get(&fetch_url)
            .header(header::ACCEPT, "image/*")
            .timeout(Duration::from_millis(3500))
            .send()
            .await;

        let ok_resp = match upstream {
            Ok(r) if r.status().is_success() => r,
            _ if color_mode && fetch_url != trimmed => {
                upstream = self
                    .http
                    .get(trimmed)
                    .header(header::ACCEPT, "image/*")
                    .timeout(Duration::from_millis(3500))
                    .send()
                    .await;
                match upstream {
                    Ok(r) if r.status().is_success() => r,
                    _ => return empty_status(StatusCode::BAD_GATEWAY),
                }
            }
            _ => return empty_status(StatusCode::BAD_GATEWAY),
        };

        let ct = ok_resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        if !ct.starts_with("image/") {
            return empty_status(StatusCode::UNSUPPORTED_MEDIA_TYPE);
        }

        let Ok(bytes) = ok_resp.bytes().await else {
            return empty_status(StatusCode::BAD_GATEWAY);
        };
        if bytes.len() > MAX_SINGLE_IMG_BYTES {
            return empty_status(StatusCode::PAYLOAD_TOO_LARGE);
        }

        let raw_vec = bytes.to_vec();
        let prefix: String = raw_vec
            .iter()
            .take(12)
            .map(|b| format!("{b:02x}"))
            .collect();
        let etag = format!("W/\"{:x}-{prefix}\"", raw_vec.len());

        self.put_cache(
            fetch_url,
            CachedImg {
                bytes: raw_vec.clone(),
                content_type: ct.clone(),
                etag: etag.clone(),
                ts: Instant::now(),
            },
        );

        build_img_response(&raw_vec, &ct, &etag)
    }

    fn put_cache(&self, key: String, item: CachedImg) {
        let len = item.bytes.len();
        if self.cache.len() >= MAX_IMG_CACHE_ITEMS
            || self.total_bytes.load(Ordering::Relaxed) + len > MAX_IMG_CACHE_BYTES
        {
            self.evict_expired();
            while self.cache.len() >= MAX_IMG_CACHE_ITEMS
                || (self.total_bytes.load(Ordering::Relaxed) + len > MAX_IMG_CACHE_BYTES
                    && !self.cache.is_empty())
            {
                let oldest = self
                    .cache
                    .iter()
                    .min_by_key(|e| e.value().ts)
                    .map(|e| e.key().clone());
                let Some(old_k) = oldest else { break };
                if let Some((_, removed)) = self.cache.remove(&old_k) {
                    self.total_bytes.fetch_sub(
                        removed.bytes.len().min(self.total_bytes.load(Ordering::Relaxed)),
                        Ordering::Relaxed,
                    );
                }
            }
        }
        if let Some(prev) = self.cache.insert(key, item) {
            self.total_bytes.fetch_sub(
                prev.bytes.len().min(self.total_bytes.load(Ordering::Relaxed)),
                Ordering::Relaxed,
            );
        }
        self.total_bytes.fetch_add(len, Ordering::Relaxed);
    }
}

fn extract_https_host(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://")?;
    let host_port = rest.split('/').next()?;
    let host = host_port.split(':').next()?;
    if host.is_empty() {
        None
    } else {
        Some(host)
    }
}

fn downscale_for_color(url: &str, host: &str) -> String {
    if host.ends_with("mzstatic.com") {
        if let Some(idx) = url.rfind('/') {
            let file = &url[idx + 1..];
            if file.contains("bb.") {
                if let Some(dot) = file.rfind('.') {
                    return format!("{}/100x100bb{}", &url[..idx], &file[dot..]);
                }
            }
        }
        return url.to_string();
    }
    if host.ends_with("dzcdn.net") {
        for size in ["/1000x1000-", "/500x500-"] {
            if url.contains(size) {
                return url.replace(size, "/250x250-");
            }
        }
        return url.to_string();
    }
    if host == "i.ytimg.com" {
        for suffix in [
            "/maxresdefault.jpg",
            "/hq720.jpg",
            "/sddefault.jpg",
            "/hqdefault.jpg",
        ] {
            if let Some(pos) = url.find(suffix) {
                return format!("{}/mqdefault.jpg", &url[..pos]);
            }
        }
    }
    url.to_string()
}

fn build_img_response(bytes: &[u8], content_type: &str, etag: &str) -> Response {
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::CACHE_CONTROL,
            "public, max-age=86400, s-maxage=604800, immutable",
        );
    if let Ok(hv) = HeaderValue::from_str(content_type) {
        builder = builder.header(header::CONTENT_TYPE, hv);
    }
    if let Ok(hv) = HeaderValue::from_str(etag) {
        builder = builder.header(header::ETAG, hv);
    }
    builder.body(Body::from(bytes.to_vec())).unwrap()
}

fn empty_status(code: StatusCode) -> Response {
    Response::builder().status(code).body(Body::empty()).unwrap()
}
