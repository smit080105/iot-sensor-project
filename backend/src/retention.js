const pool = require("./db");
const logger = require("./logger");

const BATCH_SIZE = 5000;

async function deleteExpiredRows(table, timestampColumn, cutoff) {
  let total = 0;
  while (true) {
    const result = await pool.query(
      `WITH expired AS (
         SELECT id FROM ${table}
         WHERE ${timestampColumn} < $1
         ORDER BY ${timestampColumn}
         LIMIT $2
       )
       DELETE FROM ${table} target USING expired
       WHERE target.id = expired.id`,
      [cutoff, BATCH_SIZE]
    );
    total += result.rowCount;
    if (result.rowCount < BATCH_SIZE) return total;
  }
}

async function runRetentionCleanup(days) {
  if (!Number.isInteger(days) || days < 1) {
    throw new Error("Telemetry retention days must be a positive integer.");
  }
  const cutoff = new Date(Date.now() - days * 86400000);
  const readings = await deleteExpiredRows("sensor_readings", "received_at", cutoff);

  const history = await pool.query("DELETE FROM device_status_events WHERE recorded_at < $1", [cutoff]);
  const alerts = await pool.query("DELETE FROM alerts WHERE status = 'RESOLVED' AND resolved_at < $1", [cutoff]);
  logger.info(
    `[retention] Removed ${readings} readings, ${history.rowCount} status events, and ${alerts.rowCount} resolved alerts older than ${days} days.`
  );
}

function startRetentionJob() {
  const rawDays = process.env.TELEMETRY_RETENTION_DAYS;
  if (!rawDays || rawDays === "0") {
    logger.info("[retention] Cleanup is disabled; set TELEMETRY_RETENTION_DAYS to enable it.");
    return null;
  }
  const days = Number(rawDays);
  if (!Number.isInteger(days) || days < 1) {
    throw new Error("TELEMETRY_RETENTION_DAYS must be 0 (disabled) or a positive integer.");
  }
  const run = () =>
    runRetentionCleanup(days).catch((err) => {
      logger.error("[retention] Cleanup failed:", err.message);
    });
  const timer = setInterval(run, 24 * 60 * 60 * 1000);
  timer.unref();
  setTimeout(run, 60 * 1000).unref();
  logger.info(`[retention] Cleanup enabled with ${days}-day retention.`);
  return timer;
}

module.exports = { runRetentionCleanup, startRetentionJob };
