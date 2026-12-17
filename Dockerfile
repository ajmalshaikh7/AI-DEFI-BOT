FROM node:22-alpine
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY server.cjs engine.js market.js seed.json probe.json ./
COPY public ./public
ENV CONTAINER=1 DATA_DIR=/data
USER node
EXPOSE 8794
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:8794/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","server.cjs"]
