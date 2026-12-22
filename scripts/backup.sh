#!/bin/sh
set -eu

backup_dir="${1:-backups}"
timestamp="$(date +%Y%m%d-%H%M%S)"
backup_name="rapport-${timestamp}.sqlite"

mkdir -p "$backup_dir"

docker compose exec -T app python -c "import sqlite3; source = sqlite3.connect('/data/rapport.sqlite'); target = sqlite3.connect('/tmp/${backup_name}'); source.backup(target); target.close(); source.close()"
docker compose cp "app:/tmp/${backup_name}" "${backup_dir}/${backup_name}"

echo "Backup erstellt: ${backup_dir}/${backup_name}"
