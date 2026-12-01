# syntax=docker/dockerfile:1

ARG NODE_IMAGE=node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9

FROM ${NODE_IMAGE} AS base
RUN npm install --global --no-fund --no-audit pnpm@12.22.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS build
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm exec tsc --project tsconfig.build.json --sourceMap false

FROM base AS production-dependencies
RUN pnpm install --frozen-lockfile --ignore-scripts --prod

FROM ${NODE_IMAGE} AS runtime
# tini forwards signals and collects the processes that every browser leaves behind.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends chromium tini \
  && rm -rf /var/lib/apt/lists/* \
  && printf '#!/bin/sh\nexec nice -n 19 /usr/bin/chromium "$@"\n' > /usr/local/bin/chromium-background \
  && chmod 755 /usr/local/bin/chromium-background \
  && mkdir --mode=700 /data \
  && chown node:node /data
# With a tenth of a processor, the browser took all of it while loading, and the server
# missed its health checks for three minutes. A lower priority keeps the server answering.
# The server uses only this wrapper, and checks at startup whether the host allows the
# sandbox of Chromium. It keeps the accounts in /data. See decision D25.
ENV NODE_ENV=production \
  PORT=3000
WORKDIR /app
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# The logo and icons that the pages show and browsers ask for.
COPY assets/favicon.ico assets/apple-touch-icon.png assets/logo-96.png assets/logo-512.png ./assets/
USER node
EXPOSE 3000
# Starting Node.js for the check takes seconds with a tenth of a processor. Compose passes an
# unset PORT as an empty one, which the server reads as 3000, so the check does the same.
HEALTHCHECK --interval=30s --timeout=15s --start-period=30s --retries=3 \
  CMD ["node", "--eval", "fetch(`http://127.0.0.1:${process.env.PORT?.trim() || 3000}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
