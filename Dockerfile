# syntax=docker/dockerfile:1
FROM ubuntu:24.04 AS build
RUN apt-get update && apt-get install -y --no-install-recommends libc6-dev \
    && rm -rf /var/lib/apt/lists/*
COPY --from=hirsel-toolchain / /opt/hirsel/
WORKDIR /src
COPY hirsel.hcfg hirsel.lock ./
COPY src src
COPY arena arena
COPY lobby lobby
COPY directory directory
COPY bots bots
COPY botapi botapi
RUN /opt/hirsel/hirsel build lobby --locked -o /tmp/lobby-place && \
    /opt/hirsel/hirsel build arena --locked -o /tmp/arena-place

FROM ubuntu:24.04
WORKDIR /app
COPY --from=build /tmp/lobby-place /usr/local/bin/lobby-place
COPY --from=build /tmp/arena-place /usr/local/bin/arena-place
COPY --chown=nobody:nogroup web web
COPY --chown=nobody:nogroup bots bots
COPY --chown=nobody:nogroup botapi botapi
COPY --chown=nobody:nogroup arena.hcfg .
USER nobody
CMD ["lobby-place"]
