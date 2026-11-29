# Backup tooling: pg_dump 18 (must be >= the server), age, aws-cli.
# Build context is infra/ (see compose.prod.yml).
FROM alpine:3.23
RUN apk add --no-cache postgresql18-client age aws-cli gzip curl \
 && adduser -D -u 10002 backup
COPY backup.sh /usr/local/bin/backup.sh
RUN chmod 0755 /usr/local/bin/backup.sh
USER backup
ENV HOME=/home/backup
ENTRYPOINT ["/usr/local/bin/backup.sh"]
