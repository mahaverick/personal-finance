# personal-finance

A self-hosted finance app for a household. Both partners upload their bank and credit card
statement PDFs. The app reads them, checks every statement against its own totals, links
transfers and card payments between accounts, categorises spending, and raises card alerts:
interest charged, partial payment, a bill due soon, and a bill larger than the paying
account's balance.

| Folder | What it is |
| --- | --- |
| `api/` | Express 5 API: Drizzle/Postgres, Redis/BullMQ, S3-compatible storage. |
| `web/` | React 19 app: TanStack Router, Query and Form. |
| `parser/` | Statement parser service (Python, FastAPI, pdfplumber). See `parser/README.md`. |
| `infra/` | Production compose file, Caddy, backups and the runbook (`infra/RUNBOOK.md`). |
| `scripts/` | `backfill.py` uploads statement PDFs through the API and waits for each import. |

Supported statements today are HDFC Bank savings and HDFC credit cards. Each format is a
module in `parser/app/formats/`.

## Privacy

- Statements are encrypted at rest (AES-256-GCM). Statement passwords are encrypted too.
- Finance pages need a passkey sign-in, and sign-up is invite-only.
- Real statements and anything taken from them are never committed. The golden tests read
  them, and their expected figures, from `FINANCE_SAMPLES_DIR` and skip when absent.
- AI categorisation is off unless `ANTHROPIC_API_KEY` is set. When it is on, transaction
  descriptions are sent to Anthropic's API.

## Run dev

```bash
cd api
cp .env.example .env
pnpm install
docker compose up -d --wait   # Postgres 5443, Redis 6391, Mailpit 1035/8035, MinIO 9010/9011, observability
pnpm db:migrate
pnpm dev                      # API on :4040

cd ../web
pnpm install
pnpm dev                      # web on :5173
```

Host ports are shifted from the boilerplate defaults so this stack runs beside other local
stacks (see `api/docker-compose.yml`):

| Service | Host port |
| --- | --- |
| Postgres | 5443 |
| Redis | 6391 |
| Mailpit SMTP / web UI | 1035 / 8035 |
| MinIO S3 API / console | 9010 / 9011 |
| OTel collector OTLP / health | 4328 / 13143 |
| Tempo | 3210 |
| Grafana | 3110 |

The API default `SMTP_PORT` is 1035 to match. web e2e needs `E2E_MAILPIT_ORIGIN=http://localhost:8035`.
`pnpm gate` in each of `api/` and `web/` runs the full checks (api needs the compose stack).

## License

MIT. See `LICENSE`.
