FROM node:22-alpine

WORKDIR /app

COPY --chown=node:node package.json ./package.json
COPY --chown=node:node server.mjs ./server.mjs

ENV NODE_ENV=production
ENV PORT=10000
EXPOSE 10000

USER node

CMD ["node", "server.mjs"]
