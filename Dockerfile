ARG NODE_IMAGE=node:24.12.0-trixie-slim@sha256:35876cf614d84f076fcd51792d2ebe8ef21663d785d52ef09c2e459b0b199efa
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production PORT=3000
RUN apt-get update && apt-get install -y --no-install-recommends snmp tini ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 cloudtop \
 && useradd --system --uid 10001 --gid cloudtop --home-dir /nonexistent --shell /usr/sbin/nologin cloudtop
WORKDIR /app
COPY --from=deps --chown=10001:10001 /app/node_modules ./node_modules
COPY --chown=10001:10001 package.json server.js metrics.js registry.js admin-router.js ./
COPY --chown=10001:10001 public ./public
COPY --chown=10001:10001 admin ./admin
COPY --chown=10001:10001 deploy/healthcheck.js ./deploy/healthcheck.js
USER 10001:10001
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.js"]
