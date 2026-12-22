require("dotenv").config();

const http = require("http");
const app = require("./app");
const pool = require("./db");
const startMqttSubscriber = require("./mqtt");
const { stopMqttSubscriber } = require("./mqtt");
const { initWebSocket, closeWebSocket } = require("./ws");
const { initUsersTable } = require("./authUtil");
const { initAlertsTable, startWatchdogMonitor } = require("./alertEngine");
const { initAuditTable } = require("./auditLogger");
const { initDeviceStatusEventsTable } = require("./statusHistory");
const { runMigrations } = require("./migrations");
const { startRetentionJob } = require("./retention");
const logger = require("./logger");

const PORT = process.env.PORT || 4000;

async function waitForDb(retries = 20, delayMs = 3000) {
  for (let i = 0; i < retries; i++) {
    try {
      await pool.query("SELECT 1");
      logger.info("[db] connected");
      return;
    } catch (err) {
      logger.info(`[db] not ready yet (attempt ${i + 1}/${retries}), retrying...`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw new Error("Could not connect to Postgres after retries");
}

async function main() {
  await waitForDb();
  await initUsersTable();
  await initAlertsTable();
  await initAuditTable();
  await initDeviceStatusEventsTable();
  await runMigrations();
  startRetentionJob();
  const watchdogTimer = startWatchdogMonitor();

  // Wrap the Express app in a plain HTTP server so the WebSocket server
  // can share the SAME port (4000) instead of needing a second one.
  const server = http.createServer(app);
  initWebSocket(server);

  // No devices are registered at startup. The devices table only ever
  // reflects the last CSV uploaded through POST /api/devices/upload —
  // that CSV is the registry the MQTT handshake reads from.
  startMqttSubscriber(); // Certificate-scoped registration + telemetry/status/feed ingestion + ACKs + WS broadcast

  server.listen(PORT, () => logger.info(`[http] backend + websocket listening on port ${PORT}`));

  registerShutdownHandlers(server, watchdogTimer);
}

// Graceful shutdown: on SIGTERM (docker stop, Kubernetes, Render deploys) stop
// accepting connections, let in-flight requests finish, then release the
// broker and database. A hard deadline prevents hanging forever.
function registerShutdownHandlers(server, watchdogTimer) {
  let shuttingDown = false;
  const SHUTDOWN_TIMEOUT_MS = Number(process.env.SHUTDOWN_TIMEOUT_MS) || 10000;

  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`[shutdown] ${signal} received, draining connections…`);
    const deadline = setTimeout(() => {
      logger.error("[shutdown] Timed out waiting for connections to close; forcing exit.");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    deadline.unref();

    try {
      if (watchdogTimer) clearInterval(watchdogTimer);
      await closeWebSocket();
      await new Promise((resolve) => server.close(resolve));
      await stopMqttSubscriber();
      await pool.end();
      logger.info("[shutdown] Clean shutdown complete.");
      process.exit(0);
    } catch (err) {
      logger.error("[shutdown] Error during shutdown:", err);
      process.exit(1);
    }
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

process.on("unhandledRejection", (reason) => {
  logger.error("[process] Unhandled promise rejection:", reason);
});

main().catch((err) => {
  logger.fatal("Fatal startup error:", err);
  process.exit(1);
});
