# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Security
- **Session tokens moved out of `localStorage`.** Login now sets an `httpOnly`,
  `SameSite=Strict` cookie; the token is no longer returned in the response body,
  so a cross-site-scripting bug can no longer steal a session.
- CSRF protection: cookie-authenticated `POST`/`PATCH` requests must send
  `X-Requested-With`.
- WebSocket connections authenticate with the session cookie instead of a
  `?token=` query parameter (which leaked into access logs), and the `Origin`
  header is checked to prevent cross-site WebSocket hijacking.
- Removed `VITE_API_KEY` from the frontend configuration: `VITE_*` values are
  compiled into the public bundle.
- Upgraded dependencies with critical/high advisories (`proxy-addr`,
  `body-parser`, `multer`, `cross-spawn`) and `csv-parse` 5 → 7.
- Containers run as non-root users; nginx sends CSP, `X-Frame-Options`,
  `Referrer-Policy` and `Permissions-Policy` headers.

### Added
- Schema validation (zod) for MQTT payloads (telemetry, status, feed,
  registration, command acks) and for auth, user and alert-rule endpoints,
  with field-level error details. Oversized MQTT messages (> 64 KB) are dropped.
- Structured JSON logging (pino) with per-request correlation IDs
  (`X-Request-Id`) and secret redaction.
- Prometheus metrics via `prom-client`: HTTP latency, MQTT message outcomes and
  ingest latency, readings stored, broker connection, WebSocket clients,
  Node.js runtime.
- Optional Prometheus + Grafana stack (`docker compose --profile monitoring up`)
  with a provisioned overview dashboard.
- Liveness (`/api/health/live`) and readiness (`/api/health/ready`, checks
  PostgreSQL and the MQTT broker) endpoints.
- OpenAPI 3.1 specification and Swagger UI at `/api/docs`.
- Graceful shutdown on `SIGTERM`/`SIGINT`.
- `DATABASE_URL` and `PGSSL` support for managed PostgreSQL.
- Frontend: ESLint, Prettier, Vitest + Testing Library test suite; admin console
  is code-split; vendor bundles split for long-term caching.
- Backend: ESLint, Prettier, MQTT ingestion unit tests, and an end-to-end
  pipeline test against a real PostgreSQL database.
- CI: lint, format check, coverage, database tests, dependency audit, container
  build and Trivy image scan, CodeQL, Dependabot.
- `LICENSE`, `CONTRIBUTING.md`, issue and pull request templates.

### Fixed
- The telemetry chart crashed the dashboard with
  `ReferenceError: addMovingAverage is not defined` whenever a device was selected.
- React rules-of-hooks violation in `App.jsx` (a `useEffect` ran after an early
  return).
- `POST /api/auth/login` returned 500 instead of 400 for non-string credentials.
- `PATCH /api/users/:id` with a zero-padded id (e.g. `05`) bypassed the
  "cannot disable your own account" guard; non-numeric ids caused 500 errors on
  user, alert and alert-rule routes.
- Unknown `/api` routes and malformed JSON bodies now return JSON errors.

### Changed
- Node.js 24 LTS for CI and container images (Node 20 reached end of life).
- Per-message MQTT payload and ack logging moved from `info` to `debug`.
- The frontend container listens on port 8080 (unprivileged); compose still
  publishes it on `localhost:3000`.
- The Prometheus gauge `iot_sensor_readings_total` (a full-table `COUNT(*)` on
  every scrape) was replaced by the counter `iot_sensor_readings_stored_total`.
