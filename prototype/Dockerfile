FROM node:22-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --chown=node:node server.mjs ./
COPY --chown=node:node backend ./backend
COPY --chown=node:node dist ./dist
COPY --chown=node:node scripts/migrate.mjs scripts/import-sqlite.mjs scripts/sync-nfl-data.mjs ./scripts/
RUN mkdir /app/data && chown node:node /app/data
USER 1000:1000
EXPOSE 4173 9091
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:4173/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node","server.mjs"]
