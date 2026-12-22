const { z } = require("zod");

// ---------------------------------------------------------------------------
// Shared request validation. Every schema here is the single source of truth
// for what an endpoint or MQTT topic accepts; handlers only ever see data
// that has already passed through one of these.
// ---------------------------------------------------------------------------

const ROLES = ["viewer", "operator", "admin"];

function formatIssues(error) {
  return error.issues.map((issue) => ({
    field: issue.path.join(".") || "(root)",
    message: issue.message,
  }));
}

/**
 * Express middleware factory. Validates req[source] against `schema` and
 * replaces it with the parsed (trimmed / coerced) value on success.
 * On failure responds 400 with `error` (human readable) and `details`.
 */
function validate(schema, source = "body", message) {
  return (req, res, next) => {
    const result = schema.safeParse(req[source] ?? {});
    if (!result.success) {
      const details = formatIssues(result.error);
      return res.status(400).json({
        error: message || `Invalid request ${source}: ${details.map((d) => `${d.field} ${d.message}`).join("; ")}`,
        details,
      });
    }
    // req.query is a getter in Express 5; assign defensively.
    if (source === "body") req.body = result.data;
    else req.validated = { ...(req.validated || {}), [source]: result.data };
    return next();
  };
}

// --- HTTP schemas -----------------------------------------------------------

const idParam = z.object({
  id: z.coerce.number().int().positive(),
});

const loginBody = z.object({
  identifier: z.string().trim().max(255).optional(),
  username: z.string().trim().max(255).optional(),
  email: z.string().trim().max(255).optional(),
  password: z.string().min(1).max(1024),
});

const changePasswordBody = z
  .object({
    current_password: z.string().min(1).max(1024),
    new_password: z.string().min(12).max(1024),
  })
  .refine((body) => body.current_password !== body.new_password, {
    message: "must differ from the current password",
    path: ["new_password"],
  });

const createUserBody = z.object({
  username: z.string().trim().min(3).max(50),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(255)
    .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "must be a valid email"),
  password: z.string().min(12).max(1024),
  role: z.enum(ROLES).default("viewer"),
});

const updateUserBody = z
  .object({
    role: z.enum(ROLES).optional(),
    is_active: z.boolean().optional(),
  })
  .refine((body) => body.role !== undefined || body.is_active !== undefined, {
    message: "provide role and/or is_active",
  });

const toggleRuleBody = z.object({
  enabled: z.boolean(),
});

// --- MQTT payload schemas ---------------------------------------------------
// Devices are untrusted input even after mTLS: firmware bugs, replayed or
// oversized messages must never reach the database unchecked.

const MAX_FEED_BYTES = 16 * 1024;
// Firmware sometimes sends numbers as strings ("230.50"); accept both.
const nonNegativeNumeric = z.union([
  z.number().nonnegative().finite(),
  z.string().regex(/^\d+(\.\d+)?$/, "must be a non-negative number"),
]);

const registrationPayload = z
  .object({
    mac_address: z.string().max(64).optional(),
    mac: z.string().max(64).optional(),
    macAddress: z.string().max(64).optional(),
    MAC: z.string().max(64).optional(),
    token: z.string().max(512).optional(),
  })
  .passthrough();

const telemetryPayload = z
  .object({
    mid: z.union([z.string().max(128), z.number()]).optional(),
    message_id: z.union([z.string().max(128), z.number()]).optional(),
    dongle_id: z.string().max(100).optional(),
    type: z.string().max(100).optional(),
    // Field-level checks (numeric, known sensor names) happen in extractReadings();
    // here we only require that `data`, when present, is an object.
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const statusPayload = z
  .object({
    state: z.union([z.string().max(50), z.number()]).optional(),
    status: z.union([z.string().max(50), z.number()]).optional(),
    uptime_sec: nonNegativeNumeric.optional(),
    uptimeSec: nonNegativeNumeric.optional(),
    uptime: nonNegativeNumeric.optional(),
    firmware_version: z.union([z.string().max(100), z.number()]).optional(),
    firmwareVersion: z.union([z.string().max(100), z.number()]).optional(),
  })
  .passthrough();

const feedPayload = z
  .record(z.string(), z.unknown())
  .refine((value) => Buffer.byteLength(JSON.stringify(value)) <= MAX_FEED_BYTES, {
    message: `feed payload must be at most ${MAX_FEED_BYTES} bytes`,
  });

const commandAckPayload = z
  .object({
    command_id: z.string().min(1).max(100),
    success: z.boolean(),
  })
  .passthrough();

/** Returns { ok: true, data } or { ok: false, reason } for MQTT payloads. */
function parsePayload(schema, payload) {
  const result = schema.safeParse(payload);
  if (result.success) return { ok: true, data: result.data };
  return {
    ok: false,
    reason: formatIssues(result.error)
      .map((d) => `${d.field} ${d.message}`)
      .join("; "),
  };
}

module.exports = {
  validate,
  parsePayload,
  schemas: {
    idParam,
    loginBody,
    changePasswordBody,
    createUserBody,
    updateUserBody,
    toggleRuleBody,
    registrationPayload,
    telemetryPayload,
    statusPayload,
    feedPayload,
    commandAckPayload,
  },
};
