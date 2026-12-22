const express = require("express");
const multer = require("multer");
const pool = require("../db");
const { syncDevicesFromCsvText } = require("../csvSync");
const { uploadLimiter } = require("../middleware/rateLimit");
const { requireAdmin } = require("../middleware/auth");
const { logAuditEvent, getClientIp } = require("../auditLogger");
const logger = require("../logger");

const router = express.Router();

// Only .csv files, capped at 1MB (a device registry is a handful of rows
// per device — 1MB is enormous headroom for that and still small enough
// that even repeated abuse can't meaningfully strain memory, since the
// whole thing is buffered in RAM via memoryStorage()).
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const looksLikeCsv =
      file.mimetype === "text/csv" ||
      file.mimetype === "application/vnd.ms-excel" ||
      file.originalname.toLowerCase().endsWith(".csv");
    if (!looksLikeCsv) {
      return cb(new Error("Only .csv files are accepted"));
    }
    cb(null, true);
  },
});

// GET /api/devices — full registry (from Postgres, kept in sync with the last uploaded CSV)
router.get("/", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT mac_address, serial_number, product_type, dongle_id, firmware_version, created_at FROM devices ORDER BY id"
    );
    res.json(result.rows);
  } catch (err) {
    logger.error("[devices] Failed to fetch devices:", err.message);
    res.status(500).json({ error: "Could not read device registry" });
  }
});

// POST /api/devices/upload — upload a devices.csv and sync the registry to it.
// This CSV IS the registry now: adds any row with a mac_address +
// dongle_id that isn't registered yet, removes any previously-registered
// device no longer in this CSV, and rejects any row missing either field.
router.post("/upload", requireAdmin, uploadLimiter, upload.single("file"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "No CSV file uploaded (expected form field 'file')" });
  }

  try {
    const csvText = req.file.buffer.toString("utf-8");
    const summary = await syncDevicesFromCsvText(csvText);

    logAuditEvent({
      userId: req.user?.id || null,
      username: req.user?.username || "admin",
      action: "CSV_UPLOAD_SYNC",
      resourceType: "DEVICE_REGISTRY",
      resourceId: req.file.originalname,
      ipAddress: getClientIp(req),
      details: {
        filename: req.file.originalname,
        added: summary.added,
        removed: summary.removed,
        rejected: summary.rejected,
        total_registered: summary.total,
      },
    });

    res.json({
      message: "CSV processed.",
      added: summary.added,
      removed: summary.removed,
      rejected: summary.rejected,
      total_registered: summary.total,
    });
  } catch (err) {
    logger.error("[devices] CSV upload failed:", err.message);
    res.status(400).json({ error: `Could not process CSV: ${err.message}` });
  }
});

// Multer errors (file too big, wrong type, etc.) throw before reaching the
// handler above — this catches them and returns a clean 400 instead of a
// raw 500 stack trace.
router.use((err, req, res, next) => {
  if (err instanceof multer.MulterError || err) {
    return res.status(400).json({ error: err.message || "Upload failed" });
  }
  next();
});

// GET /api/devices/:mac — single device lookup (kept last: it's a catch-all param route)
router.get("/:mac", async (req, res) => {
  const mac = req.params.mac.toUpperCase();
  try {
    const result = await pool.query(
      "SELECT mac_address, serial_number, product_type, dongle_id, firmware_version, created_at FROM devices WHERE mac_address = $1",
      [mac]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Device not found" });
    }
    res.json(result.rows[0]);
  } catch (err) {
    logger.error("[devices] Failed to fetch device:", err.message);
    res.status(500).json({ error: "Could not read device" });
  }
});

module.exports = router;
