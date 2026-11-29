# Runbook: household finance, production

One VM runs everything with Docker Compose (`infra/compose.prod.yml`): Caddy
(the only public service: ports 80 and 443, automatic TLS, HSTS), web (nginx),
api (Express plus its BullMQ workers in the same process), parser (internal
only), Postgres 18, Redis. Backups go to an S3-compatible bucket in India.

Sections 1 to 3 and 7 are the owner's, in order. Everything else is
reference. Nothing secret is ever committed: `.env` files are gitignored.

## 1. Decide and buy (owner)

1. Provider and region in India: Mumbai (`ap-south-1` on AWS) or Bengaluru.
   Data must stay in India: the VM, the bucket and the backups.
2. VM: Ubuntu 24.04 LTS, 2 vCPU / 4 GB RAM, 40 GB or more of disk, with disk
   encryption on (provider-managed encrypted volume, or LUKS on the data
   directory). Confirm and note how; the Postgres data directory lives on it.
3. S3-compatible bucket in the same India region. Turn on versioning, block
   all public access, and create an access key limited to that bucket.
   Statement files and the `backups/` prefix share it (or set `BACKUP_BUCKET`
   to a second bucket with its own key, which is better).
4. A domain and an `A` record pointing at the VM's public IP, for example
   `finance.example.com`. Wait until `dig +short finance.example.com` shows the IP.
5. An SMTP provider (sign-in links and invitations are emailed; the API
   refuses plaintext SMTP outside local). Verify a sender address on it.
6. Cloud firewall / security group: allow inbound TCP 22, 80 and 443 only.

## 2. Harden the host (owner, as root on first login)

```sh
adduser --disabled-password --gecos "" deploy
passwd deploy            # set a strong password: sudo asks for it, SSH will not accept it
usermod -aG sudo deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
# paste your public key (one line) into:
nano /home/deploy/.ssh/authorized_keys && chown deploy:deploy /home/deploy/.ssh/authorized_keys && chmod 600 /home/deploy/.ssh/authorized_keys

# Ubuntu 24.04 includes /etc/ssh/sshd_config.d/*.conf BEFORE the rest of
# sshd_config, and the first value wins (cloud images ship 50-cloud-init.conf
# with PasswordAuthentication yes). A 00- drop-in sorts first and wins.
cat > /etc/ssh/sshd_config.d/00-hardening.conf <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
EOF
sshd -t && systemctl reload ssh
sshd -T | grep -E 'passwordauthentication|permitrootlogin|kbdinteractiveauthentication'
# expect: passwordauthentication no / permitrootlogin no / kbdinteractiveauthentication no

# BEFORE closing this root session: in a second terminal run
#   ssh deploy@<ip> 'sudo -v'     (key login, then your passwd above)
# Only when that works, continue.
ufw default deny incoming && ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw enable
apt-get update && apt-get -y install unattended-upgrades
```

Caveat: Docker publishes ports through its own iptables rules and can bypass
ufw. That is harmless here because only Caddy publishes ports, but keep the
provider's cloud firewall (section 1, step 6) as the real boundary.

Then install Docker Engine and the compose plugin from Docker's apt repository
(docs.docker.com/engine/install/ubuntu), `usermod -aG docker deploy`, and log
in as `deploy` from now on.

Encrypted volume: create the data directory on it, for example
`sudo install -d -m 700 -o 999 -g 999 /srv/household/pgdata` (uid 999 is the
postgres user in the image). That path is `PGDATA_DIR`.

## 3. Get the code and secrets onto the server (owner)

```sh
git clone <household-finance repo> ~/household-finance && cd ~/household-finance
git clone <api repo> api && git clone <web repo> web   # sibling checkouts, as in dev
cd infra && cp .env.example .env && chmod 600 .env
```

Generate and fill every secret in `.env` (each on its own, never reused):

| Variable | Command |
| --- | --- |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | `openssl rand -hex 24` (hex only: they go into URLs) |
| `JWT_ACCESS_SECRET`, `SESSION_SECRET`, `CURSOR_SECRET` | `openssl rand -hex 32` |
| `DATA_ENCRYPTION_KEY` | `openssl rand -base64 32` |

Also set `SITE_ADDRESS`, `APP_URL`, `WEB_URL`, `WEBAUTHN_RP_ID` (all your
domain), `STORAGE_*` (endpoint, region, bucket, key pair), `SMTP_*`, `MAIL_FROM`
and `PGDATA_DIR`.

