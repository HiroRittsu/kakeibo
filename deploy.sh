#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

WORKER_ORIGIN="${WORKER_ORIGIN:-https://kakeibo.zq1012noza.workers.dev}"
VITE_API_BASE_URL="${VITE_API_BASE_URL:-$WORKER_ORIGIN}"
if [[ -z "${WRANGLER_BIN:-}" ]]; then
  WRANGLER_BIN="apps/api/node_modules/.bin/wrangler"
  if [[ ! -x "$WRANGLER_BIN" ]]; then
    WRANGLER_BIN="node_modules/.bin/wrangler"
  fi
fi
GIT_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo local)"
DEPLOY_VERSION="$(date -u +%Y%m%d.%H%M%S)-${GIT_SHA}"

if [[ ! -x "$WRANGLER_BIN" ]]; then
  echo "ERROR: wrangler binary not found at $WRANGLER_BIN"
  echo "Run: npm install"
  exit 1
fi

mcp_owner_sub="${MCP_DUMMY_OWNER_SUB:-}"
unset MCP_DUMMY_OWNER_SUB

# Read the setting from the checked-out release commit, not the workflow branch.
# Keep wrangler.jsonc valid JSON so Node and Wrangler read the same value.
mcp_dummy_enabled="$(node -e 'const config = JSON.parse(require("node:fs").readFileSync("apps/api/wrangler.jsonc", "utf8")); process.stdout.write(String(config.vars?.MCP_DUMMY_ENABLED === "true"))')"
if [[ "$mcp_dummy_enabled" == true && ! "$mcp_owner_sub" =~ ^[0-9]{1,64}$ ]]; then
  echo "Set the MCP_DUMMY_OWNER_SUB production secret to the owner's Google account ID." >&2
  exit 1
fi

echo "[1/4] Build mobile with VITE_API_BASE_URL=${VITE_API_BASE_URL} VITE_APP_VERSION=${DEPLOY_VERSION}"
(
  unset CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID WRANGLER_OUTPUT_FILE_PATH
  VITE_API_BASE_URL="$VITE_API_BASE_URL" VITE_APP_VERSION="$DEPLOY_VERSION" npm run build --prefix apps/mobile
)

echo "[2/4] Apply remote D1 migrations"
(
  unset WRANGLER_OUTPUT_FILE_PATH
  npm run migrate:remote --prefix apps/api
)

echo "[3/4] Deploy unified Worker (API + mobile assets)"
deploy_args=()
if [[ "$mcp_dummy_enabled" == true ]]; then
  mcp_secrets_file="$(mktemp -- "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/kakeibo-mcp-secret.XXXXXX")"
  trap 'rm -f -- "$mcp_secrets_file"' EXIT
  MCP_DUMMY_OWNER_SUB="$mcp_owner_sub" node -e 'require("node:fs").writeFileSync(process.argv[1], JSON.stringify({ MCP_DUMMY_OWNER_SUB: process.env.MCP_DUMMY_OWNER_SUB }), { mode: 0o600 })' "$mcp_secrets_file"
  deploy_args+=(-- --secrets-file "$mcp_secrets_file")
fi
unset mcp_owner_sub
npm run deploy --prefix apps/api "${deploy_args[@]}"

echo "[4/4] Check endpoint"
echo "Open: ${WORKER_ORIGIN}/health"

echo "Deploy finished."
