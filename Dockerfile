FROM node:22-alpine
WORKDIR /app
COPY cibot.mjs package.json ./
COPY src ./src
ENV DATA_DIR=/data PORT=8895
VOLUME /data
EXPOSE 8895
USER node
CMD ["node", "--max-old-space-size=96", "cibot.mjs"]
