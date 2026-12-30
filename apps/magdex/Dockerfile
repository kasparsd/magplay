# From the repository root: docker build -t magdex -f apps/magdex/Dockerfile .
FROM alpine:3.24
# Alpine's nodejs is Node 24 without npm and headers. There is nothing to install or build: Node runs the TypeScript.
RUN apk add --no-cache nodejs && adduser -u 1000 -D magdex && mkdir /data && chown magdex:magdex /data
WORKDIR /app
COPY packages/magdex ./packages/magdex
COPY packages/title-matcher ./packages/title-matcher
COPY apps/magdex ./apps/magdex
RUN mkdir node_modules .compile-cache && ln -s ../packages/magdex node_modules/magdex && ln -s ../packages/title-matcher node_modules/title-matcher && chown magdex:magdex .compile-cache
USER magdex
# Node grows its heap to suit the machine rather than the work; serving needs little. A fill can be given more: see the README.
ENV NODE_OPTIONS="--max-old-space-size=96 --max-semi-space-size=1"
# Keeps the code without its types, so Node's type stripper isn't loaded and its memory is saved: see the main Dockerfile.
ENV NODE_COMPILE_CACHE=/app/.compile-cache
RUN export DATA_DIR=/tmp/warm-up CRAWL=false; node apps/magdex/src/main.ts & pid=$!; \
 until wget -qO /dev/null http://127.0.0.1:3333/health; do kill -0 $pid || exit 1; sleep 0.2; done; \
 kill $pid && wait $pid && rm -rf /tmp/warm-up && \
 for command in fill merge import; do node apps/magdex/src/main.ts $command --help >/dev/null || exit 1; done
ENV DATA_DIR=/data
VOLUME /data
EXPOSE 3333
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO /dev/null http://127.0.0.1:3333/health
ENTRYPOINT ["node", "/app/apps/magdex/src/main.ts"]
