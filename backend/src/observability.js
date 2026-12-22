const client = require("prom-client");

// One registry for the whole process. Default Node.js metrics (event loop
// lag, GC, heap, open handles…) are collected automatically.
const register = new client.Registry();
register.setDefaultLabels({ service: "aerometry-backend" });
client.collectDefaultMetrics({ register, prefix: "iot_" });

const httpRequestDuration = new client.Histogram({
  name: "iot_http_request_duration_seconds",
  help: "HTTP request latency by method, route and status code.",
  labelNames: ["method", "route", "status_code"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register],
});

const mqttMessagesTotal = new client.Counter({
  name: "iot_mqtt_messages_total",
  help: "MQTT messages received, by topic kind and processing outcome.",
  labelNames: ["kind", "outcome"],
  registers: [register],
});

const mqttIngestDuration = new client.Histogram({
  name: "iot_mqtt_ingest_duration_seconds",
  help: "Time to validate, store and broadcast one MQTT message.",
  labelNames: ["kind"],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
  registers: [register],
});

const sensorReadingsStored = new client.Counter({
  name: "iot_sensor_readings_stored_total",
  help: "Individual sensor readings written to the database.",
  labelNames: ["sensor_type"],
  registers: [register],
});

const mqttConnected = new client.Gauge({
  name: "iot_mqtt_connected",
  help: "1 when the backend is connected to the MQTT broker, else 0.",
  registers: [register],
});

const wsClients = new client.Gauge({
  name: "iot_websocket_clients",
  help: "Dashboard WebSocket clients currently connected.",
  registers: [register],
});

// Express middleware recording request latency. Uses the matched route
// pattern (/api/users/:id), never the raw URL, to keep label cardinality low.
function httpMetricsMiddleware(req, res, next) {
  const end = httpRequestDuration.startTimer();
  res.on("finish", () => {
    const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.baseUrl || "unmatched";
    end({ method: req.method, route, status_code: res.statusCode });
  });
  next();
}

/**
 * Registers gauges whose values come from the database at scrape time.
 * Called once with the pg pool so this module stays free of DB imports
 * (and therefore trivially unit-testable).
 */
function registerDatabaseGauges(pool) {
  const queryGauge = (name, help, sql) =>
    new client.Gauge({
      name,
      help,
      registers: [register],
      async collect() {
        try {
          const result = await pool.query(sql);
          this.set(Number(result.rows[0]?.value ?? 0));
        } catch {
          // Leave the last value; /api/health/ready reports DB outages.
        }
      },
    });

  queryGauge("iot_devices_registered", "Number of registered devices.", "SELECT COUNT(*)::int AS value FROM devices");
  queryGauge(
    "iot_devices_online",
    "Devices whose last heartbeat is newer than 5 minutes.",
    "SELECT COUNT(*)::int AS value FROM device_status WHERE updated_at > now() - interval '5 minutes'"
  );
  queryGauge(
    "iot_alerts_open",
    "Active or acknowledged alerts.",
    "SELECT COUNT(*)::int AS value FROM alerts WHERE status IN ('ACTIVE', 'ACKNOWLEDGED')"
  );
}

module.exports = {
  register,
  httpMetricsMiddleware,
  registerDatabaseGauges,
  metrics: {
    httpRequestDuration,
    mqttMessagesTotal,
    mqttIngestDuration,
    sensorReadingsStored,
    mqttConnected,
    wsClients,
  },
};
