FROM scratch AS minimal
COPY --from=runtime / /
FROM minimal AS server
COPY --chmod=0555 --from=bin /agentsandbox-server /usr/local/bin/
COPY web /opt/agentsandbox/web
ENV ASB_WEB_DIR=/opt/agentsandbox/web ASB_BIND=0.0.0.0:8080
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/agentsandbox-server"]
FROM minimal AS guest
COPY --chmod=0555 --from=bin /agentsandbox-guest /usr/local/bin/
ENTRYPOINT ["/usr/local/bin/agentsandbox-guest"]
