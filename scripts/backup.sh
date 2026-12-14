#!/usr/bin/env bash
set -euo pipefail

data_dir="${DATA_DIR:-/var/lib/debian-package-build-system}"
destination="${1:?Usage: backup.sh OUTPUT.tar.gz}"
mkdir -p "$(dirname "$destination")"
tar -C "$data_dir" -czf "$destination" .
printf 'Created backup %s\n' "$destination"
