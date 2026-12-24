const fs = require("fs");
const path = require("path");
const mqtt = require("mqtt");
const pool = require("./db");
const { getDeviceByMac, getMacByDongleId } = require("./deviceRegistry");
const { broadcast } = require("./ws");
const { evaluateReadingAlerts, resolveInactivityAlert } = require("./alertEngine");
const { recordDeviceStatusEvent } = require("./statusHistory");
const { parsePayload, schemas } = require("./validation");
const { metrics } = require("./observability");
const { setMqttConnected } = require("./mqttState");
const logger = require("./logger");

// Default certificate paths (auto-resolving for local dev and Docker container)
const DEFAULT_CERTS_DIR = path.resolve(__dirname, "../../certs");
const DEFAULT_CA = path.join(DEFAULT_CERTS_DIR, "ca.crt");
const DEFAULT_CERT = path.join(DEFAULT_CERTS_DIR, "backend", "backend-service.crt");
const DEFAULT_KEY = path.join(DEFAULT_CERTS_DIR, "backend", "backend-service.key");

const MQTT_CA_CERT_PATH = process.env.MQTT_CA_CERT_PATH || (fs.existsSync(DEFAULT_CA) ? DEFAULT_CA : null);
const MQTT_CLIENT_CERT_PATH = process.env.MQTT_CLIENT_CERT_PATH || (fs.existsSync(DEFAULT_CERT) ? DEFAULT_CERT : null);
const MQTT_CLIENT_KEY_PATH = process.env.MQTT_CLIENT_KEY_PATH || (fs.existsSync(DEFAULT_KEY) ? DEFAULT_KEY : null);

// Broker choice and authentication are explicit so an unset URL can never
// silently send production traffic to a shared public broker.
const MQTT_URL = process.env.MQTT_URL;
const MQTT_BROKER_MODE = (process.env.MQTT_BROKER_MODE || "private").toLowerCase();
const MQTT_AUTH_MODE = (process.env.MQTT_AUTH_MODE || "mtls").toLowerCase();
const MQTT_USERNAME = process.env.MQTT_USERNAME;
const MQTT_PASSWORD = process.env.MQTT_PASSWORD;
const PUBLIC_TEST_BROKERS = new Set(["broker.emqx.io", "broker-cn.emqx.io"]);

// Application-level pairing secret used in addition to mTLS identity and certificate-scoped topic permissions.
const PAIRING_TOKEN = process.env.PAIRING_TOKEN;
let mqttClient = null;

// Registration is scoped to the certificate identity. The broker ACL binds
// the topic's dongle ID to the mTLS certificate CN.
const REG_TOPIC_FILTER = "device_remo/+/register";
const REG_TOPIC_RE = /^device_remo\/([^/]+)\/register$/;

// Everything else lives under device_remo/<dongle_id>/<...>. She
// publishes telemetry, status heartbeats, and free-form feed updates;
// we publish ack back once telemetry has been stored.
const TELEMETRY_TOPIC_FILTER = "device_remo/+/telemetry";
const TELEMETRY_TOPIC_RE = /^device_remo\/([^/]+)\/telemetry$/;

const STATUS_TOPIC_FILTER = "device_remo/+/status";
const STATUS_TOPIC_RE = /^device_remo\/([^/]+)\/status$/;

const FEED_TOPIC_FILTER = "device_remo/+/feed";
const FEED_TOPIC_RE = /^device_remo\/([^/]+)\/feed$/;
const COMMAND_ACK_TOPIC_FILTER = "device_remo/+/command_ack";
const COMMAND_ACK_TOPIC_RE = /^device_remo\/([^/]+)\/command_ack$/;

