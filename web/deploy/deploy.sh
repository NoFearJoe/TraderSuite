#!/bin/sh
# Publishes the site to Yandex Cloud: tests and builds, uploads the app to Object Storage, ships a new
# proxy function version and updates the API Gateway spec. Needs the `yc` CLI logged in to the right
# folder (`yc init`) and deploy/config.env (see config.env.example). Run from web/: `npm run deploy`.
set -eu

cd "$(dirname "$0")/.."
. deploy/config.env
: "${BUCKET:?}" "${FUNCTION_NAME:?}" "${FUNCTION_ID:?}" "${GATEWAY_NAME:?}" "${SERVICE_ACCOUNT_ID:?}"

npm test
npm run build
npm run build:proxy

# Hashed assets first and forever-cacheable; old ones stay, so a tab still open on the previous
# version can load its lazy chunks. The pages last, uncached, once everything they point to is there.
yc storage s3 cp dist/assets "s3://$BUCKET/assets" --recursive \
  --cache-control "public, max-age=31536000, immutable"
# The three pages' static HTML (scripts/prerender.ts) goes up under their paths, without an extension:
# `futures`, `futures/lot-calculator`, … (the gateway maps `/futures` to the object `futures`).
while read -r key file; do
  [ -n "$key" ] || continue
  yc storage s3 cp "dist/$file" "s3://$BUCKET/$key" --content-type "text/html; charset=utf-8" --cache-control "no-cache"
done < dist/routes.txt
for file in dist/*; do
  [ -f "$file" ] || continue
  name=$(basename "$file")
  # The pages above, and the routes list itself, are not served under their file names.
  if [ "$name" = routes.txt ] || grep -q " $name\$" dist/routes.txt; then continue; fi
  case "$name" in
    *.html) type="text/html; charset=utf-8" ;;
    *.webmanifest) type="application/manifest+json" ;;
    *.png) type="image/png" ;;
    *.svg) type="image/svg+xml" ;;
    *.ico) type="image/x-icon" ;;
    *.txt) type="text/plain; charset=utf-8" ;;
    *.xml) type="application/xml; charset=utf-8" ;;
    *) type="application/octet-stream" ;;
  esac
  yc storage s3 cp "$file" "s3://$BUCKET/$name" --content-type "$type" --cache-control "no-cache"
done

rm -f dist-proxy.zip
(cd dist-proxy && zip -q -r ../dist-proxy.zip .)
yc serverless function version create \
  --function-name "$FUNCTION_NAME" \
  --runtime nodejs22 \
  --entrypoint index.handler \
  --memory 256MB \
  --execution-timeout 60s \
  --source-path dist-proxy.zip
rm -f dist-proxy.zip

spec=$(mktemp)
sed -e "s|\${BUCKET}|$BUCKET|g" \
    -e "s|\${FUNCTION_ID}|$FUNCTION_ID|g" \
    -e "s|\${SERVICE_ACCOUNT_ID}|$SERVICE_ACCOUNT_ID|g" \
    deploy/api-gateway.yaml > "$spec"
yc serverless api-gateway update "$GATEWAY_NAME" --spec "$spec"
rm -f "$spec"

echo "Deployed."
