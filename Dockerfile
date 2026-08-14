FROM node:20-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY server ./server
COPY public ./public

RUN mkdir -p /app/data/csv

ENV HOST=0.0.0.0
ENV PORT=3847

EXPOSE 3847

VOLUME ["/app/data"]

CMD ["node", "server/index.js"]
