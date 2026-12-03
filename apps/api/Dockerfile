# kiorly-radiology radiology-api production image. Build from the repository root:
#   docker build -f apps/api/Dockerfile -t radiology-api .
# Node runs the TypeScript sources directly (type stripping, Node 24); the vendored @kiorex tarballs ship compiled JS.
# The image contains no web assets: the staff web is its own image (apps/web/Dockerfile) that serves /app and proxies the API on the same origin.
# Boot: migrations run on start (Db.migrate, additive SQL files in ./migrations), then the HTTP server listens on $PORT (4600). Probes: GET /healthz, GET /readyz.
FROM node:24-bookworm-slim AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/vertical-framework/package.json packages/vertical-framework/
COPY packages/radiology-domain/package.json packages/radiology-domain/
COPY packages/dental-domain/package.json packages/dental-domain/
COPY packages/edge-gateway/package.json packages/edge-gateway/
COPY packages/interop-fhir/package.json packages/interop-fhir/
COPY packages/adapters/package.json packages/adapters/
COPY apps/api/package.json apps/api/
COPY apps/dental-api/package.json apps/dental-api/
COPY vendor ./vendor
RUN npm ci --omit=dev --ignore-scripts

FROM node:24-bookworm-slim AS runner
WORKDIR /repo
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=deps /repo/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY packages ./packages
COPY apps/api/package.json ./apps/api/package.json
COPY apps/api/src ./apps/api/src
COPY apps/api/migrations ./apps/api/migrations
# Run as the unprivileged node user (uid 1000); nothing in /repo is writable by it.
RUN find packages -type d \( -name test -o -name Docs \) -prune -exec rm -rf {} + && chown -R root:root /repo && chmod -R a+rX /repo
ENV NODE_ENV=production
WORKDIR /repo/apps/api
EXPOSE 4600
USER node
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4600)+'/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["node", "src/main.ts"]
