# Servidor en internet (Railway): el mismo programa que en la compu, siempre prendido
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
ENV NODE_ENV=production DATA_DIR=/data AUTO_ACTUALIZAR=false
CMD ["node", "index.js"]