// Every sensor field the backend knows how to store, and the unit each
// one is recorded with. Anything NOT matched here is silently ignored.
// Her machine_monitor_sensors payload nests these under "data":
//   {"mid": "...", "dongle_id": "DNG001", "type": "machine_monitor_sensors",
//    "data": {"Temperature": 24.61, "Humidity": 76.65, "Ambient_light": 22.5,
//              "Accel_x": 0.21, "Accel_y": 0.92, "Accel_z": 0.11,
//              "Potentiometer1": 2315, ... "Potentiometer4": 4095}}
//
// Multiple aliases are listed per field because we don't fully control
// her firmware's exact field naming/casing — if a field ever goes
// missing, the first thing to check is whether the payload is using a
// spelling not listed here (log it via the "[mqtt] telemetry raw
// payload" line below and add the missing alias).
const SENSOR_FIELD_ALIASES = [
  { aliases: ["Temperature", "temperature", "temp", "Temp", "TEMPERATURE"], type: "temperature", unit: "C" },
  { aliases: ["Humidity", "humidity", "humid", "Humid", "HUMIDITY", "RH", "rh"], type: "humidity", unit: "%" },
  {
    aliases: ["Ambient_light", "ambient_light", "AmbientLight", "Ambient_Light", "ambientLight"],
    type: "ambient_light",
    unit: "lux",
  },
  { aliases: ["Accel_x", "accel_x", "Ax", "ax", "accelX"], type: "accel_x", unit: "g" },
  { aliases: ["Accel_y", "accel_y", "Ay", "ay", "accelY"], type: "accel_y", unit: "g" },
  { aliases: ["Accel_z", "accel_z", "Az", "az", "accelZ"], type: "accel_z", unit: "g" },
  { aliases: ["Gx", "gx", "gyro_x", "gyroX"], type: "gyro_x", unit: "deg/s" },
  { aliases: ["Gy", "gy", "gyro_y", "gyroY"], type: "gyro_y", unit: "deg/s" },
  { aliases: ["Gz", "gz", "gyro_z", "gyroZ"], type: "gyro_z", unit: "deg/s" },
  { aliases: ["Potentiometer1", "potentiometer1"], type: "potentiometer_1", unit: "" },
  { aliases: ["Potentiometer2", "potentiometer2"], type: "potentiometer_2", unit: "" },
  { aliases: ["Potentiometer3", "potentiometer3"], type: "potentiometer_3", unit: "" },
  { aliases: ["Potentiometer4", "potentiometer4"], type: "potentiometer_4", unit: "" },
  // "modbus" payloads nest these under data.EnergyMeter, e.g.
  //   {"mid": "...", "dongle_id": "REMO-001", "type": "modbus",
  //    "data": {"EnergyMeter": {"Voltage": "230.50", "Current": "4.12", "Power": "949.66"}}}
  // flattenDataObject() below unwraps that nesting before this table is
  // ever consulted, so these aliases don't need to know about "EnergyMeter"
  // — they just match on the leaf key name. Values arrive as strings
  // ("230.50") — coerced to numbers in extractReadings().
  { aliases: ["Voltage", "voltage", "VOLTAGE"], type: "voltage", unit: "V" },
  { aliases: ["Current", "current", "CURRENT"], type: "current", unit: "A" },
  { aliases: ["Power", "power", "POWER"], type: "power", unit: "W" },
  { aliases: ["Frequency", "frequency"], type: "frequency", unit: "Hz" },
  { aliases: ["PF", "pf", "PowerFactor", "power_factor"], type: "power_factor", unit: "" },
  { aliases: ["Energy", "energy"], type: "energy", unit: "kWh" },
];

// Some device "type"s (e.g. "modbus") nest their readings one level
// deeper under a named group, like data.EnergyMeter.Voltage instead of
// data.Voltage directly. Rather than hardcode every possible group name,
// we flatten any nested plain object one level down before matching
// aliases — so data.EnergyMeter.Voltage and a hypothetical future
// data.SomethingElse.Voltage both resolve to the same "Voltage" alias
// without new code. If two nested groups both used the same key name,
// the last one processed wins — fine for now since no real payload does
// that, but worth knowing if it ever comes up.
function flattenDataObject(obj) {
  const flat = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      Object.assign(flat, flattenDataObject(value));
    } else {
      flat[key] = value;
    }
  }
  return flat;
}

