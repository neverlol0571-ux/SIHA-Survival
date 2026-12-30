FROM node:22-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --include=dev

COPY server ./server
COPY src ./src
COPY tsconfig.json ./tsconfig.json

ENV NODE_ENV=production
ENV PORT=3001
ENV MRS_STORAGE_ROOT=/var/lib/siha/mrs
RUN mkdir -p /var/lib/siha/mrs && chown -R node:node /var/lib/siha
VOLUME ["/var/lib/siha"]

USER node

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "run", "start:server"]
