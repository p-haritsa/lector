#!/usr/bin/env bash
# Build Lector and publish it to the gh-pages branch.
#
#   npm run deploy
#
# GitHub Pages serves the branch as-is; the service worker in the build adds
# the COOP/COEP headers Pages cannot set, which is what keeps WASM threads on.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo"

remote="$(git remote get-url origin)"
npm run build

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cp -r dist/. "$tmp/"
touch "$tmp/.nojekyll"          # stop Pages running the output through Jekyll
cp "$tmp/index.html" "$tmp/404.html"   # deep links keep working

cd "$tmp"
git init -q -b gh-pages
git add -A
git -c user.email="$(git -C "$repo" config user.email || echo deploy@localhost)" \
    -c user.name="$(git -C "$repo" config user.name || echo deploy)" \
    commit -q -m "Deploy $(date -u +%Y-%m-%dT%H:%MZ)"
git remote add origin "$remote"
git push -f -q origin gh-pages

echo "deployed to gh-pages; the live site updates within a minute"
