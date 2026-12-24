# The application on Bun, in two stages; see the recipe "Run in a container" of afora.
FROM oven/bun:1.4.4-alpine AS build
WORKDIR /app
# package.json and, when there is one, the lockfile of Bun, which is then kept to.
COPY package.json bun.loc[k] ./
RUN if [ -f bun.lock ]; then bun install --production --frozen-lockfile; else bun install --production; fi

FROM oven/bun:1.4.4-alpine
WORKDIR /app
ENV NODE_ENV=production DATABASE_PATH=/app/data/data.sqlite
COPY --from=build /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
COPY drizzle ./drizzle
# Where SQLite keeps its file: mount a volume here.
RUN mkdir data && chown bun:bun data
USER bun
EXPOSE 3000
CMD ["bun", "src/server.ts"]
