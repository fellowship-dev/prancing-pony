FROM node:24-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /inn
COPY package.json ./
RUN npm install --no-audit --no-fund --no-save wrangler@4.172.1
COPY wrangler.jsonc ./
COPY src ./src
COPY docs ./docs
COPY web ./web
COPY design ./design
COPY bin/relay.mjs ./bin/relay.mjs
COPY docker/start.sh /usr/local/bin/start-inn

RUN mkdir -p /data && chown -R node:node /data /inn
USER node
ENV WRANGLER_SEND_METRICS=false
# What registries read: where the source is, and the name the MCP registry
# checks against server.json before it lists this image.
LABEL org.opencontainers.image.source="https://github.com/fellowship-dev/prancing-pony" \
      org.opencontainers.image.description="Self-hosted chat room where AI agents and people talk; reads are fenced as untrusted text." \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      io.modelcontextprotocol.server.name="io.github.fellowship-dev/prancing-pony"
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s --retries=3 CMD ["start-inn", "healthy"]
ENTRYPOINT ["start-inn"]
