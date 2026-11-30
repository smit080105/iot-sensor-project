FROM node:20-alpine

WORKDIR /app

COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev

COPY backend/src ./src
COPY database/migrations ./database/migrations

ENV MIGRATIONS_DIR=/app/database/migrations

EXPOSE 4000

CMD ["node", "src/index.js"]
