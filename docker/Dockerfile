# syntax=docker/dockerfile:1
#
# Overmark server image: the Hono server bundle, the dashboard SPA, the widget and the
# migrations, plus the server's production npm dependencies. Build from the repository root:
#
#   docker build -f docker/Dockerfile --build-arg VERSION=0.1.0 -t overmark .
#
# Works for linux/amd64 and linux/arm64: nothing below downloads an arch-specific binary by
# hand, and the runtime dependencies are plain JavaScript.

ARG NODE_VERSION=26

# --- build: install everything, build all packages, extract the server's prod deps ---------
# Debian (glibc) so every build tool's prebuilt native binary (rolldown, turbo, tailwind's
# oxide, esbuild) is the most common, best-tested variant.
FROM node:${NODE_VERSION}-slim AS build

ENV CI=true \
    TURBO_TELEMETRY_DISABLED=1 \
    PNPM_STORE_DIR=/pnpm/store

# Same pnpm as the packageManager field in package.json.
RUN npm install --global pnpm@12.18.0

WORKDIR /src

# Manifests first so the install layer is reused when only source files change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/dashboard/package.json apps/dashboard/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY packages/widget/package.json packages/widget/
RUN --mount=type=cache,id=overmark-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

COPY . .
RUN pnpm build

# --prod still installs optional peers like drizzle-kit (including esbuild). Trace just the
# files the built server imports, before any of node_modules lands in a runtime layer.
RUN --mount=type=cache,id=overmark-pnpm-store,target=/pnpm/store \
    pnpm --filter @overmark/server deploy --prod --store-dir /pnpm/store /out && \
    node apps/server/scripts/image.mjs /out /app

# Node's licence text. Alpine only ships /usr/local/LICENSE on amd64: the arm64 image is built
# from source and `make install` does not install it, so a native arm64 build fails. The slim
# image extracts the official tarball on both architectures, and that LICENSE is the same file
# (linux-x64, linux-arm64 and linux-x64-musl), so read it from the build platform's slim image.
# No extra fetch: this is the same node:${NODE_VERSION} pin as the build stage.
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-slim AS node-license

# --- extract the target architecture's runtime ------------------------------------------------
# Use the official Alpine Node binary (including ICU), minus debug and static symbols. Copy
# its matching musl loader and shared libraries, not Debian build tools or native addons.
# BusyBox supplies sh for the original entrypoint and id for the CI non-root check.
FROM node:${NODE_VERSION}-alpine AS runtime
RUN set -eu; \
    apk add --no-cache binutils; \
    mkdir -p /rootfs/etc /rootfs/lib /rootfs/usr/bin /rootfs/usr/lib /rootfs/usr/local/bin; \
    strip -o /rootfs/usr/local/bin/node /usr/local/bin/node; \
    chmod 755 /rootfs/usr/local/bin/node; \
    cp -a /usr/local/bin/docker-entrypoint.sh /rootfs/usr/local/bin/; \
    ln -s node /rootfs/usr/local/bin/nodejs; \
    cp -a /lib/ld-musl-*.so.1 /lib/libc.musl-*.so.1 /rootfs/lib/; \
    cp -a /usr/lib/libstdc++.so.* /usr/lib/libgcc_s.so.* /usr/lib/libatomic.so.* /rootfs/usr/lib/; \
    cp -a /bin /home /rootfs/; \
    cp -a /usr/bin/id /usr/bin/env /rootfs/usr/bin/; \
    cp -a /etc/passwd /etc/group /etc/nsswitch.conf /etc/services /etc/ssl /rootfs/etc/; \
    mkdir -m 1777 /rootfs/tmp

# --- runtime ---------------------------------------------------------------------------------
FROM scratch
COPY --from=runtime /rootfs/ /
COPY --from=node-license /usr/local/LICENSE /usr/local/LICENSE
ARG VERSION=dev

LABEL org.opencontainers.image.title="Overmark" \
      org.opencontainers.image.description="Open-source, self-hosted visual feedback and bug reporting for websites" \
      org.opencontainers.image.source="https://github.com/overmark-io/overmark" \
      org.opencontainers.image.url="https://overmark.io" \
      org.opencontainers.image.licenses="AGPL-3.0-only AND MIT" \
      org.opencontainers.image.version="${VERSION}"

ARG NODE_VERSION
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NODE_VERSION=${NODE_VERSION} \
    NODE_ENV=production \
    PORT=3000 \
    OVERMARK_BUILD_VERSION=${VERSION} \
    STORAGE_DIR=/data

WORKDIR /app

# Owned by root and read-only for the app user. The only place the server writes is /data
# (screenshots, STORAGE_DIR), which both compose files mount as the overmark-data volume. No
# VOLUME instruction: it would create an anonymous volume on every run.
COPY --from=build /app/ ./
COPY --from=build /src/LICENSE ./LICENSE

# Also check the stripped executable on arm64 during the multi-arch release build.
RUN node --version && mkdir -p /data && chown 1000:1000 /data

# The node user from the base image, numeric so runAsNonRoot-style checks can verify it.
USER 1000:1000
EXPOSE 3000

# No curl in the image; Node's fetch does the job. start-period covers the server's ~30s
# wait for Postgres plus migrations.
HEALTHCHECK --interval=10s --timeout=5s --start-period=40s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# The server handles SIGTERM itself (closes HTTP and the pool), so node can run as PID 1.
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "dist/index.js"]
