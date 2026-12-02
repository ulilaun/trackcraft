# TrackCraft-Backend für die Docker-Plattform (RFC-0005), linux/amd64 und linux/arm64 (Release baut beide nativ).
# Build-Kontext: Repository-Wurzel.
FROM rust:1-bookworm AS build
ARG TRACKCRAFT_VERSION=""
ARG TRACKCRAFT_COMMIT=""
ENV TRACKCRAFT_VERSION=${TRACKCRAFT_VERSION} TRACKCRAFT_COMMIT=${TRACKCRAFT_COMMIT}
WORKDIR /src
COPY backend/ ./
RUN cargo build --release --locked && strip target/release/trackcraft

FROM debian:bookworm-slim
# Kein root (RFC-0011); Datenordner gehören dem Benutzer 10001.
RUN useradd --system --uid 10001 --no-create-home trackcraft \
    && mkdir -p /data /config /backup-target \
    && chown 10001:10001 /data /backup-target
COPY --from=build /src/target/release/trackcraft /usr/local/bin/trackcraft
USER 10001
# Betriebsart „container“ in GET /system
ENV TRACKCRAFT_CONTAINER=1
EXPOSE 8080
VOLUME ["/data"]
ENTRYPOINT ["/usr/local/bin/trackcraft"]
