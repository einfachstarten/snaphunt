FROM node:22-alpine AS frontend
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci
COPY frontend/ .
RUN npm run build

FROM node:22-alpine AS backend
WORKDIR /app
COPY backend/package.json backend/package-lock.json* ./
RUN npm ci
COPY backend/tsconfig.json ./
COPY backend/src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
COPY --from=backend /app/dist ./dist
COPY backend/src/db/migrations ./dist/db/migrations
COPY --from=backend /app/node_modules ./node_modules
COPY backend/package.json ./
COPY --from=frontend /frontend/build ./public
COPY public/ ./public-static/
RUN cp -r ./public-static/* ./public/ && rm -rf ./public-static
RUN mkdir -p /app/uploads
EXPOSE 3000
CMD ["node", "dist/server.js"]
