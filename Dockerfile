# Resolve's own server and interface in one image. See docs/SELF_HOSTING.md.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY vendor ./vendor
# The Supabase CLI's install step downloads a binary that this image doesn't need.
RUN npm ci --ignore-scripts && npm rebuild esbuild
COPY . .
RUN npm run build:self-host

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
COPY --from=build /app/supabase/migrations ./supabase/migrations
COPY --from=build /app/server/sql ./server/sql
USER node
EXPOSE 8090
HEALTHCHECK --interval=5s --timeout=3s --retries=20 CMD ["node","-e","fetch('http://127.0.0.1:'+(process.env.PORT||8090)+'/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node","dist-server/index.mjs"]
