# A7 Music — Ecosystem Architecture & Shared Schema Contract

This project (**A7 Music Web** — `https://music.a7guide.click/`) is completely **separated** from the mobile application project (**A7 Music Mobile** for iPhone & Android) following the **Apple Music dual-surface architecture**:

- **Mobile Project (`A7-MUSIC` — React Native / Expo):** Owns native iOS & Android apps, native audio engines, offline downloads, and `firestore.rules`.
- **Web Project (`a7-music-web` — Angular 21 + Express SSR / Rust Axum):** Owns the public website (`/`), the browser **Web Player** (`/listen`), legal pages (`/privacy`, `/terms`), the mobile OAuth redirect bridge (`/auth-bridge.html`), and web music APIs (`/api/music/*`).

Neither project imports code from the other. Instead, they connect seamlessly in production through **one shared Firebase identity and Cloud Firestore schema**.

---

## 1. Shared Firebase Identity & Domain

Both Mobile and Web connect to the exact same Firebase project:

| Setting | Value |
|---|---|
| Firebase Project ID | `a7-music-app-dz` |
| Custom Domain / Auth Domain | `music.a7guide.click` |
| Storage Bucket | `a7-music-app-dz.firebasestorage.app` |
| Web App ID | `1:311336299532:web:87de6d86f7bb0c755a1229` |
| Mobile OAuth Bridge URL | `https://music.a7guide.click/auth-bridge.html` |
| Privacy Policy URL | `https://music.a7guide.click/privacy` |
| Terms of Service URL | `https://music.a7guide.click/terms` |

> **Critical rule for Web deploys:** Always keep `public/auth-bridge.html` intact and served at `/auth-bridge.html`. The iOS/Android mobile app relies on it for Google Sign-In OAuth redirects.

---

## 2. Shared Cloud Firestore Data Schema (Mobile ⇄ Web Sync)

Enforced by owner-only security rules (`request.auth != null && request.auth.uid == userId`) in `a7-music-app-dz`. When adding Firebase Auth + Cloud Sync to `/listen` on the web, read/write these exact paths and field names so the user gets **one unified account & library** across iPhone, Android, and Browser:

### `usernames/{username}`
- `uid`: `string` (`== request.auth.uid`, immutable)
- `email`: `string`
- `createdAt`: `timestamp | ISO-8601 string` (immutable)

### `users/{userId}`
- `id`: `string` (`== request.auth.uid`)
- `email`: `string`
- `full_name`: `string`
- `username`: `string`
- `bio`: `string`
- `phone_number`: `string`
- `avatar_url`: `string` (`https://...` or `""`)
- `total_listening_seconds`: `number` (`0..1000000000`)
- `created_at`: `timestamp | ISO-8601 string` (immutable)
- `updated_at`: `timestamp | ISO-8601 string`

### `users/{userId}/liked_songs/{videoId}`
- `videoId`: `string` (required, must match doc ID, max 128 chars)
- `title`: `string` (required, max 300 chars)
- `artist`: `string` (optional, max 200 chars)
- `thumbnail`: `string` (optional, valid http/https URL or `""`)
- `duration`: `number` (ms `0..86400000`) or `string` (max 20 chars)
- `likedAt`: `timestamp | ISO-8601 string`

### `users/{userId}/playlists/{playlistId}`
- `name`: `string` (required, 1..100 chars)
- `description`: `string` (optional, max 1000 chars)
- `cover`: `string` (optional, valid http/https URL or `""`)
- `tracks`: `list` (optional, <= 200 items)
- `createdAt`: `timestamp | ISO-8601 string` (immutable)
- `updatedAt`: `timestamp | ISO-8601 string`
- Optional subcollection: `users/{userId}/playlists/{playlistId}/tracks/{trackId}` (`videoId`, `title`, `artist`, `thumbnail`, `duration`, `addedAt`, `order`)

