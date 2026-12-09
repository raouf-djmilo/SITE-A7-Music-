# A7 Music — Rust Engine (`a7-music-engine`)

High-performance Rust (`Axum` + `Tokio` + `Reqwest` + `DashMap`) backend engine for the **A7 Music Web Player** (`https://music.a7guide.click/listen`).

## Endpoints
- `GET /api/music/health` — Engine health & cache telemetry
- `GET /api/music/home` — Editorial spotlights, Quick Picks, shelves, and Radio stations
- `GET /api/music/search?q=<query>&limit=16` — Live InnerTube music search with 10-minute DashMap TTL cache
- `GET /api/music/radio?seed=<title>&mood=<mood>` — Continuous adaptive radio mix
- `GET /api/music/palette?id=<videoId>&category=<cat>` — Rust port of `atmosphericColorEngine`

## Run Locally
```bash
cd rust-engine
cargo run --release
# Listens on http://0.0.0.0:8080
```

## Deploy on VPS (Docker)
```bash
cd rust-engine
docker build -t a7-music-rust-engine .
docker run -d --name a7-music-engine -p 8080:8080 --restart unless-stopped a7-music-rust-engine
```

Then set `RUST_ENGINE_URL="https://api.music.a7guide.click"` (or your VPS URL) in your environment so the web server proxies all `/api/music/*` requests straight to Rust.
