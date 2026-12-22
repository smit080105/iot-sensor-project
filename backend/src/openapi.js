// OpenAPI 3.1 description of the REST API, served at /api/openapi.json and
// rendered with Swagger UI at /api/docs. Keep in step with src/routes/*.

const version = require("../package.json").version;

const json = (schema, description = "OK") => ({
  description,
  content: { "application/json": { schema } },
});
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const arrayOf = (name) => ({ type: "array", items: ref(name) });
const errors = {
  400: { $ref: "#/components/responses/BadRequest" },
  401: { $ref: "#/components/responses/Unauthorized" },
  403: { $ref: "#/components/responses/Forbidden" },
  500: { $ref: "#/components/responses/ServerError" },
};
const query = (name, description, schema = { type: "string" }, required = false) => ({
  name,
  in: "query",
  required,
  description,
  schema,
});
const path = (name, description, schema = { type: "string" }) => ({
  name,
  in: "path",
  required: true,
  description,
  schema,
});
const dateRange = [
  query("start", "Start date (YYYY-MM-DD, inclusive)", { type: "string", format: "date" }),
  query("end", "End date (YYYY-MM-DD, inclusive)", { type: "string", format: "date" }),
  query("range", "Quick range label", { type: "string", enum: ["Last 24 hrs", "Last 7 days", "Last 30 days"] }),
];
const body = (schema) => ({ required: true, content: { "application/json": { schema } } });

