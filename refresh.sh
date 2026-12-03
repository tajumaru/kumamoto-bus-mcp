#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
exec 9>data/.refresh.lock
flock 9
stage=$(mktemp -d data/.refresh.XXXXXX)
trap 'rm -rf -- "$stage"' EXIT
for slug in kumabus toshibus sankobus dentetsu; do
    curl --fail --silent --show-error --location --retry 2 --max-time 120 \
        "https://km.bus-vision.jp/gtfs/$slug/gtfsFeed" -o "$stage/$slug.zip"
done
.venv/bin/python build_db.py --input "$stage"
mv -- "$stage"/*.zip data/
