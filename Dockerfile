ARG HIBIKI_IMAGE=hibiki-edge:1.1
FROM ${HIBIKI_IMAGE} AS hibiki

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM hibiki AS runner
USER root
ENTRYPOINT []
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
ENV PITCH_TRAINER_PYTHON=/usr/local/bin/python HIBIKI_HOME=/app
COPY --from=builder /usr/local/bin/node /usr/local/bin/node
RUN pip install --no-cache-dir imageio-ffmpeg==0.6.0 && ln -s "$(python -c 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())')" /usr/local/bin/ffmpeg
COPY scripts/edge_worker.py ./scripts/

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/drizzle ./drizzle

# Create data directory — volume mount point for local.db
RUN mkdir -p /app/data && chown nextjs:nodejs /app/data

# Fix permissions for drizzle migration files (included by standalone build)
RUN if [ -d /app/drizzle ]; then chown -R nextjs:nodejs /app/drizzle; fi

USER nextjs
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["node", "server.js"]
