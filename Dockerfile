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
ENTRYPOINT ["start-inn"]
