FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV CONTAINER=1 PORT=4173
USER node
EXPOSE 4173
CMD ["npm","start"]
