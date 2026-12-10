# Browser assets are architecture-independent; build natively rather than running
# Deno and native CSS tooling under QEMU for each target architecture.
FROM --platform=$BUILDPLATFORM denoland/deno:debian-2.8.0@sha256:44bb6cf8ec82b4ccd81c0dc70aa4fcfc74137335aeb6710499905dd676fa379b AS tools
# Debian's ffmpeg package provides both ffmpeg and ffprobe for video optimization.
# Verify both executables are available before continuing the image build.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && ffmpeg -version \
    && ffprobe -version \
    && rm -rf /var/lib/apt/lists/*

FROM tools AS assets
WORKDIR /app
COPY deno.json deno.lock tailwind.config.js ./
COPY public/ ./public/
COPY src/ ./src/
# Serialize asset tasks to avoid concurrent esbuild installation into a cold cache.
RUN DENO_JOBS=1 deno task build

FROM assets AS test
COPY main.ts config.example.yml ./
COPY tests/ ./tests/
RUN touch .env && deno lint main.ts src tests && deno task test

FROM test AS security-test
RUN deno test -P --env-file=.env \
    tests/e2e/admin-totp.test.ts tests/e2e/managed-members.test.ts \
    tests/unit/admin-auth.test.ts tests/unit/auth.test.ts tests/unit/client-ip.test.ts \
    tests/unit/media-security.test.ts tests/unit/mirror-fetch.test.ts

# ─────────────────────────────────────────────────────────────────────────────
# Runtime image
#
# Uses the Debian (glibc) image because several native npm packages (sharp,
# @libsql/client) ship glibc-linked binaries that require libc.so, which is
# absent on Alpine/musl.
#
# The landing and admin client JS and CSS are pre-built into public/ during
# image build so the runtime container serves known-good assets instead of
# relying on startup-time bundling.
# ─────────────────────────────────────────────────────────────────────────────
FROM denoland/deno:debian-2.8.0@sha256:44bb6cf8ec82b4ccd81c0dc70aa4fcfc74137335aeb6710499905dd676fa379b
# Debian's ffmpeg package provides both ffmpeg and ffprobe for video optimization.
# Verify both executables are available before continuing the image build.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && ffmpeg -version \
    && ffprobe -version \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy Deno server source + static assets.
COPY deno.json deno.lock ./
COPY tailwind.config.js ./
COPY main.ts ./
COPY --from=assets /app/public/ ./public/
COPY src/ ./src/

# Warm the cache and load the native libraries on the target architecture.
# Production uses the same image and needs no package downloads on startup.
ENV DENO_DIR=/deno-dir
RUN install -d -o 10001 -g 10001 -m 0700 /app/data \
    && install -d -o 10001 -g 10001 -m 0750 /deno-dir
USER 10001:10001
RUN (for attempt in 1 2 3; do \
      deno cache --frozen main.ts && exit 0; \
      [ "$attempt" -lt 3 ] || exit 1; \
      sleep "$((attempt * 5))"; \
    done) \
    && deno eval --frozen 'await import("@libsql/client/sqlite3"); await import("sharp");'

VOLUME ["/app/data"]

EXPOSE 3000
EXPOSE 3001

ENTRYPOINT ["deno", "run", "-P", "--cached-only", "--env-file=.env", "main.ts"]
