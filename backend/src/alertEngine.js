const pool = require("./db");
const { broadcast } = require("./ws");
const { recordDeviceStatusEvent } = require("./statusHistory");
const { notifyAlert } = require("./notificationService");
const logger = require("./logger");

// Create alerts table if not exists
async function initAlertsTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS alerts (
        id            SERIAL PRIMARY KEY,
        dongle_id     VARCHAR(100) REFERENCES devices(dongle_id) ON DELETE CASCADE,
        mac_address   VARCHAR(17) REFERENCES devices(mac_address) ON DELETE CASCADE,
        alert_type    VARCHAR(50) NOT NULL,
        severity      VARCHAR(20) NOT NULL,
        message       TEXT NOT NULL,
        reading_value NUMERIC,
        unit          VARCHAR(20),
        status        VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        resolved_at   TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts (status);
      CREATE INDEX IF NOT EXISTS idx_alerts_dongle_id ON alerts (dongle_id);
      CREATE INDEX IF NOT EXISTS idx_alerts_created_at ON alerts (created_at DESC);
    `);
    logger.info("[alerts] Alerts table initialized successfully");
  } catch (err) {
    logger.error("[alerts] Failed to initialize alerts table:", err.message);
  }
}

/**
 * Check if an active/unresolved alert already exists for this device and alert type
 */
async function getActiveAlert(dongleId, alertType) {
  try {
    const res = await pool.query(
      `SELECT id, dongle_id, alert_type, severity, message, reading_value, unit, status, created_at
       FROM alerts
       WHERE dongle_id = $1 AND alert_type = $2 AND status IN ('ACTIVE', 'ACKNOWLEDGED')
       LIMIT 1`,
      [dongleId, alertType]
    );
    return res.rows[0] || null;
  } catch (err) {
    logger.error(`[alerts] Error checking active alert for ${dongleId}:`, err.message);
    return null;
  }
}

/**
 * Trigger a new alert and broadcast live over WebSocket
 */
async function triggerAlert({ dongleId, mac, alertType, severity, message, value, unit }) {
  try {
    const existing = await getActiveAlert(dongleId, alertType);
    if (existing) {
      // Don't duplicate active alerts; optionally update reading value
      return existing;
    }

    const res = await pool.query(
      `INSERT INTO alerts (dongle_id, mac_address, alert_type, severity, message, reading_value, unit, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE')
       RETURNING id, dongle_id, mac_address, alert_type, severity, message, reading_value, unit, status, created_at`,
      [dongleId, mac, alertType, severity, message, value ?? null, unit ?? null]
    );

    const alert = res.rows[0];
    if (alertType === "INACTIVITY_TIMEOUT") {
      try {
        await recordDeviceStatusEvent({
          dongleId,
          macAddress: mac,
          eventType: "OFFLINE",
          previousState: "online",
          state: "offline",
          recordedAt: alert.created_at,
        });
      } catch (historyErr) {
        logger.error("[alerts] Failed to store offline status event:", historyErr.message);
      }
    }
    logger.warn(`[alerts] Triggered ${severity} alert on ${dongleId}: ${message}`);

    // Broadcast to connected web dashboards instantly
    broadcast({ type: "new-alert", data: alert });
    notifyAlert(alert).catch((err) => {
      logger.error(`[notifications] Failed to deliver alert ${alert.id}:`, err.message);
    });
    return alert;
  } catch (err) {
    logger.error(`[alerts] Failed to insert alert for ${dongleId}:`, err.message);
    return null;
  }
}

/**
 * Auto-resolve an alert when metric returns to safe bounds or device recovers
 */
async function resolveAlert(dongleId, alertType) {
  try {
    const res = await pool.query(
      `UPDATE alerts
       SET status = 'RESOLVED', resolved_at = now()
       WHERE dongle_id = $1 AND alert_type = $2 AND status IN ('ACTIVE', 'ACKNOWLEDGED')
       RETURNING id, dongle_id, mac_address, alert_type, severity, message, status, resolved_at`,
      [dongleId, alertType]
    );

    if (res.rows.length > 0) {
      const resolvedAlert = res.rows[0];
      if (alertType === "INACTIVITY_TIMEOUT") {
        try {
          await recordDeviceStatusEvent({
            dongleId: resolvedAlert.dongle_id,
            macAddress: resolvedAlert.mac_address,
            eventType: "RECOVERED",
            previousState: "offline",
            state: "online",
            recordedAt: resolvedAlert.resolved_at,
          });
        } catch (historyErr) {
          logger.error("[alerts] Failed to store recovery status event:", historyErr.message);
        }
      }
      logger.info(`[alerts] Auto-resolved ${alertType} for ${dongleId}`);
      broadcast({ type: "alert-resolved", data: resolvedAlert });
      return resolvedAlert;
    }
  } catch (err) {
    logger.error(`[alerts] Failed to resolve alert for ${dongleId}:`, err.message);
  }
  return null;
}

/**
 * Evaluate incoming sensor readings against safety limits
 */
async function evaluateReadingAlerts(dongleId, mac, readings) {
  const defaultRules = [
    {
      metric_type: "temperature",
      alert_type: "HIGH_TEMPERATURE",
      direction: "high",
      warning_threshold: 30,
      critical_threshold: 35,
      clear_threshold: 28,
      unit: "C",
      enabled: true,
    },
    {
      metric_type: "voltage",
      alert_type: "VOLTAGE_SURGE",
      direction: "high",
      warning_threshold: null,
      critical_threshold: 250,
      clear_threshold: 245,
      unit: "V",
      enabled: true,
    },
    {
      metric_type: "voltage",
      alert_type: "VOLTAGE_SAG",
      direction: "low",
      warning_threshold: 190,
      critical_threshold: null,
      clear_threshold: 200,
      unit: "V",
      enabled: true,
    },
    {
      metric_type: "current",
      alert_type: "OVERCURRENT",
      direction: "high",
      warning_threshold: 10,
      critical_threshold: 15,
      clear_threshold: 8,
      unit: "A",
      enabled: true,
    },
  ];
  let rules = defaultRules;
  try {
    const result = await pool.query(
      `SELECT dongle_id, metric_type, alert_type, direction, warning_threshold,
              critical_threshold, clear_threshold, unit, enabled
       FROM alert_rules
       WHERE dongle_id IS NULL OR dongle_id = $1
       ORDER BY dongle_id NULLS FIRST`,
      [dongleId]
    );
    if (result.rows.length) {
      const byKey = new Map(defaultRules.map((rule) => [`${rule.metric_type}:${rule.alert_type}`, rule]));
      for (const rule of result.rows) {
        byKey.set(`${rule.metric_type}:${rule.alert_type}`, {
          ...rule,
          warning_threshold: rule.warning_threshold === null ? null : Number(rule.warning_threshold),
          critical_threshold: rule.critical_threshold === null ? null : Number(rule.critical_threshold),
          clear_threshold: Number(rule.clear_threshold),
        });
      }
      rules = [...byKey.values()];
    }
  } catch (err) {
    logger.error("[alerts] Could not load configured alert rules; applying built-in safety thresholds:", err.message);
  }

  for (const r of readings) {
    if (r.value === null || r.value === undefined || r.value === "") continue;
    const val = Number(r.value);
    if (!Number.isFinite(val)) continue;

    for (const rule of rules.filter((item) => item.metric_type === r.type)) {
      if (!rule.enabled) {
        await resolveAlert(dongleId, rule.alert_type);
        continue;
      }
      const isHigh = rule.direction === "high";
      const crossedCritical =
        rule.critical_threshold !== null && (isHigh ? val >= rule.critical_threshold : val <= rule.critical_threshold);
      const crossedWarning =
        rule.warning_threshold !== null && (isHigh ? val >= rule.warning_threshold : val <= rule.warning_threshold);
      const isClear = isHigh ? val <= rule.clear_threshold : val >= rule.clear_threshold;

      if (crossedCritical || crossedWarning) {
        const severity = crossedCritical ? "CRITICAL" : "WARNING";
        const threshold = crossedCritical ? rule.critical_threshold : rule.warning_threshold;
        await triggerAlert({
          dongleId,
          mac,
          alertType: rule.alert_type,
          severity,
          message: `${rule.alert_type.replace(/_/g, " ")}: ${r.type} reading ${val} ${r.unit || rule.unit || ""} crossed ${threshold}.`,
          value: val,
          unit: r.unit || rule.unit,
        });
      } else if (isClear) {
        await resolveAlert(dongleId, rule.alert_type);
      }
    }
  }

  // If we received telemetry, any inactivity alert for this device is now resolved
  await resolveInactivityAlert(dongleId);
}

/**
 * Clear any active inactivity watchdog alerts when a message is received
 */
async function resolveInactivityAlert(dongleId) {
  return resolveAlert(dongleId, "INACTIVITY_TIMEOUT");
}

/**
 * Watchdog: check for devices that have not sent telemetry or heartbeats in > 5 minutes
 */
async function checkInactivityWatchdog() {
  try {
    const res = await pool.query(`
      SELECT 
        d.dongle_id, 
        d.mac_address,
        GREATEST(
          COALESCE(MAX(sr.received_at), '1970-01-01'::timestamptz),
          COALESCE(MAX(ds.updated_at), '1970-01-01'::timestamptz)
        ) AS last_signal
      FROM devices d
      LEFT JOIN sensor_readings sr ON d.mac_address = sr.mac_address
      LEFT JOIN device_status ds ON d.dongle_id = ds.dongle_id
      GROUP BY d.dongle_id, d.mac_address
    `);

    const now = Date.now();
    const TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

    for (const row of res.rows) {
      const lastSignalTime = new Date(row.last_signal).getTime();
      const diff = now - lastSignalTime;

      if (diff > TIMEOUT_MS) {
        const minsOffline = Math.floor(diff / 60000);
        await triggerAlert({
          dongleId: row.dongle_id,
          mac: row.mac_address,
          alertType: "INACTIVITY_TIMEOUT",
          severity: "CRITICAL",
          message: `Device Offline Alarm: Gateway ${row.dongle_id} (${row.mac_address}) has been silent for over ${minsOffline} minutes. Check power & network connection.`,
          value: minsOffline,
          unit: "min",
        });
      }
    }
  } catch (err) {
    logger.error("[alerts] Inactivity watchdog error:", err.message);
  }
}

/**
 * Start periodic watchdog monitor (runs every 30 seconds)
 */
function startWatchdogMonitor(intervalMs = 30000) {
  logger.info("[alerts] Starting watchdog inactivity monitor (every 30s)...");
  // Initial check after 10s
  setTimeout(checkInactivityWatchdog, 10000);
  return setInterval(checkInactivityWatchdog, intervalMs);
}

module.exports = {
  initAlertsTable,
  evaluateReadingAlerts,
  resolveInactivityAlert,
  triggerAlert,
  resolveAlert,
  startWatchdogMonitor,
  checkInactivityWatchdog,
};
