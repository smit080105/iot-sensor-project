const express = require("express");
const os = require("os");
const pool = require("../db");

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
    console.error("[metrics] Failed to collect metrics:", err.message);
    res.status(500).json({ error: "Could not collect application metrics." });
  }
});

router.get("/prometheus", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM devices)::int AS devices,
        (SELECT COUNT(*) FROM sensor_readings)::bigint AS readings,
        (SELECT COUNT(*) FROM alerts WHERE status IN ('ACTIVE', 'ACKNOWLEDGED'))::int AS open_alerts
    `);
    const row = result.rows[0];
    const memory = process.memoryUsage();
    const metrics = [
      "# HELP iot_devices_registered Number of registered devices.",
      "# TYPE iot_devices_registered gauge",
      `iot_devices_registered ${row.devices}`,
      "# HELP iot_sensor_readings_total Number of retained sensor readings.",
      "# TYPE iot_sensor_readings_total gauge",
      `iot_sensor_readings_total ${row.readings}`,
      "# HELP iot_alerts_open Number of active or acknowledged alerts.",
      "# TYPE iot_alerts_open gauge",
      `iot_alerts_open ${row.open_alerts}`,
      "# HELP iot_process_uptime_seconds Backend process uptime.",
      "# TYPE iot_process_uptime_seconds gauge",
      `iot_process_uptime_seconds ${Math.floor(process.uptime())}`,
      "# HELP iot_process_heap_used_bytes Node.js heap used.",
      "# TYPE iot_process_heap_used_bytes gauge",
      `iot_process_heap_used_bytes ${memory.heapUsed}`,
    ];
    res.type("text/plain").send(`${metrics.join("\n")}\n`);
  } catch (err) {
    console.error("[metrics] Failed to collect Prometheus metrics:", err.message);
    res.status(500).json({ error: "Could not collect application metrics." });
  }
});

module.exports = router;