### Who can sign up

The app is for one household and is invite-only. Two settings in `.env` enforce
that; keep both as `.env.example` sets them:

- `SIGNUP_ALLOWED_EMAILS`: the addresses that may get a new account,
  comma-separated. Put your own address here before your first sign-in, and
  never leave it empty: an empty or missing value lets anyone sign up. Anyone
  else gets an account only by accepting an invitation: an address a
  household has invited is always allowed. For any other new address, a
  sign-in link request gets the usual "Check your inbox" reply but no account
  is created and no email is sent, so the reply never reveals who has an
  account. Google sign-in follows the same list. Existing accounts are not
  affected.
- `SINGLE_HOUSEHOLD=true`: once the household exists, creating another one
  (`POST /tenants`) is refused with a 403 that says to ask the owner for an
  invitation.

To let a new person in, invite them from the members page; there is no need
to edit the list. Change the list only to let someone create an account
without an invitation, then `docker compose -f compose.prod.yml up -d`.

### AI categorisation and analytics stay off

- **Leave `ANTHROPIC_API_KEY` unset** until both owners have read the
  disclosure on the finance Accounts page (the "AI categorisation" card) and
  decided to turn it on. When it is set, the merchant names of lines no rule
  knows, and the household's category names, are sent to Anthropic's API.
  Amounts, dates, account details and lines that look like a payment to a
  person are never sent. The card shows whether it is on. To turn it on later,
  add the key to `.env` and run `up -d`; to turn it off, remove it and run
  `up -d` again.
- **Leave every `POSTHOG_*` variable unset.** Product analytics is not used
  in this deployment.

### Backup keys, kept off the server (do this before first use)

1. `age-keygen -o household-backup.agekey` on your own machine. Put the
   `age1...` public key in `.env` as `BACKUP_AGE_RECIPIENT`. The private key
   file never goes to the server.
2. Store the **age private key** and **`DATA_ENCRYPTION_KEY`** separately
   from each other and from the server, in a password manager and one offline
   copy. Losing `DATA_ENCRYPTION_KEY` makes every encrypted statement and saved
   statement password unreadable, even with a perfect database restore; losing
   the age key makes every backup unreadable. Back up `.env` itself the same way.

## 4. Deploy

```sh
cd ~/household-finance/infra
docker compose -f compose.prod.yml up -d --build
docker compose -f compose.prod.yml ps        # api healthy, caddy up
```

Caddy obtains the certificate on the first request to the domain. If
`up` shows api unhealthy, read `docker compose -f compose.prod.yml logs api`:
a bad or missing variable is named in the "Inconsistent environment" error.

Verify, from your own machine:

```sh
curl -sI https://finance.example.com | grep -i strict-transport   # max-age=31536000; includeSubDomains
curl -s https://finance.example.com/api/v1/status/maintenance      # 200 JSON
nmap -Pn -p- finance.example.com                                    # only 22, 80, 443 open
curl -m 5 http://finance.example.com:8000/health                    # must fail: the parser is unreachable
```

Update: `git pull` in each of the three checkouts, then the `up -d --build`
line above. Migrations run automatically (`migrate` service) before the new api starts.

## 5. Backups

Schedule the daily run on the host (as `deploy`, `crontab -e`):

```
17 2 * * *  cd $HOME/household-finance/infra && docker compose -f compose.prod.yml --profile tools run --rm -T backup >> $HOME/backup.log 2>&1
```

It writes `backups/YYYY-MM-DD.sql.gz.age` (uploaded under a temporary key and
copied to the dated key only once complete) and keeps the newest 30
(`BACKUP_KEEP`). Run it once by hand after deploying and check the object
exists, then do the restore drill (`restore.md`) right away and again every
quarter. A backup that has not been restored is not a backup.

**Know when it fails.** Output goes to `~/backup.log`, which nobody reads, so
add both of these:

1. A dead-man's-switch: create a check at healthchecks.io (or similar) with a
   1-day period and a few hours of grace, with email alerts to you, and put
   its ping URL in `.env` as `BACKUP_HEALTHCHECK_URL`. The script pings it on
   success and at `<url>/fail` on failure; a missed ping alerts you too, which
   also covers cron or the VM being down. Optional: unset, nothing is pinged.
