# The reference application, in two stages. Build it from a context that
# `bun scripts/context.ts <directory>` made: the packages of this repository
# are not published, so the context holds their tarballs in .packs/.
FROM oven/bun:1.4.4-alpine AS build
WORKDIR /app
COPY .packs ./.packs
COPY package.json ./
RUN bun install --production

FROM oven/bun:1.4.4-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --from=build /app/node_modules ./node_modules
COPY package.json afora.json ./
COPY src ./src
COPY scripts/schema.ts scripts/upgrade-note.ts ./scripts/
# A named volume mounted here takes this owner, so the server can write to it.
RUN mkdir data && chown bun data
USER bun
EXPOSE 3000
CMD ["bun", "src/server.ts"]