module.exports = {
  openapi: "3.1.0",
  info: {
    title: "AeroMetry Gateway API",
    version,
    description:
      "REST API for the AeroMetry IoT telemetry platform.\n\n" +
      "**Authentication.** Browsers sign in with `POST /api/auth/login`, which sets an httpOnly " +
      "`remonet_session` cookie. Cookie-authenticated `POST`/`PATCH` requests must also send " +
      "`X-Requested-With: XMLHttpRequest` (CSRF protection). Service integrations use the " +
      "`x-api-key` header instead.\n\n" +
      "**Live data** is pushed over a WebSocket on the same host and port (message types: " +
      "`raw-feed`, `reg-log`, `device-status`, `device-feed`, `new-alert`, `alert-acknowledged`, " +
      "`alert-resolved`, `device-command-ack`).",
  },
  servers: [{ url: "/" }],
  security: [{ sessionCookie: [] }, { apiKey: [] }],
  tags: [
    { name: "Health" },
    { name: "Auth" },
    { name: "Devices" },
    { name: "Telemetry" },
    { name: "Alerts" },
    { name: "Administration" },
    { name: "Observability" },
  ],
  paths: {
    "/api/health/live": {
      get: {
        tags: ["Health"],
        summary: "Liveness probe",
        security: [],
        responses: { 200: json({ type: "object", properties: { status: { const: "ok" } } }) },
      },
    },
    "/api/health/ready": {
      get: {
        tags: ["Health"],
        summary: "Readiness probe (database + MQTT broker)",
        security: [],
        responses: { 200: json(ref("Readiness")), 503: json(ref("Readiness"), "A dependency is down") },
      },
    },
    "/api/auth/login": {
      post: {
        tags: ["Auth"],
        summary: "Sign in and receive a session cookie",
        description: "Rate limited to 5 attempts per 15 minutes per IP.",
        security: [],
        requestBody: body({
          type: "object",
          required: ["identifier", "password"],
          properties: {
            identifier: { type: "string", description: "Username or email" },
            password: { type: "string", format: "password" },
          },
        }),
        responses: {
          200: {
            description: "Signed in. The session is in the Set-Cookie header.",
            headers: { "Set-Cookie": { schema: { type: "string" }, description: "remonet_session=…; HttpOnly" } },
            content: { "application/json": { schema: { type: "object", properties: { user: ref("User") } } } },
          },
          400: errors[400],
          401: errors[401],
          429: { description: "Too many attempts" },
        },
      },
    },
    "/api/auth/me": {
      get: {
        tags: ["Auth"],
        summary: "Current user",
        responses: { 200: json({ type: "object", properties: { user: ref("User") } }), 401: errors[401] },
      },
    },
    "/api/auth/change-password": {
      post: {
        tags: ["Auth"],
        summary: "Change own password (revokes all sessions)",
        requestBody: body({
          type: "object",
          required: ["current_password", "new_password"],
          properties: {
            current_password: { type: "string", format: "password" },
            new_password: { type: "string", format: "password", minLength: 12 },
          },
        }),
        responses: { 200: json(ref("Message")), 400: errors[400], 401: errors[401] },
      },
    },
    "/api/auth/logout": {
      post: {
        tags: ["Auth"],
        summary: "Clear the session cookie",
        security: [],
        responses: { 200: json(ref("Message")) },
      },
    },
    "/api/devices": {
      get: {
        tags: ["Devices"],
        summary: "List registered devices",
        responses: { 200: json(arrayOf("Device")), ...errors },
      },
    },
    "/api/devices/upload": {
      post: {
        tags: ["Devices"],
        summary: "Replace the device registry from a CSV file (admin)",
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: { type: "object", properties: { file: { type: "string", format: "binary" } } },
            },
          },
        },
        responses: {
          200: json({
            type: "object",
            properties: {
              added: { type: "array", items: { type: "string" } },
              removed: { type: "array", items: { type: "string" } },
              rejected: { type: "array", items: { type: "object" } },
              total: { type: "integer" },
            },
          }),
          ...errors,
        },
      },
    },
    "/api/devices/{mac}": {
      get: {
        tags: ["Devices"],
        summary: "Get one device by MAC address",
        parameters: [path("mac", "MAC address, e.g. 8C:BF:EA:1B:96:18")],
        responses: { 200: json(ref("Device")), 404: { description: "Not found" }, ...errors },
      },
    },
    "/api/devices/{dongleId}/commands": {
      get: {
        tags: ["Devices"],
        summary: "Last 50 remote commands for a device (operator)",
        parameters: [path("dongleId", "Dongle ID")],
        responses: { 200: json(arrayOf("DeviceCommand")), ...errors },
      },
    },
    "/api/devices/{dongleId}/config": {
      post: {
        tags: ["Devices"],
        summary: "Send a configuration update over MQTT (operator)",
        parameters: [path("dongleId", "Dongle ID")],
        requestBody: body({
          type: "object",
          required: ["config"],
          properties: { config: { type: "object", description: "Non-empty JSON object, at most 16 KB" } },
        }),
        responses: {
          202: json(ref("CommandQueued"), "Queued and published"),
          503: { description: "Broker unavailable" },
          ...errors,
        },
      },
    },
    "/api/devices/{dongleId}/firmware": {
      post: {
        tags: ["Devices"],
        summary: "Queue a firmware update (admin)",
        parameters: [path("dongleId", "Dongle ID")],
        requestBody: body({
          type: "object",
          required: ["version"],
          properties: { version: { type: "string", pattern: "^[A-Za-z0-9._+-]{1,100}$" } },
        }),
        responses: {
          202: json(ref("CommandQueued"), "Queued and published"),
          503: { description: "Manifest URL not configured" },
          ...errors,
        },
      },
    },
    "/api/sensors": {
      get: {
        tags: ["Telemetry"],
        summary: "Most recent readings across all devices",
        parameters: [query("limit", "Max rows (default 50, max 500)", { type: "integer", maximum: 500 })],
        responses: { 200: json(arrayOf("Reading")), ...errors },
      },
    },
    "/api/sensors/latest": {
      get: {
        tags: ["Telemetry"],
        summary: "Latest reading per sensor",
        responses: { 200: json(arrayOf("Reading")), ...errors },
      },
    },
    "/api/sensors/history": {
      get: {
        tags: ["Telemetry"],
        summary: "Readings for one device within a date range",
        parameters: [query("mac_address", "Device MAC address", { type: "string" }, true), ...dateRange],
        responses: { 200: json(arrayOf("Reading")), ...errors },
      },
    },
    "/api/status": {
      get: {
        tags: ["Telemetry"],
        summary: "Latest heartbeat per device",
        responses: { 200: json(arrayOf("DeviceStatus")), ...errors },
      },
    },
    "/api/status/{dongleId}": {
      get: {
        tags: ["Telemetry"],
        summary: "Latest heartbeat for one device",
        parameters: [path("dongleId", "Dongle ID")],
        responses: { 200: json(ref("DeviceStatus")), ...errors },
      },
    },
    "/api/status/{dongleId}/history": {
      get: {
        tags: ["Telemetry"],
        summary: "State-change history for one device",
        parameters: [path("dongleId", "Dongle ID"), ...dateRange],
        responses: { 200: json({ type: "array", items: { type: "object" } }), ...errors },
      },
    },
    "/api/feed": {
      get: {
        tags: ["Telemetry"],
        summary: "Latest free-form feed per device",
        responses: { 200: json({ type: "array", items: { type: "object" } }), ...errors },
      },
    },
    "/api/feed/{dongleId}": {
      get: {
        tags: ["Telemetry"],
        summary: "Latest free-form feed for one device",
        parameters: [path("dongleId", "Dongle ID")],
        responses: { 200: json({ type: "object" }), ...errors },
      },
    },
    "/api/reports/daily": {
      get: {
        tags: ["Telemetry"],
        summary: "Daily aggregates (min/avg/max) per sensor",
        parameters: [
          query("mac_address", "Device MAC address"),
          query("start", "Start date"),
          query("end", "End date"),
        ],
        responses: { 200: json({ type: "array", items: { type: "object" } }), ...errors },
      },
    },
    "/api/reports/export.csv": {
      get: {
        tags: ["Telemetry"],
        summary: "Download readings as CSV",
        parameters: [
          query("mac_address", "Device MAC address"),
          query("start", "Start date"),
          query("end", "End date"),
        ],
        responses: {
          200: { description: "CSV file", content: { "text/csv": { schema: { type: "string" } } } },
          ...errors,
        },
      },
    },
    "/api/alerts": {
      get: {
        tags: ["Alerts"],
        summary: "List alerts",
        parameters: [
          query("status", "Filter by status", { type: "string", enum: ["ACTIVE", "ACKNOWLEDGED", "RESOLVED"] }),
          query("dongle_id", "Filter by device"),
          query("limit", "Max rows (default 50)", { type: "integer" }),
        ],
        responses: { 200: json(arrayOf("Alert")), ...errors },
      },
    },
    "/api/alerts/summary": {
      get: {
        tags: ["Alerts"],
        summary: "Counts of open alerts by severity",
        responses: {
          200: json({
            type: "object",
            properties: {
              active_total: { type: "integer" },
              critical: { type: "integer" },
              warning: { type: "integer" },
              acknowledged: { type: "integer" },
            },
          }),
          ...errors,
        },
      },
    },
    "/api/alerts/history": {
      get: {
        tags: ["Alerts"],
        summary: "Alerts for one device within a date range",
        parameters: [query("dongle_id", "Dongle ID", { type: "string" }, true), ...dateRange],
        responses: { 200: json(arrayOf("Alert")), ...errors },
      },
    },
    "/api/alerts/{id}/acknowledge": {
      post: {
        tags: ["Alerts"],
        summary: "Acknowledge an alert (operator)",
        parameters: [path("id", "Alert id", { type: "integer", minimum: 1 })],
        responses: { 200: json(ref("Alert")), 404: { description: "Not found" }, ...errors },
      },
    },
    "/api/alerts/{id}/resolve": {
      post: {
        tags: ["Alerts"],
        summary: "Resolve an alert (operator)",
        parameters: [path("id", "Alert id", { type: "integer", minimum: 1 })],
        responses: { 200: json(ref("Alert")), 404: { description: "Not found" }, ...errors },
      },
    },
    "/api/alert-rules": {
      get: {
        tags: ["Alerts"],
        summary: "List alert threshold rules",
        responses: { 200: json(arrayOf("AlertRule")), ...errors },
      },
      post: {
        tags: ["Alerts"],
        summary: "Create or update an alert rule (admin)",
        requestBody: body(ref("AlertRuleInput")),
        responses: { 200: json(ref("AlertRule"), "Updated"), 201: json(ref("AlertRule"), "Created"), ...errors },
      },
    },
    "/api/alert-rules/{id}": {
      patch: {
        tags: ["Alerts"],
        summary: "Enable or disable a rule (admin)",
        parameters: [path("id", "Rule id", { type: "integer", minimum: 1 })],
        requestBody: body({ type: "object", required: ["enabled"], properties: { enabled: { type: "boolean" } } }),
        responses: { 200: json(ref("AlertRule")), 404: { description: "Not found" }, ...errors },
      },
    },
    "/api/users": {
      get: {
        tags: ["Administration"],
        summary: "List users (admin)",
        responses: { 200: json(arrayOf("User")), ...errors },
      },
      post: {
        tags: ["Administration"],
        summary: "Create a user (admin)",
        requestBody: body({
          type: "object",
          required: ["username", "email", "password"],
          properties: {
            username: { type: "string", minLength: 3, maxLength: 50 },
            email: { type: "string", format: "email" },
            password: { type: "string", format: "password", minLength: 12 },
            role: ref("Role"),
          },
        }),
        responses: { 201: json(ref("User"), "Created"), 409: { description: "Username or email in use" }, ...errors },
      },
    },
    "/api/users/{id}": {
      patch: {
        tags: ["Administration"],
        summary: "Change a user's role or active flag (admin)",
        parameters: [path("id", "User id", { type: "integer", minimum: 1 })],
        requestBody: body({ type: "object", properties: { role: ref("Role"), is_active: { type: "boolean" } } }),
        responses: { 200: json(ref("User")), 404: { description: "Not found" }, ...errors },
      },
    },
    "/api/audit": {
      get: {
        tags: ["Administration"],
        summary: "Audit log (admin)",
        parameters: [
          query("action", "Filter by action"),
          query("username", "Filter by user"),
          query("limit", "Max rows", { type: "integer" }),
        ],
        responses: { 200: json({ type: "array", items: { type: "object" } }), ...errors },
      },
    },
    "/api/audit/summary": {
      get: {
        tags: ["Administration"],
        summary: "Audit counts by action (admin)",
        responses: { 200: json({ type: "object" }), ...errors },
      },
    },
    "/api/debug/reg-log": {
      get: {
        tags: ["Administration"],
        summary: "Recent MQTT registration attempts (secrets redacted)",
        responses: { 200: json({ type: "array", items: { type: "object" } }), ...errors },
      },
    },
    "/api/metrics": {
      get: {
        tags: ["Observability"],
        summary: "Application metrics as JSON",
        responses: { 200: json({ type: "object" }), ...errors },
      },
    },
    "/api/metrics/prometheus": {
      get: {
        tags: ["Observability"],
        summary: "Prometheus scrape endpoint",
        responses: {
          200: { description: "Prometheus text format", content: { "text/plain": { schema: { type: "string" } } } },
          ...errors,
        },
      },
    },
  },
  components: {
    securitySchemes: {
      sessionCookie: { type: "apiKey", in: "cookie", name: "remonet_session" },
      apiKey: { type: "apiKey", in: "header", name: "x-api-key" },
    },
    responses: {
      BadRequest: json(ref("ValidationError"), "Invalid input"),
      Unauthorized: json(ref("Error"), "Missing or expired session"),
      Forbidden: json(ref("Error"), "Insufficient role, or missing CSRF header"),
      ServerError: json(ref("Error"), "Unexpected server error"),
    },
    schemas: {
      Error: { type: "object", properties: { error: { type: "string" } } },
      ValidationError: {
        type: "object",
        properties: {
          error: { type: "string" },
          details: {
            type: "array",
            items: { type: "object", properties: { field: { type: "string" }, message: { type: "string" } } },
          },
        },
      },
      Message: { type: "object", properties: { message: { type: "string" } } },
      Role: { type: "string", enum: ["viewer", "operator", "admin"] },
      User: {
        type: "object",
        properties: {
          id: { type: "integer" },
          username: { type: "string" },
          email: { type: "string" },
          role: ref("Role"),
          is_active: { type: "boolean" },
          created_at: { type: "string", format: "date-time" },
        },
      },
      Device: {
        type: "object",
        properties: {
          mac_address: { type: "string" },
          dongle_id: { type: "string" },
          serial_number: { type: "string" },
          product_type: { type: "string" },
          firmware_version: { type: ["string", "null"] },
        },
      },
      Reading: {
        type: "object",
        properties: {
          id: { type: "integer" },
          mac_address: { type: "string" },
          sensor_id: { type: "string" },
          sensor_type: { type: "string", examples: ["temperature", "humidity", "voltage"] },
          value: { type: "number" },
          unit: { type: "string" },
          received_at: { type: "string", format: "date-time" },
        },
      },
      DeviceStatus: {
        type: "object",
        properties: {
          dongle_id: { type: "string" },
          mac_address: { type: "string" },
          state: { type: "string" },
          uptime_sec: { type: ["number", "null"] },
          updated_at: { type: "string", format: "date-time" },
        },
      },
      Alert: {
        type: "object",
        properties: {
          id: { type: "integer" },
          dongle_id: { type: "string" },
          alert_type: { type: "string" },
          severity: { type: "string", enum: ["WARNING", "CRITICAL"] },
          status: { type: "string", enum: ["ACTIVE", "ACKNOWLEDGED", "RESOLVED"] },
          created_at: { type: "string", format: "date-time" },
          resolved_at: { type: ["string", "null"], format: "date-time" },
        },
      },
      AlertRuleInput: {
        type: "object",
        required: ["metric_type", "alert_type", "direction", "clear_threshold"],
        properties: {
          dongle_id: { type: ["string", "null"], description: "null = global rule" },
          metric_type: { type: "string", enum: ["temperature", "voltage", "current"] },
          alert_type: { type: "string", enum: ["HIGH_TEMPERATURE", "VOLTAGE_SURGE", "VOLTAGE_SAG", "OVERCURRENT"] },
          direction: { type: "string", enum: ["high", "low"] },
          warning_threshold: { type: ["number", "null"] },
          critical_threshold: { type: ["number", "null"] },
          clear_threshold: { type: "number" },
          unit: { type: ["string", "null"] },
        },
      },
      AlertRule: {
        allOf: [
          ref("AlertRuleInput"),
          {
            type: "object",
            properties: {
              id: { type: "integer" },
              enabled: { type: "boolean" },
              updated_at: { type: "string", format: "date-time" },
            },
          },
        ],
      },
      DeviceCommand: {
        type: "object",
        properties: {
          id: { type: "integer" },
          dongle_id: { type: "string" },
          config: { type: "object" },
          status: { type: "string", enum: ["PENDING", "SENT", "ACKNOWLEDGED", "FAILED"] },
          created_at: { type: "string", format: "date-time" },
          delivered_at: { type: ["string", "null"], format: "date-time" },
        },
      },
      CommandQueued: {
        type: "object",
        properties: { command: ref("DeviceCommand"), command_id: { type: "string", format: "uuid" } },
      },
      Readiness: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ready", "not_ready"] },
          version: { type: "string" },
          started_at: { type: "string", format: "date-time" },
          uptime_seconds: { type: "integer" },
          checks: {
            type: "object",
            properties: {
              database: { type: "object", properties: { status: { type: "string" }, latency_ms: { type: "integer" } } },
              mqtt: { type: "object", properties: { status: { type: "string" } } },
            },
          },
        },
      },
    },
  },
};
