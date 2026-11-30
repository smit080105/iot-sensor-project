const WEBHOOK_URL = process.env.ALERT_WEBHOOK_URL;

async function notifyAlert(alert) {
  if (!WEBHOOK_URL) return;
  const url = new URL(WEBHOOK_URL);
  if (url.protocol !== "https:") {
    throw new Error("ALERT_WEBHOOK_URL must use HTTPS.");
  }

  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      event: "iot.alert",
      alert: {
        id: alert.id,
        device: alert.dongle_id,
        type: alert.alert_type,
        severity: alert.severity,
        message: alert.message,
        value: alert.reading_value,
        unit: alert.unit,
        created_at: alert.created_at,
      },
    }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    throw new Error(`Alert webhook returned HTTP ${response.status}.`);
  }
}

module.exports = { notifyAlert };
