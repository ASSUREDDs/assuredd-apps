#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cd "$repo"
pnpm turbo build --filter @app/sdk-core... --output-logs=errors-only

mkdir -p "$work/tarballs"
for package in packages/contracts packages/sdk-core; do
    (cd "$package" && pnpm pack --pack-destination "$work/tarballs" > /dev/null)
done
echo "Packed: $(cd "$work/tarballs" && ls | tr "\n" " ")"

cp -R scripts/sdk/consumer "$work/app"
cd "$work/app"
npm install --no-audit --no-fund --no-package-lock --loglevel=error "$work"/tarballs/*.tgz

npx tsc -p tsconfig.json
npx tsc -p tsconfig.bundler.json
node dist/index.js
