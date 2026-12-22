const util = require("util");
const pino = require("pino");

// Structured JSON logging. In production every line is a single JSON object
// (level, time, msg, plus any bound context such as reqId), which log
// shippers like Loki, CloudWatch or Datadog can index without regex parsing.
//
// LOG_LEVEL   trace | debug | info | warn | error | fatal | silent (default: info, silent in tests)
// LOG_PRETTY  true to pretty-print for local development (needs pino-pretty)
const level = process.env.LOG_LEVEL || (process.env.NODE_ENV === "test" ? "silent" : "info");

const base = pino({
  level,
  base: { service: "aerometry-backend" },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      'req.headers["x-api-key"]',
      'res.headers["set-cookie"]',
      "*.password",
      "*.token",
    ],
    censor: "[REDACTED]",
  },
  ...(process.env.LOG_PRETTY === "true"
    ? { transport: { target: "pino-pretty", options: { colorize: true, translateTime: "SYS:HH:MM:ss" } } }
    : {}),
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Error);
}

// Accepts both pino style  logger.info({ deviceId }, "message")
// and console style        logger.info("[mqtt] stored", value, err.message)
// so call sites stay readable and nothing passed in is silently dropped.
function wrap(target, method) {
  return (...args) => {
    if (args.length === 0) return;
    if (isPlainObject(args[0])) {
      const [context, ...rest] = args;
      return target[method](context, rest.length ? util.format(...rest) : undefined);
    }
    const error = args.find((arg) => arg instanceof Error);
    const message = util.format(...args);
    return error ? target[method]({ err: error }, message) : target[method](message);
  };
}

function createLogger(target) {
  return {
    trace: wrap(target, "trace"),
    debug: wrap(target, "debug"),
    info: wrap(target, "info"),
    warn: wrap(target, "warn"),
    error: wrap(target, "error"),
    fatal: wrap(target, "fatal"),
    child: (bindings) => createLogger(target.child(bindings)),
    pino: target,
  };
}

module.exports = createLogger(base);
