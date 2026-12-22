const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const pinoHttp = require("pino-http");
const swaggerUi = require("swagger-ui-express");
const logger = require("./logger");
const pool = require("./db");
const { authenticateToken } = require("./middleware/auth");
const { generalLimiter, healthLimiter } = require("./middleware/rateLimit");
const { httpMetricsMiddleware, registerDatabaseGauges } = require("./observability");
const openApiSpec = require("./openapi");
const healthRouter = require("./health");
const authRouter = require("./routes/auth");
const devicesRouter = require("./routes/devices");
const sensorsRouter = require("./routes/sensors");
const debugRouter = require("./routes/debug");
const statusRouter = require("./routes/status");
const feedRouter = require("./routes/feed");
const alertsRouter = require("./routes/alerts");
const auditRouter = require("./routes/audit");
const alertRulesRouter = require("./routes/alertRules");
const deviceManagementRouter = require("./routes/deviceManagement");
const usersRouter = require("./routes/users");
const reportsRouter = require("./routes/reports");
const metricsRouter = require("./routes/metrics");

const app = express();
app.disable("x-powered-by");

// Behind a reverse proxy (nginx, Render, a cloud load balancer) the client IP
// is in X-Forwarded-For. Set TRUST_PROXY=1 (number of hops) in that case so
// rate limiting and audit logs see the real client address.
if (process.env.TRUST_PROXY) {
  const hops = Number(process.env.TRUST_PROXY);
  app.set("trust proxy", Number.isNaN(hops) ? process.env.TRUST_PROXY : hops);
}

// Request logging with a correlation id. An incoming X-Request-Id (from a
// proxy) is reused; otherwise one is generated and echoed back, so a user's
// error report can be matched to the exact server log line.
app.use(
  pinoHttp({
    logger: logger.pino,
    genReqId: (req, res) => {
      const incoming = req.headers["x-request-id"];
      const id = typeof incoming === "string" && /^[\w-]{1,100}$/.test(incoming) ? incoming : crypto.randomUUID();
      res.setHeader("X-Request-Id", id);
      return id;
    },
    customLogLevel: (req, res, err) =>
      err || res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info",
    // Health probes and metric scrapes run every few seconds; keep them out of the logs.
    autoLogging: {
      ignore: (req) => req.url.startsWith("/api/health") || req.url.startsWith("/api/metrics/prometheus"),
    },
    serializers: {
      req: (req) => ({ id: req.id, method: req.method, url: req.url }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
  })
);

app.use(httpMetricsMiddleware);
registerDatabaseGauges(pool);

// Security headers (CSP, X-Content-Type-Options, HSTS when behind TLS, etc.)
app.use(helmet());

// Only the configured frontend origin may call this API from a browser.
// credentials: true lets the browser send the httpOnly session cookie.
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN;
if (!ALLOWED_ORIGIN && process.env.NODE_ENV !== "test") {
  logger.warn(
    "[cors] ALLOWED_ORIGIN is not set — cross-origin browser requests will be blocked. " +
      "Set ALLOWED_ORIGIN in backend/.env if the frontend runs on a different origin."
  );
}
app.use(
  cors({
    origin: ALLOWED_ORIGIN || false,
    credentials: true,
    methods: ["GET", "POST", "PATCH"],
    allowedHeaders: ["Content-Type", "x-api-key", "Authorization", "X-Requested-With", "X-Request-Id"],
    exposedHeaders: ["X-Request-Id"],
  })
);

app.use(express.json({ limit: "1mb" }));

// General throttling for /api requests (disabled in test environment to avoid 429 flaky tests)
if (process.env.NODE_ENV !== "test") {
  app.use("/api", generalLimiter);
}

// Health checks stay public and unauthenticated:
//   /api/health, /api/health/live  -> liveness  (process up)
//   /api/health/ready              -> readiness (database + MQTT broker reachable)
app.use("/api/health", healthLimiter, healthRouter);

// Interactive API documentation. Disable with API_DOCS_ENABLED=false.
if (process.env.API_DOCS_ENABLED !== "false") {
  app.get("/api/openapi.json", (req, res) => res.json(openApiSpec));
  app.use(
    "/api/docs",
    // Swagger UI ships inline styles; relax CSP for this route only.
    helmet({ contentSecurityPolicy: { directives: { "style-src": ["'self'", "'unsafe-inline'"] } } }),
    swaggerUi.serve,
    swaggerUi.setup(openApiSpec, { customSiteTitle: "AeroMetry Gateway API" })
  );
}

// Public Authentication endpoints (Login is rate-limited via authLimiter)
app.use("/api/auth", authRouter);

// Everything else under /api requires a valid session cookie, JWT or API key.
app.use("/api", authenticateToken);

app.use("/api/devices", devicesRouter);
app.use("/api/sensors", sensorsRouter);
app.use("/api/debug", debugRouter);
app.use("/api/status", statusRouter);
app.use("/api/feed", feedRouter);
app.use("/api/alerts", alertsRouter);
app.use("/api/audit", auditRouter);
app.use("/api/alert-rules", alertRulesRouter);
app.use("/api/devices", deviceManagementRouter);
app.use("/api/users", usersRouter);
app.use("/api/reports", reportsRouter);
app.use("/api/metrics", metricsRouter);

// Unknown API routes get JSON, not Express's default HTML page.
app.use("/api", (req, res) => {
  res.status(404).json({ error: `No route for ${req.method} ${req.originalUrl}` });
});

// Last-resort error handler: log with the request id, never leak a stack trace.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Request body is not valid JSON." });
  }
  if (err.type === "entity.too.large") {
    return res.status(413).json({ error: "Request body is too large." });
  }
  (req.log || logger).error({ err }, "Unhandled request error");
  res.status(500).json({ error: "Internal server error.", request_id: req.id });
});

module.exports = app;
