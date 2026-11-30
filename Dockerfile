# syntax=docker/dockerfile:1
FROM ubuntu:24.04 AS build
COPY --from=hirsel-toolchain / /opt/hirsel/
WORKDIR /src
COPY hirsel.hcfg hirsel.lock ./
COPY src src
COPY arena arena
COPY lobby lobby
COPY directory directory
COPY workshop workshop
COPY ecu ecu
COPY tools/workshop-closure tools/workshop-closure
COPY bots bots
COPY botapi botapi
RUN HIRSEL=/opt/hirsel/hirsel tools/workshop-closure && \
    /opt/hirsel/hirsel build workshop --locked -o /tmp/workshop-place && \
    /opt/hirsel/hirsel build lobby --locked -o /tmp/lobby-place && \
    /opt/hirsel/hirsel build arena --locked -o /tmp/arena-place && \
    /opt/hirsel/hirsel sdk ts arena --locked -o /tmp/sdk/arena && \
    /opt/hirsel/hirsel sdk ts lobby --locked -o /tmp/sdk/lobby

FROM ubuntu:24.04
WORKDIR /app
COPY --from=hirsel-toolchain / /opt/hirsel/
COPY --from=build /tmp/workshop-place /usr/local/bin/workshop-place
COPY --from=build /src/workshop/closure workshop/closure
COPY README.md .
COPY --from=build /tmp/lobby-place /usr/local/bin/lobby-place
COPY --from=build /tmp/arena-place /usr/local/bin/arena-place
COPY --chown=nobody:nogroup web web
COPY --from=build --chown=nobody:nogroup /tmp/sdk sdk
COPY --chown=nobody:nogroup bots bots
COPY --chown=nobody:nogroup botapi botapi
COPY --chown=nobody:nogroup arena.hcfg browser.hcfg .
USER nobody
CMD ["lobby-place"]
