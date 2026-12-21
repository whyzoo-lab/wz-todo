FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:24-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:24-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
# 첨부 폴더. 볼륨을 /data 에 붙인다. DB 는 DATABASE_URL(PostgreSQL)이 필수다 — 없으면 기동하지 않는다.
ENV UPLOAD_DIR=/data/uploads
# 컨테이너 밖에서 접속하려면 서버가 0.0.0.0 에 묶여야 한다. Docker 는 HOSTNAME 을 컨테이너 ID 로 덮어쓰므로
# 이 값은 이미지가 아니라 compose.yaml(또는 docker run -e HOSTNAME=0.0.0.0)에서 준다.
RUN groupadd --system --gid 1001 nodejs && useradd --system --uid 1001 --gid nodejs nextjs
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
RUN mkdir -p /data/uploads && chown -R nextjs:nodejs /data
USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]
