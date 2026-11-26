# syntax=docker/dockerfile:1
# One image recipe for every Node app in the monorepo. `turbo prune` keeps the build context of
# each image to the target app and the workspace packages it depends on.
FROM node:26-alpine AS base
RUN npm install -g pnpm@12.23.0 turbo@2.11.13
WORKDIR /repo

FROM base AS pruner
ARG APP
COPY . .
RUN turbo prune @app/${APP} --docker

FROM base AS builder
ARG APP
# Install from the pruned lockfile first so dependency layers cache across source changes.
COPY --from=pruner /repo/out/json/ .
RUN pnpm install --frozen-lockfile
COPY --from=pruner /repo/out/full/ .
# Root config files turbo prune does not carry.
COPY tsconfig.base.json ./
RUN turbo run build --filter=@app/${APP}

FROM builder AS runner
ENV NODE_ENV=production
