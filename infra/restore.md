# Restoring a backup

Backups are `s3://<bucket>/backups/YYYY-MM-DD.sql.gz.age`: a plain-SQL
`pg_dump`, gzipped, encrypted to the age public key in `BACKUP_AGE_RECIPIENT`.
Decrypting needs the age **private key**, which is deliberately not on the
server. Fetch it from where you keep it (RUNBOOK section 3, "Backup keys, kept off the server") and
delete the copy when done.

All commands run from `infra/` on the server (or any machine with Docker and
network access to the bucket). `dc` below is
`docker compose -f compose.prod.yml` (add `--env-file .env.local` locally).

## 1. Restore into a scratch database (the drill, and the safe first step)

```sh
DAY=2026-11-28                      # the backup to restore
KEY=/path/to/age-key.txt            # the age private key file

dc up -d postgres
dc exec -T postgres psql -U household -d postgres -c 'CREATE DATABASE household_restore'

dc --profile tools run --rm -T \
  -v "$KEY":/age-key.txt:ro -e DAY="$DAY" \
  --entrypoint sh backup -c '
    set -eu; set -o pipefail
    export AWS_ACCESS_KEY_ID=$STORAGE_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY=$STORAGE_SECRET_ACCESS_KEY
    export AWS_DEFAULT_REGION=$STORAGE_REGION AWS_REQUEST_CHECKSUM_CALCULATION=when_required
    export AWS_CONFIG_FILE=/tmp/aws-config
    [ "${STORAGE_FORCE_PATH_STYLE:-false}" = true ] && printf "[default]\ns3 =\n  addressing_style = path\n" > $AWS_CONFIG_FILE
    aws ${STORAGE_ENDPOINT:+--endpoint-url $STORAGE_ENDPOINT} s3 cp \
      "s3://${BACKUP_BUCKET:-$STORAGE_BUCKET}/${BACKUP_PREFIX:-backups}/$DAY.sql.gz.age" - \
      | age -d -i /age-key.txt | gunzip \
      | PGDATABASE=household_restore psql -v ON_ERROR_STOP=1 -q
  '
```

## 2. Compare row counts with the live database

```sh
COUNTS="SELECT table_name, (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM '||quote_ident(table_name), false, true, '')))[1]::text AS rows
        FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1"
dc exec -T postgres psql -U household -d household         -Atc "$COUNTS" > /tmp/live.txt
dc exec -T postgres psql -U household -d household_restore -Atc "$COUNTS" > /tmp/restored.txt
diff /tmp/live.txt /tmp/restored.txt && echo "row counts match"
```

A difference is expected only for rows written between the backup and the
comparison (sessions, queue-driven tables). For the drill, compare right after
a fresh backup.

Then drop the scratch database: `dc exec -T postgres psql -U household -d postgres -c 'DROP DATABASE household_restore'`.

## 3. Real recovery (data lost or the VM replaced)

1. Provision the VM as in RUNBOOK sections 1-3, restore `.env` and the same
   `DATA_ENCRYPTION_KEY` (statements in the bucket are unreadable without it).
2. `dc up -d postgres`, then run step 1 but into the `household` database:
   drop and recreate it first
   (`DROP DATABASE household; CREATE DATABASE household OWNER household`) and
   set `PGDATABASE=household` in that command.
3. `dc up -d --build` to start everything. The `migrate` service finds the
   schema current and does nothing.
4. Sign in and open the finance pages; check the latest statement is present.

Statement files live in the object-storage bucket, not in the dump: the
bucket itself must survive (enable versioning on it).
