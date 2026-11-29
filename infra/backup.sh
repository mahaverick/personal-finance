#!/bin/sh
# Daily encrypted Postgres backup to S3-compatible object storage.
#   pg_dump | gzip | age -r <public key> -> s3://$BACKUP_BUCKET/backups/YYYY-MM-DD.sql.gz.age
# then prunes to the newest BACKUP_KEEP (default 30) objects.
#
# Credentials come from PG* environment variables (PGPASSWORD etc.), never from
# arguments, so nothing secret appears in a process listing.
# Optional BACKUP_HEALTHCHECK_URL (healthchecks.io style dead-man's-switch) is
# pinged on success and at <url>/fail on failure.
# `backup.sh --check` exits non-zero if the newest backup is not from today or
# yesterday (UTC): run it from cron on a different schedule or monitor.
#
# Runs inside the `backup` service (infra/backup/Dockerfile):
#   docker compose -f infra/compose.prod.yml --profile tools run --rm backup
# Only the age PUBLIC key is needed here; the private key stays off the server
# (restore.md). Exit status is non-zero on any failure, so cron mail/monitoring
# sees it.
set -eu
# pipefail makes a failed pg_dump fail the whole pipeline (busybox ash has it).
set -o pipefail

: "${PGHOST:?}" "${PGUSER:?}" "${PGDATABASE:?}" "${PGPASSWORD:?}" "${BACKUP_AGE_RECIPIENT:?}"
: "${STORAGE_ACCESS_KEY_ID:?}" "${STORAGE_SECRET_ACCESS_KEY:?}" "${STORAGE_REGION:?}"
BUCKET="${BACKUP_BUCKET:-${STORAGE_BUCKET:?}}"
PREFIX="${BACKUP_PREFIX:-backups}"
KEEP="${BACKUP_KEEP:-30}"

export AWS_ACCESS_KEY_ID="$STORAGE_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$STORAGE_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION="$STORAGE_REGION"
# Newer aws-cli adds checksum trailers that older S3-compatible stores reject.
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required
export AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
export AWS_CONFIG_FILE="${TMPDIR:-/tmp}/aws-config"
if [ "${STORAGE_FORCE_PATH_STYLE:-false}" = "true" ]; then
  printf '[default]\ns3 =\n  addressing_style = path\n' >"$AWS_CONFIG_FILE"
fi
s3() { aws ${STORAGE_ENDPOINT:+--endpoint-url "$STORAGE_ENDPOINT"} "$@"; }

list_backups() {
  s3 s3 ls "s3://$BUCKET/$PREFIX/" | awk '{print $4}' \
    | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}\.sql\.gz\.age$' | sort
}

if [ "${1:-}" = "--check" ]; then
  newest="$(list_backups | tail -n 1)"
  floor="$(date -u -d "@$(( $(date +%s) - 86400 ))" +%F)"
  case "$newest" in
    "") echo "check: NO backups under s3://$BUCKET/$PREFIX/" >&2; exit 1 ;;
  esac
  if [ "${newest%.sql.gz.age}" \< "$floor" ]; then
    echo "check: STALE, newest backup is $newest (need $floor or later)" >&2; exit 1
  fi
  echo "check: ok, newest backup $newest"; exit 0
fi

ping_health() {
  [ -n "${BACKUP_HEALTHCHECK_URL:-}" ] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null "$BACKUP_HEALTHCHECK_URL$1" || echo "backup: health ping failed" >&2
}
trap 'rc=$?; if [ "$rc" -eq 0 ]; then ping_health ""; else echo "backup: FAILED (exit $rc)" >&2; ping_health "/fail"; fi' EXIT

DAY="$(date -u +%F)"
KEY="$PREFIX/$DAY.sql.gz.age"
TMPKEY="$PREFIX/.partial-$DAY.age"

echo "backup: dumping to s3://$BUCKET/$KEY"
pg_dump --no-owner --no-privileges \
  | gzip -9 \
  | age -r "$BACKUP_AGE_RECIPIENT" \
  | s3 s3 cp - "s3://$BUCKET/$TMPKEY"

# An empty or missing object means the upload silently failed.
SIZE="$(s3 s3api head-object --bucket "$BUCKET" --key "$TMPKEY" --query ContentLength --output text)"
[ "$SIZE" -gt 100 ] || { echo "backup: uploaded object is only $SIZE bytes" >&2; exit 1; }
echo "backup: uploaded $SIZE bytes"
# Only a complete, non-empty upload replaces the dated key.
s3 s3 cp "s3://$BUCKET/$TMPKEY" "s3://$BUCKET/$KEY" >/dev/null
s3 s3 rm "s3://$BUCKET/$TMPKEY" >/dev/null

# Retention: names sort by date, so drop everything but the newest $KEEP.
list_backups \
  | awk -v k="$KEEP" '{a[NR]=$0} END {for (i = 1; i <= NR - k; i++) print a[i]}' \
  | while read -r old; do
      echo "backup: pruning $old"
      s3 s3 rm "s3://$BUCKET/$PREFIX/$old"
    done
echo "backup: done"
