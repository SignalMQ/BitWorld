#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
needs_build=false
if [[ ! -f dist/index.html ]]; then
  needs_build=true
elif [[ -n "$(find src index.html tsconfig.json vite.config.ts package.json -type f -newer dist/index.html -print -quit)" ]]; then
  needs_build=true
fi
if [[ "$needs_build" == true ]]; then
  if [[ ! -x node_modules/.bin/tsc || ! -x node_modules/.bin/vite ]]; then
    echo "Установите зависимости командой npm install или pnpm install." >&2
    exit 1
  fi
  node_modules/.bin/tsc --noEmit
  node_modules/.bin/vite build
fi
exec python3 server.py "$@"
