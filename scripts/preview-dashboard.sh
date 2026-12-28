#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${1:-8080}"
STAGE_DIR="$(mktemp -d)"

cleanup() {
  rm -rf "$STAGE_DIR"
}
trap cleanup EXIT

cp -R "$ROOT_DIR/dashboard/." "$STAGE_DIR/"
cp "$ROOT_DIR/contracts/openapi.yaml" "$STAGE_DIR/openapi.yaml"

echo "Serving Member System Hub Dashboard at:"
echo "  Dashboard : http://localhost:${PORT}/"
echo "  API Docs  : http://localhost:${PORT}/api-docs.html"
echo "Press Ctrl+C to stop."

python3 -m http.server "$PORT" --directory "$STAGE_DIR"
