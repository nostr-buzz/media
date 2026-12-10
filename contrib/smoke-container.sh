#!/usr/bin/env bash
set -euo pipefail
directory="$(mktemp -d)"
container=
cleanup() {
  if [[ -n "$container" ]]; then
    docker rm -fv "$container" >/dev/null
  fi
  rm -rf "$directory"
}
trap cleanup EXIT
chmod 0755 "$directory"
cat > "$directory/config.yml" <<'CONFIG'
upload: { enabled: false }
mirror: { enabled: false }
media: { enabled: false }
report: { enabled: false }
dashboard: { enabled: false }
landing: { enabled: true, showStats: false, title: nostr.buzz Media }
CONFIG
chmod 0644 "$directory/config.yml"
container="$(docker run -d --network none --cap-drop ALL --security-opt no-new-privileges \
  --env BLOSSOM_REQUIRE_CONFIG=1 \
  --mount "type=bind,src=$directory/config.yml,dst=/app/config.yml,readonly" "$1")"
for ((attempt=0; attempt<45; attempt++)); do
  if docker exec "$container" deno eval --no-config 'const r = await fetch("http://127.0.0.1:3000/"); if (!r.ok || !(await r.text()).includes("nostr.buzz Media")) Deno.exit(1)' >/dev/null 2>&1; then
    echo "nostr.buzz Media image started offline and served its landing page."
    exit 0
  fi
  sleep 1
done
docker logs "$container" >&2
exit 1
