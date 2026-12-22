# AeroMetry Gateway

**Secure IoT telemetry platform: mTLS-authenticated MQTT ingestion, PostgreSQL storage, alerting, and a real-time React console.**

[![CI](https://github.com/smit080105/iot-sensor-project/actions/workflows/ci.yml/badge.svg)](https://github.com/smit080105/iot-sensor-project/actions/workflows/ci.yml)
[![CodeQL](https://github.com/smit080105/iot-sensor-project/actions/workflows/codeql.yml/badge.svg)](https://github.com/smit080105/iot-sensor-project/actions/workflows/codeql.yml)
![Node.js 24](https://img.shields.io/badge/node-24_LTS-339933?logo=node.js&logoColor=white)
![React 18](https://img.shields.io/badge/react-18-61DAFB?logo=react&logoColor=black)
![PostgreSQL 16](https://img.shields.io/badge/postgres-16-4169E1?logo=postgresql&logoColor=white)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Sensors (temperature, humidity, ambient light, accelerometer, gyroscope, potentiometers, energy meters) publish over a private, mutually-authenticated MQTT broker. The backend verifies each device against a CSV-managed registry, validates and stores every reading, evaluates alert rules, and pushes updates live to a role-based web console.

## Highlights

| Area | What's in place |
| --- | --- |
| **Device security** | Private PKI, per-device mTLS certificates, broker ACLs binding each certificate to its own topic namespace, pairing token, CSV registry allow-list |
| **App security** | httpOnly `SameSite=Strict` session cookies, CSRF header check, RBAC (viewer / operator / admin), rate limiting, helmet + CSP, audit log, session revocation on password or role change |
| **Data quality** | zod schemas for every HTTP body and MQTT payload, 64 KB message cap, field-alias normalisation, per-message acks |
| **Real time** | WebSocket live feed (cookie-authenticated, origin-checked) with exponential-backoff reconnects |
| **Operations** | Structured JSON logs with request IDs, Prometheus metrics + Grafana dashboard, liveness/readiness probes, graceful shutdown, migrations, retention, backups |
| **Quality** | ~120 automated tests (unit, API, React components, end-to-end against real PostgreSQL), ESLint, Prettier, CodeQL, Trivy image scans, Dependabot |
| **API** | OpenAPI 3.1 spec with Swagger UI at `/api/docs` |

---

## Architecture

```mermaid
flowchart LR
    subgraph Edge
        D1[Sensor node<br/>DNG001]
        D2[Sensor node<br/>REMO-001]
    end

    subgraph Platform["Docker network"]
        B[(Mosquitto<br/>MQTT over mTLS)]
        API[Node.js backend<br/>MQTT · REST · WebSocket]
        DB[(PostgreSQL)]
        UI[React console<br/>nginx]
        P[Prometheus]
        G[Grafana]
    end

    D1 & D2 -- "device_remo/&lt;id&gt;/telemetry · status · feed" --> B
    B -- "register_ack · ack · commands" --> D1 & D2
    B <--> API
    API <--> DB
    API -- "REST + WebSocket<br/>(session cookie)" --> UI
    P -- "/api/metrics/prometheus" --> API
    G --> P
```

### Data flow

1. **Registry sync (CSV).** An administrator uploads `devices.csv` (MAC address, serial number, product type, dongle ID). The CSV *is* the allow-list.
2. **Registration.** A device connects with its own client certificate and publishes to `device_remo/<dongle_id>/register`. The broker ACL ties that topic to the certificate's identity, and the backend checks the MAC address and pairing token against the registry before replying on `register_ack`.
3. **Telemetry.** Registered devices publish readings under `data` to `device_remo/<dongle_id>/telemetry`. Each message is schema-validated, normalised (field aliases, numeric strings), stored, checked against alert rules, acknowledged on `…/ack`, and broadcast to dashboards.
4. **Status and feed.** Heartbeats (`…/status`: state, uptime, firmware version) and free-form updates (`…/feed`) are stored and shown live.
5. **Commands.** Operators send configuration (and admins send firmware updates) to `…/commands`. Devices confirm on `…/command_ack`.

Full protocol: [`mqtt/PUBLIC_BROKER.md`](mqtt/PUBLIC_BROKER.md) · Enrolment: [`mqtt/SECURE_DEPLOYMENT.md`](mqtt/SECURE_DEPLOYMENT.md)

---

## Quick start

**Prerequisites:** Docker with Compose v2, Node.js 24 (only for the helper scripts).

```bash
# 1. Generate the private PKI (CA, broker, backend and device certificates)
node scripts/generate-pki.js

# 2. Configure: copy the template and replace every placeholder secret
cp docker/.env.example docker/.env

# 3. Start the stack
cd docker
docker compose up -d --build
docker compose ps            # wait until backend shows "healthy"
```

| Service | URL |
| --- | --- |
| Dashboard | http://localhost:3000 (sign in with `INITIAL_ADMIN_*` from `docker/.env`) |
| API docs (Swagger UI) | http://localhost:4000/api/docs |
| Readiness probe | http://localhost:4000/api/health/ready |

**Simulate a device.** Create and sign a device identity, then run the simulator against the local broker (host port 8888):

```bash
node scripts/create-device-csr.js DNG001 ./certs/devices
node scripts/sign-device-csr.js DNG001 ./certs/devices/DNG001.csr
```
```powershell
$env:MQTT_URL='mqtts://localhost:8888'
$env:PAIRING_TOKEN='<same value as PAIRING_TOKEN in docker/.env>'
node scripts/device-sim.js
```

Upload [`csv/devices.csv`](csv/devices.csv) from **Admin settings** first, so the simulated device is on the allow-list.

> For a real device, generate the private key **on the device** and send only its CSR to the CA. See [`mqtt/SECURE_DEPLOYMENT.md`](mqtt/SECURE_DEPLOYMENT.md).

### Monitoring stack (optional)

```bash
docker compose --profile monitoring up -d
```

- **Prometheus:** http://localhost:9090. It scrapes the backend with the service API key.
- **Grafana:** http://localhost:3001. Sign in as `admin` with `GRAFANA_ADMIN_PASSWORD`. The **AeroMetry Gateway — Overview** dashboard is provisioned automatically and shows broker connectivity, devices online, open alerts, MQTT throughput by outcome, ingest latency, and HTTP latency by route.

---

## Repository layout

```
.
├── backend/                      Node.js service: MQTT ingestion, REST API, WebSocket
│   ├── src/
│   │   ├── routes/               Express routers (auth, devices, sensors, alerts, users, reports…)
│   │   ├── middleware/           Authentication/RBAC and rate limiting
│   │   ├── app.js                Express app: logging, security headers, CORS, routing, errors
│   │   ├── index.js              Startup, migrations, background jobs, graceful shutdown
│   │   ├── mqtt.js               Broker client, topic routing, telemetry/status/feed handlers
│   │   ├── validation.js         zod schemas for HTTP bodies and MQTT payloads
│   │   ├── session.js            Session cookie and CSRF helpers
│   │   ├── ws.js                 WebSocket server (cookie auth, origin check, broadcast)
│   │   ├── alertEngine.js        Threshold rules, inactivity watchdog, notifications
│   │   ├── observability.js      Prometheus metrics registry
│   │   ├── health.js             Liveness and readiness probes
│   │   ├── openapi.js            OpenAPI 3.1 specification
│   │   └── logger.js             Structured logging (pino)
│   ├── tests/                    unit/ · integration/ (API) · db/ (real PostgreSQL)
│   └── Dockerfile
├── frontend/                     React 18 + Vite console
│   ├── src/
│   │   ├── components/           Dashboard panels, admin console, alerts drawer
│   │   ├── hooks/                useSession, useIoTWebSocket, useInterval
│   │   ├── utils/                Formatting, date ranges, chart series
│   │   ├── api.js                API client (session cookie + CSRF header)
│   │   └── App.jsx
│   ├── nginx.conf                Static hosting with security headers and caching
│   └── Dockerfile
├── database/                     init.sql + numbered migrations/
├── docker/                       docker-compose.yml, Mosquitto config/ACLs, monitoring/
├── mqtt/                         Protocol specification and secure deployment guide
├── scripts/                      PKI generation, CSR signing, device simulator, backups
├── csv/                          Sample device registry
└── .github/                      CI, CodeQL, Dependabot, issue/PR templates
```

---

## Security

- **Transport:** TLS 1.2/1.3 only. Mosquitto listens on container port 8883 (host 8888), and plaintext 1883 is disabled.
- **Device identity:** a private CA issues one certificate per device. Topic ACLs confine each certificate to `device_remo/<its dongle_id>/…`.
- **User sessions:** the JWT lives only in an `httpOnly`, `SameSite=Strict` cookie. Cookie-authenticated writes must send `X-Requested-With`. The WebSocket uses the same cookie and rejects foreign origins. Changing a password, role, or active flag revokes existing sessions.
- **Service access:** scripts and Prometheus use the `x-api-key` header. Never ship that key to a browser (`VITE_*` variables are public).
- **Hardening:** rate limits (general, login, upload, health), helmet/CSP, non-root containers, Trivy-scanned images, CodeQL, and Dependabot.
- **Audit trail:** logins, user and rule changes, registry uploads, and device commands are recorded and visible to administrators.

See [`SECURITY.md`](SECURITY.md) for the threat model, key rotation, and how to report a vulnerability.

---

## Features and operations

- **Alert rules.** Global defaults plus per-device overrides for high temperature, voltage surge and sag, and overcurrent, with warning, critical, and clear thresholds. Optional webhook delivery (`ALERT_WEBHOOK_URL`, HTTPS, best-effort). An inactivity watchdog raises alerts for silent devices.
- **Users and roles.** *Viewers* read data. *Operators* also acknowledge and resolve alerts and send configuration. *Administrators* also manage users, rules, the registry, and firmware commands. Passwords must be at least 12 characters, and sessions last 8 hours.
- **Reports.** Per-device CSV export for any date range (max 50,000 rows, 366 days), daily aggregates, and a 5-point moving average on charts.
- **Remote configuration.** JSON configuration goes to `device_remo/<id>/commands`, with acks on `…/command_ack`. Firmware commands require an HTTPS `FIRMWARE_MANIFEST_URL`. Devices must verify firmware signatures; this repository does not build or sign firmware.
- **Retention.** `TELEMETRY_RETENTION_DAYS` (0 = keep forever) prunes old readings, status history, and resolved alerts daily.
- **Migrations.** Numbered SQL files in `database/migrations/` run once at startup, serialised with an advisory lock.
- **Backups.** `.\scripts\backup-postgres.ps1` writes a custom-format `pg_dump` to `backups\`. Store backups encrypted and off-host, and test restores.

### Health checks

| Endpoint | Meaning | Use for |
| --- | --- | --- |
| `GET /api/health/live` | Process is up | Container restart policy |
| `GET /api/health/ready` | PostgreSQL and MQTT broker reachable (503 otherwise) | Load balancer / deploy gate |

### Logging

Logs are JSON lines (pino) with `level`, `time`, `msg`, and `reqId`. Every response carries an `X-Request-Id` header, and 500 responses include `request_id`, so a user's error report maps straight to a log line. Use `LOG_LEVEL=debug` to see raw device payloads, and `npm run dev` for pretty-printed local logs.

---

## Development

```bash
cd backend  && npm ci && npm run dev     # http://localhost:4000
cd frontend && npm ci && npm run dev     # http://localhost:5173
```

| | Backend | Frontend |
| --- | --- | --- |
| Lint | `npm run lint` | `npm run lint` |
| Format | `npm run format:check` | `npm run format:check` |
| Tests | `npm test` (unit + API) | `npm test` (Vitest + Testing Library) |
| Coverage | `npm run test:coverage` | `npm run test:coverage` |
| Real-DB tests | `npm run test:db` (disposable PostgreSQL only) | — |

CI runs all of these on every pull request, plus a dependency audit, container builds, a Trivy scan, and CodeQL. Pushing a `v*` tag publishes the images to GitHub Container Registry. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for conventions.

---

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `/api/health/ready` shows `database: down` | PostgreSQL credentials and `PGHOST`. On Render's free tier the database expires after ~30 days: recreate it and update `DATABASE_URL`. |
| `/api/health/ready` shows `mqtt: down` | Broker running? `MQTT_URL` correct? Backend certificate paths mounted? |
| Login works but you are immediately signed out | Serving over plain HTTP with `COOKIE_SECURE=true`, or frontend and API on different *sites* (use the same host, or `COOKIE_SAMESITE=none` over HTTPS). |
| Dashboard shows "link down" | `ALLOWED_ORIGIN` must exactly match the dashboard URL (scheme, host, and port). The WebSocket rejects other origins. |
| Device telemetry acked with `ok: false` | The `reason` field says why: `dongle_id not registered` (upload the CSV), `malformed payload`, or `no valid sensor fields`. |

## License

[MIT](LICENSE)
