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
COPY bin/relay.mjs ./bin/relay.mjs
COPY docker/start.sh /usr/local/bin/start-inn

RUN mkdir -p /data && chown -R node:node /data /inn
USER node
ENV WRANGLER_SEND_METRICS=false
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s --retries=12 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/info').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
ENTRYPOINT ["start-inn"]
