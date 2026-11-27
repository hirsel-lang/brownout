# syntax=docker/dockerfile:1.7
#
# Brownout: massively multiplayer 3D Robot Wars built in pure Hirsel.
#
# Default build downloads the pinned Hirsel release (Linux x86_64) and verifies SHA-256.
# To build with a local Hirsel toolchain instead:
#   docker build --build-context hirsel-toolchain=$HOME/.hirsel/current -t brownout .
#   flyctl deploy --build-context hirsel-toolchain=$HOME/.hirsel/current

ARG HIRSEL_VERSION=0.3.3-pre

# ---- The Hirsel toolchain, from its GitHub release -------------------------------------
FROM debian:bookworm-slim AS toolchain-download
ARG HIRSEL_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /download
RUN set -eu; \
    base="https://github.com/SamGalanakis/hirsel/releases/download/v${HIRSEL_VERSION}"; \
    archive="hirsel-v${HIRSEL_VERSION}-x86_64-unknown-linux-gnu.tar.gz"; \
    curl --proto '=https' --tlsv1.2 --retry 3 -fsSLO "$base/SHA256SUMS"; \
    curl --proto '=https' --tlsv1.2 --retry 3 -fsSLO "$base/$archive"; \
    grep " $archive\$" SHA256SUMS | sha256sum -c -; \
    mkdir -p /opt/hirsel; \
    tar -xzf "$archive" -C /opt/hirsel; \
    test -x /opt/hirsel/hirsel

# Replaced wholesale by `--build-context hirsel-toolchain=DIR`.
FROM scratch AS hirsel-toolchain
COPY --from=toolchain-download /opt/hirsel/ /

# ---- Build the Brownout server executable ----------------------------------------------
FROM debian:bookworm-slim AS builder
RUN apt-get update && apt-get install -y --no-install-recommends libc6-dev \
    && rm -rf /var/lib/apt/lists/*
COPY --from=hirsel-toolchain / /opt/hirsel/
ENV PATH=/opt/hirsel:$PATH
WORKDIR /work
COPY hirsel.toml hirsel.lock ./
COPY botapi/ botapi/
COPY bots/ bots/
COPY src/ src/
RUN hirsel build --release \
      --limit 536870912 \
      --grant "Net=Listen 0.0.0.0/0 1-65535" \
      --grant Clock \
      --grant Tasks \
      --grant Stdout \
      --dir . \
      -o /out/brownout

# ---- Runtime: native Hirsel executable + static 3D web client --------------------------
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=builder /out/brownout ./brownout
COPY web/ ./web/
COPY botapi/ ./botapi/
COPY bots/ ./bots/
USER nobody
EXPOSE 8080
CMD ["/app/brownout", "--listen", "0.0.0.0:8080"]
