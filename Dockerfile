FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
WORKDIR /app
COPY cibot.mjs package.json ./
COPY src ./src
ENV DATA_DIR=/data PORT=8895
VOLUME /data
EXPOSE 8895
USER node
CMD ["node", "--max-old-space-size=96", "cibot.mjs"]
