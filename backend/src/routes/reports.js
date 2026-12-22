const express = require("express");
const pool = require("../db");
const logger = require("../logger");

const router = express.Router();

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function csvCell(value) {
  const text = String(value ?? "");
  const protectedText = typeof value === "string" && /^[=+\-@]/.test(text.trim()) ? `'${text}` : text;
  const safe = protectedText.replace(/"/g, '""');
  return `"${safe}"`;
}

function getDateRange(req, res) {
  const { start, end, mac_address: macAddress } = req.query;
  if (
    !isValidDate(start) ||
    !isValidDate(end) ||
    start > end ||
    (new Date(`${end}T00:00:00Z`) - new Date(`${start}T00:00:00Z`)) / 86400000 > 365
  ) {
    res.status(400).json({ error: "Provide a valid inclusive date range of no more than 366 days." });
    return null;
  }
  return { start, end, macAddress };
}

router.get("/daily", async (req, res) => {
  const range = getDateRange(req, res);
  if (!range) return;
  try {
    const result = await pool.query(
      `SELECT mac_address, sensor_type, unit, date_trunc('day', received_at)::date AS day,
              COUNT(*)::int AS samples, ROUND(AVG(value), 3) AS average,
              MIN(value) AS minimum, MAX(value) AS maximum
       FROM sensor_readings
       WHERE received_at >= $1::date AND received_at < $2::date + INTERVAL '1 day'
         AND ($3::text IS NULL OR mac_address = $3)
       GROUP BY mac_address, sensor_type, unit, date_trunc('day', received_at)
       ORDER BY day, mac_address, sensor_type`,
      [range.start, range.end, range.macAddress || null]
    );
    res.json(result.rows);
  } catch (err) {
    logger.error("[reports] Failed to generate daily report:", err.message);
    res.status(500).json({ error: "Could not generate telemetry report." });
  }
});

router.get("/export.csv", async (req, res) => {
  const range = getDateRange(req, res);
  if (!range) return;
  try {
    const result = await pool.query(
      `SELECT mac_address, sensor_id, sensor_type, value, unit, received_at
       FROM sensor_readings
       WHERE received_at >= $1::date AND received_at < $2::date + INTERVAL '1 day'
         AND ($3::text IS NULL OR mac_address = $3)
       ORDER BY received_at
       LIMIT 50001`,
      [range.start, range.end, range.macAddress || null]
    );
    if (result.rows.length > 50000) {
      return res.status(413).json({ error: "This export exceeds 50,000 rows. Narrow the date range and try again." });
    }
    const header = ["mac_address", "sensor_id", "sensor_type", "value", "unit", "received_at"];
    const lines = [header.map(csvCell).join(",")];
    for (const row of result.rows) lines.push(header.map((key) => csvCell(row[key])).join(","));
    res.set({
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="telemetry-${range.start}-${range.end}.csv"`,
    });
    res.send(lines.join("\r\n"));
  } catch (err) {
    logger.error("[reports] Failed to export telemetry:", err.message);
    res.status(500).json({ error: "Could not export telemetry report." });
  }
});

module.exports = router;
