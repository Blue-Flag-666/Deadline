FROM node:24-alpine
WORKDIR /app
# The simulation needs only ws. Keep Babylon.js and the site assets out of the image.
COPY package.json /tmp/deadline.json
RUN npm install --no-save --no-package-lock --ignore-scripts --no-audit --no-fund \
    "ws@$(node -p 'require("/tmp/deadline.json").dependencies.ws')"
COPY package.json ./
COPY server/index.mjs server/
COPY src/shared src/shared
COPY src/config src/config
USER node
EXPOSE 8787
CMD ["node", "server/index.mjs"]
