#!/usr/bin/env bash
# Puts the private @kiorly/premium build under <web root>/premium/ at deploy time. Nothing from it is committed here.
# Usage: fetch-premium.sh <web root that gets deployed>   (premium.pin sits next to this script)
# Needs AWS read access to the private bucket. Without it the site builds and keeps its own fallback visuals.
here=$(cd "$(dirname "$0")" && pwd)
out="${1:?usage: fetch-premium.sh <web root>}/premium"
rm -rf "$out"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
VERSION=$(sed -n 's/^VERSION=//p' "$here/premium.pin" 2>/dev/null)
SHA256=$(sed -n 's/^SHA256=//p' "$here/premium.pin" 2>/dev/null)
if [ -n "$VERSION" ] && [ -n "$SHA256" ] &&
  { aws s3 cp "s3://${KX_PRIVATE_BUCKET:-kx-private-packages-990597228737}/premium-components/kiorly-premium-$VERSION.tgz" "$tmp/p.tgz" --region eu-central-1 --only-show-errors >/dev/null 2>&1 ||
    aws s3 cp "s3://${KX_PRIVATE_BUCKET:-kx-private-packages-990597228737}/premium-components/kiorex-premium-$VERSION.tgz" "$tmp/p.tgz" --region eu-central-1 --only-show-errors >/dev/null 2>&1; } &&
  echo "$SHA256  $tmp/p.tgz" | shasum -a 256 -c - >/dev/null 2>&1 &&
  tar -xzf "$tmp/p.tgz" -C "$tmp" && mkdir -p "$out" && cp -R "$tmp/package/dist/." "$out/"; then
  echo "premium components $VERSION included"
else
  rm -rf "$out" && mkdir -p "$out" && echo '{"families":{}}' > "$out/manifest.json"
  echo "::warning::premium components unavailable or checksum mismatch; building with fallback visuals"
fi