function extractReadings(dataObj) {
  const flat = flattenDataObject(dataObj);
  const readings = [];
  for (const field of SENSOR_FIELD_ALIASES) {
    for (const alias of field.aliases) {
      if (flat[alias] !== undefined && flat[alias] !== null) {
        // Some payloads (modbus/EnergyMeter) send numbers as strings
        // ("230.50") — coerce to a real number so it lands cleanly in
        // the NUMERIC column instead of relying on Postgres to guess.
        const rawValue = flat[alias];
        const numValue = typeof rawValue === "string" ? Number(rawValue) : rawValue;
        if (typeof numValue !== "number" || Number.isNaN(numValue)) {
          logger.warn(`[mqtt] Skipping ${alias}: non-numeric value`, rawValue);
          break;
        }
        readings.push({ type: field.type, value: numValue, unit: field.unit });
        break; // only take the first matching alias per field
      }
    }
  }
  return readings;
}

/** Parameterised multi-row INSERT for one telemetry message's readings. */
function buildReadingsInsert(mac, dongleId, readings) {
  const values = [];
  const tuples = readings.map((r) => {
    values.push(mac, dongleId, r.type, r.value, r.unit);
    const base = values.length - 5;
    return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`;
  });
  return {
    text:
      `INSERT INTO sensor_readings (mac_address, sensor_id, sensor_type, value, unit) VALUES ${tuples.join(", ")} ` +
      "RETURNING id, mac_address, sensor_id, sensor_type, value, unit, received_at",
    values,
  };
}

// Recent registration attempts are exposed through the dashboard. Registration secrets and raw payloads are redacted.
const MAX_LOG = 30;
const recentRegAttempts = [];
function logRegAttempt(entry) {
  const record = { time: new Date().toISOString(), ...entry };
  recentRegAttempts.unshift(record);
  if (recentRegAttempts.length > MAX_LOG) recentRegAttempts.pop();
  broadcast({ type: "reg-log", data: record });
}
function getRecentRegAttempts() {
  return recentRegAttempts;
}

function startMqttSubscriber() {
  if (!MQTT_URL) {
    throw new Error(
      "MQTT_URL is required. Configure a private broker explicitly; public test brokers must be selected deliberately."
    );
  }
  let brokerUrl;
  try {
    brokerUrl = new URL(MQTT_URL);
  } catch {
    throw new Error("MQTT_URL must be a valid mqtts:// or mqtt:// URL.");
  }
  if (!["mqtts:", "mqtt:"].includes(brokerUrl.protocol)) {
    throw new Error("MQTT_URL must use mqtts://; plaintext mqtt:// is not supported by this subscriber.");
  }
  if (brokerUrl.username || brokerUrl.password) {
    throw new Error("Do not put broker credentials in MQTT_URL. Use MQTT_USERNAME and MQTT_PASSWORD.");
  }
  if (!["private", "public-test"].includes(MQTT_BROKER_MODE)) {
    throw new Error("MQTT_BROKER_MODE must be 'private' or 'public-test'.");
  }
  if (process.env.NODE_ENV === "production" && MQTT_BROKER_MODE !== "private") {
    throw new Error("Production requires MQTT_BROKER_MODE=private.");
  }
  if (PUBLIC_TEST_BROKERS.has(brokerUrl.hostname) && MQTT_BROKER_MODE !== "public-test") {
    throw new Error(
      "broker.emqx.io is a shared public test broker. Set MQTT_BROKER_MODE=public-test only for non-production use."
    );
  }
  if (MQTT_BROKER_MODE === "public-test" && process.env.NODE_ENV === "production") {
    throw new Error("A public test broker cannot be used in production.");
  }
  if (!["mtls", "password", "none"].includes(MQTT_AUTH_MODE)) {
    throw new Error("MQTT_AUTH_MODE must be 'mtls', 'password', or 'none'.");
  }
  if (MQTT_BROKER_MODE === "private" && MQTT_AUTH_MODE === "none") {
    throw new Error("Private brokers require MQTT_AUTH_MODE=mtls or password.");
  }
  if (MQTT_AUTH_MODE === "none" && (MQTT_BROKER_MODE !== "public-test" || process.env.NODE_ENV === "production")) {
    throw new Error(
      "Unauthenticated MQTT is allowed only for an explicitly selected non-production public test broker."
    );
  }
  if (
    brokerUrl.protocol !== "mqtts:" &&
    (process.env.NODE_ENV === "production" || process.env.MQTT_ALLOW_INSECURE !== "true")
  ) {
    throw new Error("MQTT requires TLS. For local-only development, set MQTT_ALLOW_INSECURE=true explicitly.");
  }
  if (!PAIRING_TOKEN) {
    throw new Error(
      "PAIRING_TOKEN is not set — refusing to start the MQTT subscriber. " +
        "Set a long, random PAIRING_TOKEN in backend/.env (see .env.example)."
    );
  }
  if (PAIRING_TOKEN.length < 16)
    logger.warn("[mqtt] PAIRING_TOKEN is shorter than 16 characters; use a long random value.");

  const mqttOptions = {
    clientId: "backend-service-" + Math.random().toString(16).slice(2, 8),
    clean: true,
    ...(brokerUrl.protocol === "mqtts:" ? { rejectUnauthorized: true } : {}),
  };

  if (MQTT_AUTH_MODE === "mtls") {
    if (brokerUrl.protocol !== "mqtts:") throw new Error("MQTT_AUTH_MODE=mtls requires MQTT_URL=mqtts://...");
    if (!MQTT_CA_CERT_PATH || !MQTT_CLIENT_CERT_PATH || !MQTT_CLIENT_KEY_PATH) {
      throw new Error("mTLS requires MQTT_CA_CERT_PATH, MQTT_CLIENT_CERT_PATH, and MQTT_CLIENT_KEY_PATH.");
    }
    try {
      mqttOptions.ca = [fs.readFileSync(MQTT_CA_CERT_PATH)];
      mqttOptions.cert = fs.readFileSync(MQTT_CLIENT_CERT_PATH);
      mqttOptions.key = fs.readFileSync(MQTT_CLIENT_KEY_PATH);
      logger.info("[mqtt] Using mutual TLS client identity from:", MQTT_CLIENT_CERT_PATH);
    } catch (certErr) {
      logger.error("[mqtt] Failed to read mTLS certificates:", certErr.message);
      throw certErr;
    }
  } else if (MQTT_AUTH_MODE === "password") {
    if (brokerUrl.protocol !== "mqtts:") throw new Error("MQTT_AUTH_MODE=password requires MQTT_URL=mqtts://...");
    if (!MQTT_USERNAME || !MQTT_PASSWORD) {
      throw new Error("MQTT_AUTH_MODE=password requires MQTT_USERNAME and MQTT_PASSWORD.");
    }
    mqttOptions.username = MQTT_USERNAME;
    mqttOptions.password = MQTT_PASSWORD;
  } else {
    logger.warn("[mqtt] Connecting without broker authentication in public-test mode. Do not use sensitive data.");
  }

  const client = mqtt.connect(MQTT_URL, mqttOptions);
  mqttClient = client;

  client.on("connect", () => {
    setMqttConnected(true);
    logger.info(`[mqtt] connected to broker ${MQTT_URL}`);
    for (const topic of [
      REG_TOPIC_FILTER,
      TELEMETRY_TOPIC_FILTER,
      STATUS_TOPIC_FILTER,
      FEED_TOPIC_FILTER,
      COMMAND_ACK_TOPIC_FILTER,
    ]) {
      client.subscribe(topic, (err) => {
        if (err) logger.error(`[mqtt] subscribe error (${topic}):`, err.message);
        else logger.info(`[mqtt] subscribed to ${topic}`);
      });
    }
  });

  client.on("message", (topic, payloadBuf) => processMessage(client, topic, payloadBuf));

  client.on("error", (err) => {
    logger.error("[mqtt] connection error:", err.message);
  });
  client.on("close", () => setMqttConnected(false));
  client.on("offline", () => {
    setMqttConnected(false);
    logger.warn("[mqtt] broker offline; the client will keep retrying");
  });
  client.on("reconnect", () => logger.info("[mqtt] reconnecting to broker"));

  return client;
}

// Topic routing table: which handler and payload schema apply to each topic.
const ROUTES = [
  {
    kind: "register",
    re: REG_TOPIC_RE,
    schema: schemas.registrationPayload,
    handle: (c, id, p) => handleDeviceReg(c, id, p),
  },
  {
    kind: "telemetry",
    re: TELEMETRY_TOPIC_RE,
    schema: schemas.telemetryPayload,
    handle: (c, id, p) => handleTelemetry(c, id, p),
  },
  { kind: "status", re: STATUS_TOPIC_RE, schema: schemas.statusPayload, handle: (c, id, p) => handleStatus(id, p) },
  { kind: "feed", re: FEED_TOPIC_RE, schema: schemas.feedPayload, handle: (c, id, p) => handleFeed(id, p) },
  {
    kind: "command_ack",
    re: COMMAND_ACK_TOPIC_RE,
    schema: schemas.commandAckPayload,
    handle: (c, id, p) => handleCommandAck(id, p),
  },
];

const MAX_PAYLOAD_BYTES = 64 * 1024;

/**
 * Parses, validates and dispatches one MQTT message. Exported for tests.
 * Every message is counted in iot_mqtt_messages_total{kind,outcome}.
 */
async function processMessage(client, topic, payloadBuf) {
  const route = ROUTES.find((r) => r.re.test(topic));
  if (!route) return;
  const dongleId = topic.match(route.re)[1];
  const stopTimer = metrics.mqttIngestDuration.startTimer({ kind: route.kind });
  const count = (outcome) => metrics.mqttMessagesTotal.inc({ kind: route.kind, outcome });

  try {
    if (payloadBuf.length > MAX_PAYLOAD_BYTES) {
      logger.warn(`[mqtt] Dropped ${payloadBuf.length}-byte message on ${topic} (limit ${MAX_PAYLOAD_BYTES}).`);
      count("too_large");
      return;
    }

    let payload;
    try {
      payload = JSON.parse(payloadBuf.toString());
    } catch {
      logger.warn(`[mqtt] Ignored non-JSON message on ${topic}; payload omitted from logs.`);
      if (route.kind === "register") {
        logRegAttempt({ topic, raw: "[invalid JSON payload redacted]", mac: null, result: "invalid JSON" });
      }
      count("invalid_json");
      return;
    }

    const parsed = parsePayload(route.schema, payload);
    if (!parsed.ok) {
      logger.warn(`[mqtt] Rejected malformed ${route.kind} payload from ${dongleId}: ${parsed.reason}`);
      if (route.kind === "register") {
        logRegAttempt({ topic, raw: "[malformed payload redacted]", mac: null, result: "malformed payload" });
      }
      if (route.kind === "telemetry") {
        const mid = payload && typeof payload === "object" ? (payload.mid ?? null) : null;
        publishAck(client, dongleId, mid, false, "malformed payload");
      }
      count("invalid_schema");
      return;
    }

    await route.handle(client, dongleId, parsed.data);
    count("processed");
  } catch (err) {
    logger.error(`[mqtt] Unhandled error processing ${route.kind} from ${dongleId}:`, err);
    count("error");
  } finally {
    stopTimer();
  }
}

// Registration requests arrive on device_remo/<dongle_id>/register. The mTLS certificate identity and registered MAC must match.
async function handleDeviceReg(client, topicDongleId, payload) {
  const rawMac = payload.mac_address ?? payload.mac ?? payload.macAddress ?? payload.MAC ?? "";
  const mac = String(rawMac).toUpperCase();
  const token = payload.token;
  const registrationTopic = `device_remo/${topicDongleId}/register`;
  const safeRaw = JSON.stringify({ ...payload, token: token ? "[REDACTED]" : undefined });

  logger.info(`[mqtt] Registration received on ${registrationTopic}: ${safeRaw}`);
  if (!mac) {
    logRegAttempt({ topic: registrationTopic, raw: safeRaw, mac: null, result: "missing mac_address" });
    return;
  }
  if (typeof token !== "string" || token !== PAIRING_TOKEN) {
    logger.warn(`[mqtt] Registration rejected for ${mac}: invalid pairing token.`);
    logRegAttempt({ topic: registrationTopic, raw: safeRaw, mac, result: "invalid token" });
    return;
  }

  let device;
  try {
    device = await getDeviceByMac(mac);
  } catch (err) {
    logger.error(`[mqtt] DB lookup failed for ${mac}:`, err.message);
    logRegAttempt({ topic: registrationTopic, raw: safeRaw, mac, result: "db error" });
    return;
  }
  if (!device) {
    logger.warn(`[mqtt] Registration rejected for ${mac}: device is not in the uploaded registry.`);
    logRegAttempt({ topic: registrationTopic, raw: safeRaw, mac, result: "not in CSV registry" });
    return;
  }
  if (device.dongle_id !== topicDongleId) {
    logger.warn(
      `[mqtt] Registration rejected for ${mac}: certificate identity ${topicDongleId} does not match registered device ${device.dongle_id}.`
    );
    logRegAttempt({
      topic: registrationTopic,
      raw: safeRaw,
      mac,
      result: "certificate identity does not match registered device",
    });
    return;
  }

  const replyTopic = `device_remo/${topicDongleId}/register_ack`;
  const regOkPayload = {
    mac: device.mac_address,
    mac_address: device.mac_address,
    serial_number: device.serial_number,
    dongle_id: device.dongle_id,
    product_type: device.product_type,
  };
  client.publish(replyTopic, JSON.stringify(regOkPayload), { qos: 1 }, (err) => {
    if (err) logger.error(`[mqtt] Error publishing ${replyTopic}:`, err.message);
    else logger.info(`[mqtt] Successfully published ${replyTopic} (QoS 1) for ${mac}`);
  });
  logRegAttempt({
    topic: registrationTopic,
    raw: safeRaw,
    mac,
    result: "ok: registration acknowledgement sent",
    regOkPayload,
  });
}

async function handleCommandAck(dongleId, payload) {
  if (typeof payload.command_id !== "string" || typeof payload.success !== "boolean") {
    logger.warn(`[mqtt] Ignored malformed command acknowledgement from ${dongleId}.`);
    return;
  }
  try {
    const result = await pool.query(
      `UPDATE device_config_commands
       SET status = CASE WHEN $2 THEN 'ACKNOWLEDGED' ELSE 'FAILED' END,
           delivered_at = now()
       WHERE dongle_id = $1 AND config->>'command_id' = $3 AND status IN ('PENDING', 'SENT')
       RETURNING id, dongle_id, status, delivered_at`,
      [dongleId, payload.success, payload.command_id]
    );
    if (!result.rowCount) {
      logger.warn(`[mqtt] No pending command matched acknowledgement from ${dongleId}.`);
      return;
    }
    broadcast({ type: "device-command-ack", data: result.rows[0] });
  } catch (err) {
    logger.error(`[mqtt] Failed to save command acknowledgement from ${dongleId}:`, err.message);
  }
}

// Step 2: telemetry arrives on device_remo/<dongle_id>/telemetry as
// {mid, dongle_id, type, data: {...sensor fields...}}. We trust the
// dongle_id in the TOPIC (not the payload) to decide which device this
// is for — the payload's dongle_id is only cross-checked as a sanity
// warning, since topic and payload disagreeing usually means a bug on
// her side, not two different devices.
async function handleTelemetry(client, topicDongleId, payload) {
  const mid = payload.mid ?? payload.message_id ?? payload.messageId ?? payload.msg_id ?? payload.id ?? null;
  const payloadDongleId = payload.dongle_id;

  if (payloadDongleId && payloadDongleId !== topicDongleId) {
    logger.warn(
      `[mqtt] Telemetry topic dongle_id (${topicDongleId}) doesn't match payload dongle_id ` +
        `(${payloadDongleId}) — using the topic's dongle_id as the source of truth.`
    );
  }

  const mac = await getMacByDongleId(topicDongleId);

  if (!mac) {
    logger.warn(
      `[mqtt] Telemetry REJECTED — unknown dongle_id: ${topicDongleId} (not in uploaded CSV). Data not stored.`
    );
    publishAck(client, topicDongleId, mid, false, "dongle_id not registered");
    return;
  }

  // Log the raw payload every time — the fastest way to SEE exactly
  // what field names/casing her device is actually sending, in case a
  // sensor type goes missing.
  // (debug level: enable with LOG_LEVEL=debug when diagnosing firmware field names)
  logger.debug(`[mqtt] Telemetry raw payload from dongle ${topicDongleId}:`, payload);

  const dataObj = payload.data && typeof payload.data === "object" ? payload.data : payload;
  const readings = extractReadings(dataObj);

  if (readings.length === 0) {
    logger.warn(`[mqtt] Telemetry from ${mac} had no recognized sensor fields — ignored.`, payload);
    publishAck(client, topicDongleId, mid, false, "no valid sensor fields in payload");
    return;
  }

  try {
    // One multi-row INSERT: a single round-trip, and atomic, so a message is
    // either stored completely or not at all (a failed message is nacked and
    // can be resent without leaving duplicate partial rows behind).
    const { text, values } = buildReadingsInsert(mac, topicDongleId, readings);
    const { rows: storedRows } = await pool.query(text, values);
    for (const r of readings) metrics.sensorReadingsStored.inc({ sensor_type: r.type });

    logger.info(
      `[mqtt] Stored telemetry from ${mac} (dongle ${topicDongleId}): ` +
        readings.map((r) => `${r.type}=${r.value}${r.unit}`).join(", ")
    );

    publishAck(client, topicDongleId, mid, true);

    // Evaluate readings for autonomous threshold anomalies (high temp, voltage/current spikes)
    evaluateReadingAlerts(topicDongleId, mac, readings).catch((err) =>
      logger.error("[mqtt] Error evaluating alerts:", err.message)
    );

    // Push straight to any connected dashboard — this is what makes the
    // UI update instantly instead of waiting on the next poll cycle.
    broadcast({ type: "raw-feed", data: storedRows });
  } catch (err) {
    logger.error("[mqtt] Failed to store telemetry:", err.message);
    publishAck(client, topicDongleId, mid, false, "internal storage error");
  }
}

