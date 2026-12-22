const crypto = require("crypto");
const express = require("express");
const pool = require("../db");
const { publishDeviceCommand } = require("../mqtt");
const { requireAdmin, requireOperator } = require("../middleware/auth");
const { logAuditEvent, getClientIp } = require("../auditLogger");
const logger = require("../logger");

const router = express.Router();
const MAX_CONFIG_BYTES = 16 * 1024;

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

async function queueCommand(req, res, dongleId, command) {
  const device = await pool.query("SELECT 1 FROM devices WHERE dongle_id = $1", [dongleId]);
  if (!device.rowCount) return res.status(404).json({ error: "Device not found." });

  const commandId = crypto.randomUUID();
  const queued = await pool.query(
    `INSERT INTO device_config_commands (dongle_id, requested_by, config)
     VALUES ($1, $2, $3)
     RETURNING id, dongle_id, status, created_at`,
    [dongleId, req.user?.id || null, JSON.stringify({ ...command, command_id: commandId })]
  );
  try {
    await publishDeviceCommand(dongleId, { ...command, command_id: commandId });
    const sent = await pool.query(
      `UPDATE device_config_commands
       SET status = CASE WHEN status IN ('ACKNOWLEDGED', 'FAILED') THEN status ELSE 'SENT' END,
           delivered_at = now()
       WHERE id = $1 RETURNING id, dongle_id, status, created_at, delivered_at`,
      [queued.rows[0].id]
    );
    logAuditEvent({
      userId: req.user?.id,
      username: req.user?.username,
      action: "DEVICE_COMMAND_SENT",
      resourceType: "DEVICE",
      resourceId: dongleId,
      ipAddress: getClientIp(req),
      details: { command_id: commandId, command_type: command.type },
    });
    return res.status(202).json({ command: sent.rows[0], command_id: commandId });
  } catch (error) {
    await pool.query("UPDATE device_config_commands SET status = 'FAILED' WHERE id = $1", [queued.rows[0].id]);
    logger.error(`[devices] Could not publish command to ${dongleId}:`, error.message);
    return res.status(503).json({ error: "Could not deliver the device command; it has been marked failed." });
  }
}

async function handleQueueCommand(req, res, dongleId, command) {
  try {
    return await queueCommand(req, res, dongleId, command);
  } catch (error) {
    logger.error(`[devices] Failed to queue command for ${dongleId}:`, error.message);
    return res.status(500).json({ error: "Could not queue the device command." });
  }
}

router.get("/:dongleId/commands", requireOperator, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, dongle_id, config, status, created_at, delivered_at
       FROM device_config_commands WHERE dongle_id = $1
       ORDER BY created_at DESC LIMIT 50`,
      [req.params.dongleId]
    );
    res.json(result.rows);
  } catch (err) {
    logger.error("[devices] Failed to load command history:", err.message);
    res.status(500).json({ error: "Could not load device command history." });
  }
});

router.post("/:dongleId/config", requireOperator, async (req, res) => {
  const config = req.body?.config;
  if (
    !isPlainObject(config) ||
    !Object.keys(config).length ||
    Buffer.byteLength(JSON.stringify(config)) > MAX_CONFIG_BYTES
  ) {
    return res.status(400).json({ error: "Config must be a non-empty JSON object no larger than 16 KB." });
  }
  return handleQueueCommand(req, res, req.params.dongleId, { type: "config_update", config });
});

router.post("/:dongleId/firmware", requireAdmin, async (req, res) => {
  const { version } = req.body || {};
  const manifestUrl = process.env.FIRMWARE_MANIFEST_URL;
  if (typeof version !== "string" || !/^[A-Za-z0-9._+-]{1,100}$/.test(version)) {
    return res.status(400).json({ error: "A valid firmware version is required." });
  }
  let url;
  try {
    url = new URL(manifestUrl);
  } catch {
    return res.status(503).json({ error: "FIRMWARE_MANIFEST_URL is not configured." });
  }
  if (url.protocol !== "https:") {
    return res.status(503).json({ error: "Firmware manifest URL must use HTTPS." });
  }
  return handleQueueCommand(req, res, req.params.dongleId, {
    type: "firmware_update",
    version,
    manifest_url: url.toString(),
  });
});

module.exports = router;
