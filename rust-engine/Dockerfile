# syntax=docker/dockerfile:1
FROM rust:1.85-slim AS builder
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock* ./
COPY src ./src
RUN cargo build --release

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg curl python3 \
    && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp \
    && rm -rf /var/lib/apt/lists/*
RUN useradd -r -s /bin/false a7user
WORKDIR /app
COPY --from=builder /app/target/release/a7-music-engine /app/a7-music-engine
USER a7user
ENV PORT=8080
ENV RUST_LOG=info
EXPOSE 8080
CMD ["/app/a7-music-engine"]
