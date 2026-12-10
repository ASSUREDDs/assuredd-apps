# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
RUN corepack enable
WORKDIR /repo

FROM base AS manifests
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/api/package.json            apps/api/
COPY packages/contracts/package.json  packages/contracts/

FROM manifests AS deps
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile

FROM deps AS build
COPY packages/contracts packages/contracts
COPY apps/api          apps/api
RUN pnpm --filter @app/api... build

FROM manifests AS prod-deps
COPY scripts/docker/strip-root-deps.cjs /tmp/
RUN node /tmp/strip-root-deps.cjs
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile --prod --filter @app/api... --config.node-linker=isolated

FROM base AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /repo ./
COPY --from=build /repo/packages/contracts/dist packages/contracts/dist
COPY --from=build /repo/apps/api/dist           apps/api/dist
COPY --from=build /repo/apps/api/drizzle        apps/api/drizzle
WORKDIR /app/apps/api
USER node
EXPOSE 3550
CMD ["node", "dist/main"]
