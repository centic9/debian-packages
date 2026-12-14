#!/usr/bin/env bash
set -euo pipefail

archive="${1:?Usage: restore.sh BACKUP.tar.gz}"
data_dir="${DATA_DIR:-/var/lib/debian-package-build-system}"
test -f "$archive"
mkdir -p "$data_dir"
tar -tzf "$archive" >/dev/null
tar -C "$data_dir" -xzf "$archive"
printf 'Restored %s into %s\n' "$archive" "$data_dir"
