FROM node:22-alpine
WORKDIR /opt/stage
COPY package.json ./
RUN npm install --omit=dev
COPY harness.mjs tcp-forward.mjs egress-proxy.mjs ./