// Step 3: heartbeat arrives on device_remo/<dongle_id>/status as
// {dongle_id, state, uptime_sec}. We just keep the latest one per
// device (upsert) and push it straight to the dashboard.
async function handleStatus(dongleId, payload) {
  const mac = await getMacByDongleId(dongleId);
  if (!mac) {
    logger.warn(`[mqtt] Status REJECTED — unknown dongle_id: ${dongleId} (not in uploaded CSV).`);
    return;
  }

  const state = payload.state ?? payload.status ?? "unknown";
  const uptimeSec = payload.uptime_sec ?? payload.uptimeSec ?? payload.uptime ?? null;
  const firmwareVersion = payload.firmware_version ?? payload.firmwareVersion ?? null;

  try {
    const previousStatus = await pool.query("SELECT state FROM device_status WHERE dongle_id = $1", [dongleId]);
    const result = await pool.query(
      `INSERT INTO device_status (dongle_id, mac_address, state, uptime_sec, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (dongle_id)
       DO UPDATE SET mac_address = $2, state = $3, uptime_sec = $4, updated_at = now()
       RETURNING dongle_id, mac_address, state, uptime_sec, updated_at`,
      [dongleId, mac, state, uptimeSec]
    );
    let reportedFirmware = null;
    if (firmwareVersion !== null) {
      await pool.query("UPDATE devices SET firmware_version = $1 WHERE dongle_id = $2", [
        String(firmwareVersion).slice(0, 100),
        dongleId,
      ]);
      reportedFirmware = String(firmwareVersion).slice(0, 100);
    }
    const previousState = previousStatus.rows[0]?.state ?? null;
    if (previousState === null || previousState !== String(state)) {
      try {
        await recordDeviceStatusEvent({
          dongleId,
          macAddress: mac,
          eventType: previousState === null ? "STATE_REPORTED" : "STATE_CHANGED",
          previousState,
          state: String(state),
          uptimeSec,
        });
      } catch (historyErr) {
        logger.error("[mqtt] Failed to store device status event:", historyErr.message);
      }
    }
    logger.info(`[mqtt] Status update for ${dongleId}: state=${state}, uptime_sec=${uptimeSec}`);
    resolveInactivityAlert(dongleId).catch(() => {});
    broadcast({
      type: "device-status",
      data: { ...result.rows[0], ...(reportedFirmware ? { firmware_version: reportedFirmware } : {}) },
    });
  } catch (err) {
    logger.error("[mqtt] Failed to store device status:", err.message);
  }
}

