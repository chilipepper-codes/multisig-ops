# The signer's image (ADR-003 section 1): base images pinned by digest,
# dependencies from the lockfile with install scripts off (.npmrc), production
# dependencies only, no shell and no package manager in what runs.
#
# Built by the owner on their machine and deployed by digest
# (infra/signer/README.md; docs/runbook.md, "Build and push the image").
# The configuration files are part of the image, so its digest pins both the
# code and the rules it runs with.

# node:22.23.5-bookworm-slim
FROM node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS base
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml .npmrc ./

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build

FROM base AS production-dependencies
# pnpm's two bookkeeping files carry the time of the install, nothing Node
# reads: without them two builds of one commit give one digest.
RUN pnpm install --frozen-lockfile --prod \
  && rm node_modules/.modules.yaml node_modules/.pnpm-workspace-state-v1.json

# gcr.io/distroless/cc-debian12:nonroot: the C and C++ runtime Node links to and
# the CA certificates; no shell, no package manager, uid 65532. Node itself is
# copied from the build image, so what ran the build is what runs the service
# (distroless' own Node image was several releases behind, 2026-12-26).
FROM gcr.io/distroless/cc-debian12@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
COPY --from=base /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY config ./config
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/node", "dist/main.js"]
