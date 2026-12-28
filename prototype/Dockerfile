FROM rust:1.93-bookworm AS rust-builder
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
RUN cargo build --release -p playbook-server -p playbook-helper

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173
WORKDIR /app
COPY --from=rust-builder /build/target/release/playbook-server /usr/local/bin/playbook-server
COPY --from=rust-builder /build/target/release/playbook-helper /usr/local/bin/playbook-helper
COPY dist ./dist
RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin playbook \
 && mkdir -p /app/data \
 && chown -R 1000:1000 /app
USER 1000:1000
EXPOSE 4173 9091
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=3s CMD curl -fsS http://127.0.0.1:4173/api/health >/dev/null || exit 1
CMD ["playbook-server"]
