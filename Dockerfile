FROM node:24-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY db ./db
COPY scripts ./scripts
COPY public ./public
ENV NODE_ENV=production
EXPOSE 4000
CMD ["node", "src/server.js"]