// Step 4: free-form updates arrive on device_remo/<dongle_id>/feed. We
// don't know or enforce the shape of this payload ahead of time — we
// just store whatever keys/values she sends as JSONB and hand them to
// the dashboard as-is.
async function handleFeed(dongleId, payload) {
  const mac = await getMacByDongleId(dongleId);
  if (!mac) {
    logger.warn(`[mqtt] Feed update REJECTED — unknown dongle_id: ${dongleId} (not in uploaded CSV).`);
    return;
  }

  try {
    const result = await pool.query(
      `INSERT INTO device_feed (dongle_id, mac_address, data, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (dongle_id)
       DO UPDATE SET mac_address = $2, data = $3, updated_at = now()
       RETURNING dongle_id, mac_address, data, updated_at`,
      [dongleId, mac, JSON.stringify(payload)]
    );
    logger.info(`[mqtt] Feed update for ${dongleId}:`, payload);
    resolveInactivityAlert(dongleId).catch(() => {});
    broadcast({ type: "device-feed", data: result.rows[0] });
  } catch (err) {
    logger.error("[mqtt] Failed to store device feed:", err.message);
  }
}

// Final step: after telemetry is stored (or rejected), we publish an ack
// back on device_remo/<dongle_id>/ack in the exact shape she expects:
// {"mid": "...", "ok": true|false}. `reason` is extra — added only on
// failure — so a passing message stays byte-for-byte what's specified.
function publishAck(client, dongleId, mid, ok, reason) {
  const ackTopic = `device_remo/${dongleId}/ack`;
  const ackPayload = ok ? { mid, ok } : { mid, ok, reason };
  client.publish(ackTopic, JSON.stringify(ackPayload));
  logger.debug(`[mqtt] ack published on ${ackTopic}:`, ackPayload);
}

/** Disconnects from the broker, letting in-flight publishes finish (graceful shutdown). */
function stopMqttSubscriber() {
  return new Promise((resolve) => {
    if (!mqttClient) return resolve();
    mqttClient.end(false, {}, () => {
      setMqttConnected(false);
      resolve();
    });
  });
}

module.exports = startMqttSubscriber;
module.exports.stopMqttSubscriber = stopMqttSubscriber;
module.exports.processMessage = processMessage;
module.exports.extractReadings = extractReadings;
module.exports.buildReadingsInsert = buildReadingsInsert;
module.exports.getRecentRegAttempts = getRecentRegAttempts;
module.exports.publishDeviceCommand = (dongleId, command) =>
  new Promise((resolve, reject) => {
    if (!mqttClient || !mqttClient.connected) {
      reject(new Error("MQTT is not connected."));
      return;
    }
    const topic = `device_remo/${dongleId}/commands`;
    mqttClient.publish(topic, JSON.stringify(command), { qos: 1 }, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
