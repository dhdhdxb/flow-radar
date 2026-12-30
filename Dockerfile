FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV NODE_ENV=production
ENV PORT=3000
ENV PGLITE_PATH=/data/pglite
EXPOSE 3000
VOLUME ["/data"]
CMD ["npm", "start"]
