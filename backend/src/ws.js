const { WebSocketServer } = require("ws");
const { verifyToken } = require("./authUtil");
const pool = require("./db");
const logger = require("./logger");
const { getSessionToken } = require("./session");
const { metrics } = require("./observability");

// Single shared WebSocket server instance, attached to the same HTTP
// server the Express app listens on (see index.js). mqtt.js imports
// `broadcast` from here to push live events to every connected dashboard
// the instant something happens, instead of the dashboard having to poll.
//
// Authenticated by the httpOnly session cookie the browser sends with the
// upgrade request (same cookie as the REST API). Tokens are deliberately
// NOT accepted in the query string: URLs end up in proxy and access logs.
//
// Because browsers attach cookies to cross-site WebSocket handshakes, the
// Origin header is checked too (prevents cross-site WebSocket hijacking).

let wss = null;

function isAllowedOrigin(origin) {
  const allowed = process.env.ALLOWED_ORIGIN;
  if (!allowed) return process.env.NODE_ENV !== "production";
  return origin === allowed;
}

function initWebSocket(server) {
  wss = new WebSocketServer({
    server,
    verifyClient: (info, done) => {
      if (!isAllowedOrigin(info.origin)) {
        logger.warn(`[ws] Rejected connection from disallowed origin: ${info.origin || "(none)"}`);
        return done(false, 403, "Origin not allowed");
      }

      const token = getSessionToken(info.req);
      const decoded = token && verifyToken(token);
      if (decoded) {
        pool
          .query("SELECT id, auth_version FROM users WHERE id = $1 AND is_active = true", [decoded.id])
          .then((result) => {
            const user = result.rows[0];
            if (user && Number(decoded.auth_version || 0) === Number(user.auth_version)) {
              info.req.authenticatedUser = user;
              done(true);
            } else {
              done(false, 401, "Session expired or revoked");
            }
          })
          .catch((err) => {
            logger.error("[ws] Failed to validate current user session:", err.message);
            done(false, 503, "Authentication service unavailable");
          });
        return;
      }

      logger.warn("[ws] Rejected connection attempt: missing or invalid session token");
      return done(false, 401, "Unauthorized");
    },
  });

  wss.on("connection", (socket, request) => {
    socket.userId = request.authenticatedUser?.id;
    metrics.wsClients.set(wss.clients.size);
    logger.info(`[ws] client connected (${wss.clients.size} total)`);
    socket.on("close", () => {
      metrics.wsClients.set(wss.clients.size);
      logger.info(`[ws] client disconnected (${wss.clients.size} total)`);
    });
    socket.on("error", (err) => {
      logger.warn("[ws] client socket error:", err.message);
    });
  });

  logger.info("[ws] WebSocket server attached to HTTP server (session-token protected)");
}

function disconnectUser(userId) {
  if (!wss) return;
  for (const client of wss.clients) {
    if (String(client.userId) === String(userId)) client.close(4001, "Session revoked");
  }
}

// Send a JSON payload to every currently-connected dashboard client.
// Safe to call even if no clients are connected, or before init.
function broadcast(payload) {
  if (!wss) return;
  const data = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === 1 /* OPEN */) {
      client.send(data);
    }
  }
}

/** Closes every client and the server (graceful shutdown). */
function closeWebSocket() {
  return new Promise((resolve) => {
    if (!wss) return resolve();
    for (const client of wss.clients) client.close(1001, "Server shutting down");
    wss.close(() => resolve());
  });
}

module.exports = { initWebSocket, broadcast, disconnectUser, closeWebSocket };
