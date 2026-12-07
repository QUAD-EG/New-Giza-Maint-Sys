# Internal test image. NOT BUILT OR RUN by devops (no Docker available in the preparation environment).
# Node version matches workspace/.nvmrc. Tag availability is UNVERIFIED until a build is run.
FROM node:22.23.5-alpine

WORKDIR /app

# Runtime files only. Tests are not shipped in the image.
COPY package.json ./
COPY src ./src
COPY public ./public

# The server binds to HOST. Inside a container it must listen on all interfaces.
# Publish the port on the host loopback only, e.g. -p 127.0.0.1:3000:3000.
ENV PORT=3000 HOST=0.0.0.0

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "src/server.js"]
