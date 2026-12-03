#!/usr/bin/env bash
# Production deploy for EC2 + PM2.
# Safe for CI: never prints .env; never deletes .env / uploads / node_modules mid-flight wrongly.
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/apps/backend}"
PM2_NAME="${PM2_NAME:-ecommerce-backend}"
BRANCH="${DEPLOY_BRANCH:-main}"

cd "$APP_DIR"
echo "[deploy] $(date -u +%Y-%m-%dT%H:%M:%SZ) dir=$(pwd) branch=$BRANCH"

if [[ ! -f .env ]]; then
  echo "[deploy] ERROR: .env missing in $APP_DIR — aborting (will not start without env)." >&2
  exit 1
fi

echo "[deploy] fetching origin/$BRANCH"
git fetch --prune origin "$BRANCH"

# Drop local dirty tracked files (often old dist/) so pull cannot fail.
# .env is gitignored and is not affected by reset --hard.
git reset --hard "origin/$BRANCH"

echo "[deploy] installing dependencies"
if [[ -f package-lock.json ]]; then
  npm ci
else
  npm install
fi

echo "[deploy] building"
npm run build

if [[ ! -f dist/server.js ]]; then
  echo "[deploy] ERROR: dist/server.js missing after build" >&2
  exit 1
fi

echo "[deploy] restarting pm2:$PM2_NAME"
pm2 restart "$PM2_NAME" --update-env
pm2 save

echo "[deploy] status"
pm2 show "$PM2_NAME" | sed -n '1,25p'
echo "[deploy] done $(date -u +%Y-%m-%dT%H:%M:%SZ)"
