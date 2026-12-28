#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
COMPOSE_FILE="${SCRIPT_DIR}/compose.yaml"

docker compose -f "${COMPOSE_FILE}" exec -T crumb node deploy/backup.ts

if [[ -n "${CRUMB_OFFSITE:-}" ]]; then
  DATA_DIR="${CRUMB_DATA_DIR:-${ROOT}/var}"
  rsync -a "${DATA_DIR}/backups/" "${CRUMB_OFFSITE%/}/"
fi
