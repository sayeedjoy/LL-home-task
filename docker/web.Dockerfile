# syntax=docker/dockerfile:1
FROM node:26-alpine AS base
RUN npm install -g pnpm@12.23.0 turbo@2.11.13
WORKDIR /repo

FROM base AS pruner
COPY . .
RUN turbo prune @app/web --docker

FROM base AS builder
COPY --from=pruner /repo/out/json/ .
RUN pnpm install --frozen-lockfile
COPY --from=pruner /repo/out/full/ .
# Root config files turbo prune does not carry.
COPY tsconfig.base.json ./
RUN turbo run build --filter=@app/web

FROM nginx:1.29-alpine AS runner
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /repo/apps/web/dist /usr/share/nginx/html
