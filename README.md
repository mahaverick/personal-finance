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

Supported files today:

- statement PDFs: HDFC Bank savings, HDFC credit cards, ICICI Bank credit cards, IDFC FIRST
  Bank savings and Axis Bank savings;
- Zerodha Console holdings exports (`.xlsx`), stored as a dated holdings snapshot per broker
  account and shown on the Holdings page.

Each format is a module in `parser/app/formats/`.

## Privacy

- Statements are encrypted at rest (AES-256-GCM). Statement passwords are encrypted too.
- Finance pages need a passkey sign-in, and sign-up is invite-only.
- Real statements and anything taken from them are never committed. The golden tests read
  them, and their expected figures, from `FINANCE_SAMPLES_DIR` and skip when absent.
- AI categorisation is off unless `ANTHROPIC_API_KEY` is set. When it is on, transaction
  descriptions are sent to Anthropic's API.

## How the repo is laid out

This is a monorepo with no shared build tool. `api/`, `web/` and `parser/` share no code, so
each keeps its own dependencies, lockfile and checks, and installs and tests on its own. The
root ties them together:

- `package.json` holds scripts that run each part's commands (below). It has no
  dependencies.
- `.githooks/` holds the git hooks. Each hook runs the matching hook in
  `<package>/.vite-hooks/`, but only for the packages your commit or push touches.
  `pnpm install` at the root, or in `api/` or `web/`, turns them on.
- `.github/workflows/` holds one workflow per part: `api.yml`, `web.yml` and `parser.yml`.
  Each runs only when its folder or its own workflow file changes. `gitleaks.yml` and
  `pr-title.yml` run on every pull request.

## Run dev

```bash
pnpm install                  # turns on the git hooks
pnpm bootstrap                # installs api, web and parser

cd api
cp .env.example .env
docker compose up -d --wait   # Postgres 5443, Redis 6391, Mailpit 1035/8035, MinIO 9010/9011, observability
pnpm db:migrate
cd ..

pnpm dev:api                  # API on :4040
pnpm dev:web                  # web on :5173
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
`pnpm gate:api`, `pnpm gate:web` and `pnpm gate:parser` run each part's full checks, and
`pnpm gate` runs all three. The api gate needs the compose stack.

## License

MIT. See `LICENSE`.
