FROM node:22-alpine AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared ./packages/shared
COPY packages/network-scanner ./packages/network-scanner
RUN corepack enable && pnpm --filter @itam/network-scanner... install --frozen-lockfile --prod=false \
  && pnpm --filter @itam/network-scanner build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/packages/network-scanner/dist/cli.mjs /app/nidus-scanner.mjs
ENTRYPOINT ["node", "/app/nidus-scanner.mjs"]
