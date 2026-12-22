# Contributing

Thanks for helping improve AeroMetry Gateway. This guide covers local setup,
the checks every change must pass, and how to submit it.

## Prerequisites

- Node.js 24 (`nvm use` picks it up from `.nvmrc`)
- Docker with Compose v2, for the full stack
- OpenSSL is **not** required: certificates are generated with `node scripts/generate-pki.js`

## Local development

```bash
# 1. Certificates for the private MQTT broker (mTLS)
node scripts/generate-pki.js

# 2. Configuration
cp docker/.env.example docker/.env        # then fill in the secrets
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env

# 3. Full stack in containers
cd docker && docker compose up --build
```

To work on one service with hot reload instead:

```bash
cd backend  && npm ci && npm run dev      # API on :4000, pretty logs
cd frontend && npm ci && npm run dev      # dashboard on :5173
```

Simulate a device with `node scripts/device-sim.js` (see `mqtt/PUBLIC_BROKER.md`).

## Checks

Run these in both `backend/` and `frontend/` before opening a pull request;
CI runs the same commands.

| Command                 | What it does                                  |
| ----------------------- | --------------------------------------------- |
| `npm run lint`          | ESLint (`npm run lint:fix` to auto-fix)       |
| `npm run format:check`  | Prettier (`npm run format` to rewrite files)  |
| `npm test`              | Unit and API tests                            |
| `npm run test:coverage` | Tests with a coverage report in `coverage/`   |
| `npm run build`         | Production bundle (frontend only)             |

The backend also has an end-to-end suite that needs a **disposable** PostgreSQL
database (it drops and recreates the schema):

```bash
docker run --rm -d --name pg-test -p 5433:5432 -e POSTGRES_PASSWORD=test postgres:16-alpine
cd backend
PGHOST=localhost PGPORT=5433 PGUSER=postgres PGPASSWORD=test PGDATABASE=postgres npm run test:db
docker stop pg-test
```

## Conventions

- **Validation:** every new endpoint or MQTT topic validates its input with a
  zod schema in `backend/src/validation.js`.
- **Logging:** use `backend/src/logger.js`, never `console.*` (ESLint enforces
  this). Never log secrets, tokens or full payloads at `info` level.
- **API calls from the UI:** go through `frontend/src/api.js` so the session
  cookie and CSRF header are always sent.
- **Database changes:** add a new numbered file in `database/migrations/`.
  Never edit a migration that has already been released.
- **Docs:** update `backend/src/openapi.js` when you add or change an endpoint,
  and add a line to `CHANGELOG.md` under *Unreleased*.

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/):
  `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, `ci:`.
- Keep pull requests focused on one change, and fill in the template.
- Security problems: do **not** open a public issue; follow `SECURITY.md`.
