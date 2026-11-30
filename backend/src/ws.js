const { WebSocketServer } = require("ws");
const { URL } = require("url");
const { verifyToken } = require("./authUtil");
const pool = require("./db");

// Single shared WebSocket server instance, attached to the same HTTP
// server the Express app listens on (see index.js). mqtt.js imports
// `broadcast` from here to push live events to every connected dashboard
// the instant something happens, instead of the dashboard having to poll.
//
// Authenticated via JWT token query param: wss://host/?token=...

let wss = null;

function initWebSocket(server) {
  wss = new WebSocketServer({
    server,
    verifyClient: (info, done) => {
      let token = null;
      try {
        const url = new URL(info.req.url, "http://localhost");
        token = url.searchParams.get("token");
      } catch {
        token = null;
      }

      const decoded = token && verifyToken(token);
      if (decoded) {
        pool.query(
          "SELECT id, auth_version FROM users WHERE id = $1 AND is_active = true",
          [decoded.id]
        ).then((result) => {
          const user = result.rows[0];
          if (user && Number(decoded.auth_version || 0) === Number(user.auth_version)) {
            info.req.authenticatedUser = user;
            done(true);
          } else {
            done(false, 401, "Session expired or revoked");
          }
        }).catch((err) => {
          console.error("[ws] Failed to validate current user session:", err.message);
          done(false, 503, "Authentication service unavailable");
        });
        return;
      }

      console.warn("[ws] Rejected connection attempt: missing or invalid session token");
      return done(false, 401, "Unauthorized");
    },
  });

  wss.on("connection", (socket, request) => {
    socket.userId = request.authenticatedUser?.id;
    console.log(`[ws] client connected (${wss.clients.size} total)`);
    socket.on("close", () => {
      console.log(`[ws] client disconnected (${wss.clients.size} total)`);
    });
    socket.on("error", (err) => {
      console.warn("[ws] client socket error:", err.message);
    });
  });

  console.log("[ws] WebSocket server attached to HTTP server (session-token protected)");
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

module.exports = { initWebSocket, broadcast, disconnectUser };
