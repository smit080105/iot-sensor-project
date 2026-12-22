const crypto = require("crypto");
const { verifyToken } = require("../authUtil");
const pool = require("../db");
const logger = require("../logger");
const { getSessionToken, isCsrfSafe } = require("../session");

const API_KEY = process.env.API_KEY || "";

function timingSafeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function isValidApiKey(candidate) {
  if (!API_KEY || !candidate) return false;
  return timingSafeEqual(candidate, API_KEY);
}

/**
 * Universal Authentication Middleware
 * Validates, in order:
 * 1. Browser session: httpOnly `remonet_session` cookie (dashboard)
 * 2. JWT bearer token: Authorization: Bearer <token> (scripts, API clients)
 * 3. Service account header: x-api-key: <API_KEY>
 *
 * Cookie-authenticated, state-changing requests must also send
 * X-Requested-With (CSRF guard, see session.js). Bearer/API-key requests
 * are not exposed to CSRF because browsers never attach them automatically.
 */
async function authenticateToken(req, res, next) {
  const authHeader = req.header("authorization");
  let token = null;
  let viaCookie = false;

  if (authHeader && authHeader.startsWith("Bearer ")) {
    token = authHeader.slice(7).trim();
  } else {
    token = getSessionToken(req);
    viaCookie = Boolean(token);
  }

  if (viaCookie && !isCsrfSafe(req)) {
    logger.warn(`[auth] Rejected ${req.method} ${req.originalUrl}: cookie session without CSRF header`);
    return res.status(403).json({ error: "Missing X-Requested-With header (CSRF protection)." });
  }

  // 1. Verify JWT Token if provided
  if (token) {
    const decoded = verifyToken(token);
    if (decoded) {
      try {
        const result = await pool.query(
          "SELECT id, username, email, role, auth_version FROM users WHERE id = $1 AND is_active = true",
          [decoded.id]
        );
        const user = result.rows[0];
        if (!user || Number(decoded.auth_version || 0) !== Number(user.auth_version)) {
          return res.status(401).json({ error: "Session expired or revoked. Please log in again." });
        }
        req.user = user;
        return next();
      } catch (err) {
        logger.error("[auth] Failed to validate current user session:", err.message);
        return res.status(503).json({ error: "Authentication service is temporarily unavailable." });
      }
    }
    logger.warn(`[auth] Rejected request to ${req.method} ${req.originalUrl} — invalid/expired JWT token`);
    return res.status(401).json({ error: "Session expired or invalid token. Please log in again." });
  }

  // 2. Fallback to API Key authentication
  const providedApiKey = req.header("x-api-key");
  if (providedApiKey && isValidApiKey(providedApiKey)) {
    req.user = { id: 0, username: "api-service", role: "admin" };
    return next();
  }

  logger.warn(`[auth] Unauthorized access attempt to ${req.method} ${req.originalUrl}`);
  return res.status(401).json({ error: "Unauthorized: Missing authentication token or valid API key." });
}

/**
 * Role-Based Access Control (RBAC) Guard
 * Ensures authenticated user has the required role (e.g. 'admin')
 */
function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: "Unauthorized: Please log in." });
    }
    if (req.user.role !== role) {
      logger.warn(`[rbac] Access denied for user ${req.user.username} (${req.user.role}) — requires ${role}`);
      return res.status(403).json({ error: `Forbidden: This action requires '${role}' privileges.` });
    }
    next();
  };
}

function requireAnyRole(roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: "Unauthorized: Please log in." });
    }
    if (!roles.includes(req.user.role)) {
      logger.warn(
        `[rbac] Access denied for user ${req.user.username} (${req.user.role}) — requires one of: ${roles.join(", ")}`
      );
      return res
        .status(403)
        .json({ error: `Forbidden: This action requires one of these roles: ${roles.join(", ")}.` });
    }
    next();
  };
}

// Shorthand for Admin-only routes (CSV upload, registry modifications)
const requireAdmin = requireRole("admin");
const requireOperator = requireAnyRole(["operator", "admin"]);

// Backward-compatible alias
const requireApiKey = authenticateToken;

module.exports = {
  authenticateToken,
  requireRole,
  requireAnyRole,
  requireAdmin,
  requireOperator,
  requireApiKey,
  isValidApiKey,
  timingSafeEqual,
};
