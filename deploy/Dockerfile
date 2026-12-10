# syntax=docker/dockerfile:1
FROM rust:1.97.1-slim-bookworm AS build
WORKDIR /build
ENV CARGO_BUILD_JOBS=1
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY sdks/rust ./sdks/rust
RUN --mount=type=cache,target=/build/target --mount=type=cache,target=/usr/local/cargo/registry cargo build --release --locked --workspace && arch=$(rustc -vV | sed -n "s/^host: //p") && cargo rustc --release --locked -p agentsandbox-guest --target "$arch" -- -Ctarget-feature=+crt-static && mkdir /out && cp target/release/agentsandbox-server target/release/agentsandbox-runner "target/$arch/release/agentsandbox-guest" /out/
FROM debian:bookworm-slim AS server
COPY --from=build /out/agentsandbox-server /usr/local/bin/
COPY web /opt/agentsandbox/web
ENV ASB_WEB_DIR=/opt/agentsandbox/web ASB_BIND=0.0.0.0:8080
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/agentsandbox-server"]
FROM debian:bookworm-slim AS guest
COPY --from=build /out/agentsandbox-guest /usr/local/bin/
ENTRYPOINT ["/usr/local/bin/agentsandbox-guest"]
FROM debian:bookworm-slim AS runner
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssh-client && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/agentsandbox-runner /out/agentsandbox-guest /usr/local/bin/
ENTRYPOINT ["/usr/local/bin/agentsandbox-runner"]