2. A freshness check, which fails if the newest backup is older than yesterday
   (UTC). Run it by hand any time, or chain it to the same kind of ping:

   ```sh
   cd ~/household-finance/infra
   docker compose -f compose.prod.yml --profile tools run --rm -T backup --check
   # check: ok, newest backup 2026-11-28.sql.gz.age
   ```

## 6. Rotate keys

- **Secrets other than `DATA_ENCRYPTION_KEY`** (JWT, session, cursor, Redis,
  Postgres password): change in `.env`, then `up -d`. Postgres password also
  needs `ALTER USER household PASSWORD '...'` first. JWT/session rotation signs
  everyone out; that is fine.
- **`DATA_ENCRYPTION_KEY`: do not just change it.** No re-encryption
  job exists (none was checked or built), so a new key makes existing statements unreadable. Only
  rotate it with a purpose-built re-encrypt step; until then treat it as
  permanent and protect the backup copies.
- **age key**: generate a new key pair, put the new public key in `.env`, run a
  backup, keep the old private key until the last backup encrypted to it has
  aged out (30 days), then retire it.
- **Bucket key**: create a new key, update `.env`, `up -d`, delete the old key.

## 7. First users (owner, after section 4 passes)

1. Check that your address is in `SIGNUP_ALLOWED_EMAILS`. Open
   `https://<domain>`, sign up with your email (a sign-in link arrives by
   email), create the household, then add a passkey in settings.
2. Invite your partner from the members page with the **editor** role or above:
   finance writes (uploading statements, edits) require editor or above, and a
   viewer would be read-only.
3. She accepts the invitation by email and adds her own passkey.
4. Check: both of you can open the finance routes, and a session established
   only by an email link, without a passkey, is refused where the app requires
   a passkey.

## 8. Recover an account that lost every passkey

Use this when a person has lost every device that held their passkeys (for
example, a lost phone with no synced copy). Finance pages need a passkey
sign-in, so they cannot reach their data until they enrol a new one.

1. **Verify who is asking, out of band.** Talk to the person on a phone or
   video call you start, on a number you already know. Never act on an email
   or chat message alone: a request to remove someone's passkeys is exactly
   what an attacker who has their mailbox would send.
2. **Open a database shell on the server:**

   ```sh
   cd ~/household-finance/infra
   docker compose -f compose.prod.yml exec -T postgres psql -U household -d household
   ```

3. **Find the account** by its email address, and check that exactly one row
   comes back:

   ```sql
   select id, email, active from users
   where lower(email) = lower('person@example.com') and deleted_at is null;
   ```

4. **Delete the passkeys and end every session, in one transaction**
   (replace the id with the one from step 3):

   ```sql
   begin;
   delete from user_passkeys where user_id = '<user id>';
   update user_tokens set revoked_at = now()
   where user_id = '<user id>' and purpose in ('refresh', 'step_up_link')
     and revoked_at is null;
   select count(*) as passkeys_left from user_passkeys where user_id = '<user id>';
   commit;
   ```

   `passkeys_left` must be 0 before you commit. Revoking the refresh rows
   signs the account out everywhere, including any device that is lost.
   Nothing in the app audits this change, so note the date, the person and
   how you verified them in your own records.
5. **The person signs in again** by an emailed sign-in link and adds a new
   passkey in settings. Because that first passkey is added from a session
   that did not sign in by passkey, every other member of the household gets
   a security notice ("member_passkey_created"), in the app and by email.
   Tell the other members beforehand so they expect it; a notice nobody
   expected means someone else enrolled, so start this procedure again.

## 9. Local rehearsal (what was run before any server existed)

`infra/.env.local` (gitignored) points the same compose file at
`household.localhost` on 127.0.0.1:8443/8080, Caddy's internal CA, and the dev
MinIO as the bucket:

```sh
cd infra
dc() { docker compose --env-file .env.local -f compose.prod.yml "$@"; }
dc up -d --build
curl --resolve household.localhost:8443:127.0.0.1 --cacert <(dc exec -T caddy cat /data/caddy/pki/authorities/local/root.crt) -I https://household.localhost:8443/
dc down -v
```

## Troubleshooting

- `Inconsistent environment` at api start: the message lists each problem.
- Passkey refused: `WEBAUTHN_RP_ID` must equal (or be a parent of) the host in `WEB_URL`.
- Google or cookie issues behind Caddy: `TRUST_PROXY` is `1` in the compose file (one hop).
- Disk full: `docker system prune` does not touch volumes; check `PGDATA_DIR` and `docker compose logs` sizes.
