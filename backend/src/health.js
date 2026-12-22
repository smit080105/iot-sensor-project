const express = require("express");
const pool = require("./db");
const { isMqttConnected } = require("./mqttState");

const router = express.Router();
const startedAt = new Date().toISOString();
const version = process.env.APP_VERSION || require("../package.json").version;

async function checkDatabase() {
  const started = Date.now();
  try {
    await Promise.race([
      pool.query("SELECT 1"),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout after 2000ms")), 2000)),
    ]);
    return { status: "up", latency_ms: Date.now() - started };
  } catch (err) {
    return { status: "down", error: err.message };
  }
}

// Liveness: the process is running and the event loop responds. Orchestrators
// restart the container when this fails, so it must NOT depend on Postgres
// or the broker (a DB outage should not cause a restart loop).
router.get(["/", "/live"], (req, res) => {
  res.json({ status: "ok" });
});

// Readiness: every dependency needed to serve traffic is reachable.
// Returns 503 when not ready so load balancers stop routing to this instance.
router.get("/ready", async (req, res) => {
  const database = await checkDatabase();
  const mqtt = { status: isMqttConnected() ? "up" : "down" };
  const ready = database.status === "up" && mqtt.status === "up";
  res.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "not_ready",
    version,
    started_at: startedAt,
    uptime_seconds: Math.floor(process.uptime()),
    checks: { database, mqtt },
  });
});

module.exports = router;
