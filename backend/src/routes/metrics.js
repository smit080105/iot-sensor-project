const express = require("express");
const os = require("os");
const pool = require("../db");
const logger = require("../logger");
const { register } = require("../observability");

const router = express.Router();

router.get("/", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM devices)::int AS devices,
        (SELECT COUNT(*) FROM sensor_readings)::bigint AS readings,
        (SELECT COUNT(*) FROM alerts WHERE status IN ('ACTIVE', 'ACKNOWLEDGED'))::int AS open_alerts
    `);
    res.json({
      ...result.rows[0],
      uptime_seconds: Math.floor(process.uptime()),
      memory_bytes: process.memoryUsage(),
      host: os.hostname(),
    });
  } catch (err) {
    logger.error("[metrics] Failed to collect metrics:", err.message);
    res.status(500).json({ error: "Could not collect application metrics." });
  }
});

// Prometheus exposition format (scrape target). Includes default Node.js
// runtime metrics, HTTP latency histograms, MQTT ingest counters and
// database-backed gauges; see src/observability.js.
router.get("/prometheus", async (req, res) => {
  try {
    res.set("Content-Type", register.contentType);
    res.send(await register.metrics());
  } catch (err) {
    logger.error("[metrics] Failed to collect Prometheus metrics:", err.message);
    res.status(500).json({ error: "Could not collect application metrics." });
  }
});

module.exports = router;
