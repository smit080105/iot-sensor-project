const express = require("express");
const pool = require("../db");
const { requireAdmin } = require("../middleware/auth");
const { logAuditEvent, getClientIp } = require("../auditLogger");
const logger = require("../logger");
const { validate, schemas } = require("../validation");

const router = express.Router();
const VALID_METRICS = new Set(["temperature", "voltage", "current"]);
const VALID_ALERT_TYPES = new Set(["HIGH_TEMPERATURE", "VOLTAGE_SURGE", "VOLTAGE_SAG", "OVERCURRENT"]);

function validateRule(body) {
  const {
    metric_type: metric,
    alert_type: alertType,
    direction,
    warning_threshold: warning,
    critical_threshold: critical,
    clear_threshold: clear,
  } = body;
  const thresholds = [warning, critical].filter((value) => value !== null && value !== undefined).map(Number);
  const numericInput = (value) =>
    typeof value === "number"
      ? Number.isFinite(value)
      : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value));
  const supportedPair = {
    temperature: ["HIGH_TEMPERATURE", "high"],
    voltage: ["VOLTAGE_SURGE", "high", "VOLTAGE_SAG", "low"],
    current: ["OVERCURRENT", "high"],
  };
  if (
    !VALID_METRICS.has(metric) ||
    !VALID_ALERT_TYPES.has(alertType) ||
    !["high", "low"].includes(direction) ||
    [warning, critical]
      .filter((value) => value !== null && value !== undefined)
      .some((value) => !numericInput(value)) ||
    !numericInput(clear) ||
    (body.dongle_id !== undefined &&
      body.dongle_id !== null &&
      (typeof body.dongle_id !== "string" || body.dongle_id.trim().length === 0 || body.dongle_id.length > 100)) ||
    (body.unit !== undefined && body.unit !== null && (typeof body.unit !== "string" || body.unit.length > 20)) ||
    (warning == null && critical == null) ||
    clear == null ||
    !supportedPair[metric].some(
      (value, index, pair) => index % 2 === 0 && value === alertType && pair[index + 1] === direction
    )
  ) {
    return "A supported metric, alert type, direction, and numeric threshold values are required.";
  }
  if (direction === "high" && Number(clear) >= Math.min(...thresholds)) {
    return "For high-direction rules, the clear threshold must be lower than warning/critical thresholds.";
  }
  if (direction === "low" && Number(clear) <= Math.max(...thresholds)) {
    return "For low-direction rules, the clear threshold must be higher than warning/critical thresholds.";
  }
  if (
    warning != null &&
    critical != null &&
    ((direction === "high" && Number(warning) >= Number(critical)) ||
      (direction === "low" && Number(warning) <= Number(critical)))
  ) {
    return "Warning and critical thresholds must increase in the alert direction.";
  }
  return null;
}

router.get("/", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, dongle_id, metric_type, alert_type, direction, warning_threshold,
              critical_threshold, clear_threshold, unit, enabled, updated_at
       FROM alert_rules
       ORDER BY dongle_id NULLS FIRST, metric_type, alert_type`
    );
    res.json(result.rows);
  } catch (err) {
    logger.error("[alert-rules] Failed to load rules:", err.message);
    res.status(500).json({ error: "Could not load alert rules." });
  }
});

router.post("/", requireAdmin, async (req, res) => {
  const invalid = validateRule(req.body);
  if (invalid) return res.status(400).json({ error: invalid });
  const {
    dongle_id: dongleId = null,
    metric_type: metric,
    alert_type: alertType,
    direction,
    warning_threshold: warning = null,
    critical_threshold: critical = null,
    clear_threshold: clear,
    unit = null,
  } = req.body;
  try {
    if (dongleId) {
      const device = await pool.query("SELECT 1 FROM devices WHERE dongle_id = $1", [dongleId]);
      if (!device.rowCount) return res.status(404).json({ error: "Device not found." });
    }
    let result = await pool.query(
      `INSERT INTO alert_rules
         (dongle_id, metric_type, alert_type, direction, warning_threshold, critical_threshold, clear_threshold, unit)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [dongleId, metric, alertType, direction, warning, critical, clear, unit]
    );
    const created = result.rowCount > 0;
    if (!created) {
      result = await pool.query(
        `UPDATE alert_rules
         SET direction = $1, warning_threshold = $2, critical_threshold = $3,
             clear_threshold = $4, unit = $5, enabled = true, updated_at = now()
         WHERE dongle_id IS NOT DISTINCT FROM $6 AND metric_type = $7 AND alert_type = $8
         RETURNING *`,
        [direction, warning, critical, clear, unit, dongleId, metric, alertType]
      );
    }
    if (!result.rowCount) return res.status(409).json({ error: "Could not apply the alert rule; retry the update." });
    logAuditEvent({
      userId: req.user?.id,
      username: req.user?.username,
      action: "ALERT_RULE_UPDATED",
      resourceType: "ALERT_RULE",
      resourceId: String(result.rows[0].id),
      ipAddress: getClientIp(req),
      details: { metric_type: metric, alert_type: alertType, dongle_id: dongleId },
    });
    res.status(created ? 201 : 200).json(result.rows[0]);
  } catch (err) {
    logger.error("[alert-rules] Failed to save rule:", err.message);
    res.status(500).json({ error: "Could not save alert rule." });
  }
});

router.patch(
  "/:id",
  requireAdmin,
  validate(schemas.idParam, "params", "Alert rule id must be a positive integer."),
  validate(schemas.toggleRuleBody, "body", "The enabled field must be a boolean."),
  async (req, res) => {
    const { enabled } = req.body;
    try {
      const result = await pool.query(
        "UPDATE alert_rules SET enabled = $1, updated_at = now() WHERE id = $2 RETURNING *",
        [enabled, req.validated.params.id]
      );
      if (!result.rowCount) return res.status(404).json({ error: "Alert rule not found." });
      res.json(result.rows[0]);
    } catch (err) {
      logger.error("[alert-rules] Failed to update rule:", err.message);
      res.status(500).json({ error: "Could not update alert rule." });
    }
  }
);

module.exports = router;