### `users/{userId}/favorite_artists/{artistKey}`
- `artistKey`: lowercased alphanumeric with `_` (e.g., `name.toLowerCase().replace(/[^a-z0-9]/g, '_')`)
- `name`: `string` (required, 1..200 chars)
- `avatar`: `string` (optional URL)
- `channelId`: `string` (optional, max 128 chars)
- `addedAt`: `timestamp | ISO-8601 string`

### `users/{userId}/music_dna/{docId}`
- `telemetry`: `map | list` (<= 500 entries)
- `top_artist_ids`: `list` (<= 20 items)
- `top_track_ids`: `list` (<= 50 items)
- `updated_at`: `timestamp | ISO-8601 string`

### `users/{userId}/downloaded_catalog/{videoId}` *(Mobile offline catalog — read-only reference on Web)*
- `videoId`, `title`, `artist`, `album`, `thumbnail`, `duration`, `downloadedAt`

---

## 3. Separate Backend Engines

- **Mobile App:** Runs its own native YouTube Music / audio extraction & offline playback engines on iOS & Android.
- **Web Player (`/listen`):** Calls `/api/music/*` served by either:
  1. **Express SSR server (`src/server.ts`)** — full compatibility including `/api/music/img` CORS artwork proxy.
  2. **Rust Axum engine (`rust-engine/`)** — high-concurrency backend behind `RUST_ENGINE_URL` (requires adding `/api/music/img` if used directly without Express).

---

## 4. Future Cross-Platform Roadmap

1. **Web Login & Live Library Sync:** Add Firebase Web SDK (`firebase/auth` + `firebase/firestore`) to `/listen` so Guest Mode upgrades seamlessly to the user's real A7 Music account (syncing `liked_songs`, `playlists`, `favorite_artists`, and `music_dna`).
2. **Universal Links & App Links:** Add `public/.well-known/apple-app-site-association` (iOS) and `public/.well-known/assetlinks.json` (Android) so opening `music.a7guide.click/listen?track=...` on a phone can hand off directly into the A7 Music mobile app.
3. **Unified Design Language:** Keep Liquid Glass aesthetics, cover-reactive atmospheric palettes, and brand identity synchronized across both platforms.

---

## 5. Playback Architecture v2 & Unified Stream Schema (`Rust` ⇄ `Cloudflare Edge` ⇄ `Web Player`)

Both **`rust-engine` v2.0** (`rust-engine/src/stream_engine.rs`) and **Cloudflare Workers Edge** (`src/music-api-core.ts`) expose the exact same v2 stream contract (`GET /api/music/stream?videoId=...&title=...&artist=...&durationSec=...`):

```json
{
  "schemaVersion": "2.0",
  "videoId": "sLfqapBIqME",
  "engine": "a7-rust-axum/2.0",
  "mode": "hls_audio",
  "source": "direct-cdn",
  "streamUrl": "https://...",
  "mimeType": "application/vnd.apple.mpegurl",
  "qualityLabel": "HQ AAC Stream",
  "durationSec": 177,
  "backgroundCapable": true,
  "expiresAtMs": 1765000000000,
  "cached": false,
  "latencyMs": 420
}
```

### Multi-User Stability & Zero-Drop Guarantees
- **0 MB Server Audio Bandwidth:** Servers return only the ~600-byte JSON manifest; audio streams directly from global CDNs (`ACAO: *`) to the listener's `<audio>` element.
- **Request Coalescing & Edge Caching:** 200 concurrent listeners playing the same song execute 1 single upstream lookup (in-flight `broadcast` coalescing in Rust + `caches.default` on Cloudflare Edge).
- **Circuit Breaker & Memory Reaper (Rust):** 4 consecutive upstream errors trip a 60s circuit breaker (instant `youtube_fallback` in 0ms); a 120s background reaper evicts expired entries across search, stream, image, and per-IP rate-limit tables so RAM stays flat.
- **Persistent Root Playback & Background Continuity:** `<audio>` and YouTube dock live at the root `App` shell (music never stops across `Overview`, `Privacy`, `Terms`, `/listen`), paired with lazy `hls.js`, next-track stream prefetching, full OS Media Session API, and installable PWA `manifest.webmanifest`.
