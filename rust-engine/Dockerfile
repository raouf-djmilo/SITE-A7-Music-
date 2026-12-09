# Multi-stage production Dockerfile for A7 Music Rust Engine
FROM rust:1.83-slim AS builder

WORKDIR /app
COPY Cargo.toml ./
COPY src ./src

RUN cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=builder /app/target/release/a7-music-engine /usr/local/bin/a7-music-engine

ENV PORT=8080
ENV RUST_LOG=info
EXPOSE 8080

CMD ["a7-music-engine"]
