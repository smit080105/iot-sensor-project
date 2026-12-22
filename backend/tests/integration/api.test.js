process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-integration-jwt-secret-xyz987";
process.env.API_KEY = "test-integration-api-key-555";

const request = require("supertest");

// Mock database pool
const mockDbQuery = jest.fn();
jest.mock("../../src/db", () => ({
  query: (...args) => mockDbQuery(...args),
  connect: jest.fn(() =>
    Promise.resolve({
      query: jest.fn(),
      release: jest.fn(),
    })
  ),
}));

// Mock WebSocket broadcaster
jest.mock("../../src/ws", () => ({
  broadcast: jest.fn(),
  initWebSocket: jest.fn(),
}));

// Mock CSV Sync
const mockSyncDevices = jest.fn();
jest.mock("../../src/csvSync", () => ({
  syncDevicesFromCsvText: (...args) => mockSyncDevices(...args),
}));

// Mock Audit Logger to avoid DB writes during tests
jest.mock("../../src/auditLogger", () => ({
  logAuditEvent: jest.fn(),
  getClientIp: () => "127.0.0.1",
  initAuditTable: jest.fn(),
}));

const app = require("../../src/app");
const { generateToken, hashPassword } = require("../../src/authUtil");

describe("API Integration Tests (HTTP & Security Contracts)", () => {
  let adminToken;
  let viewerToken;

  beforeAll(async () => {
    adminToken = generateToken({
      id: 1,
      username: "admin",
      email: "admin@remonet.io",
      role: "admin",
    });

    viewerToken = generateToken({
      id: 2,
      username: "viewer",
      email: "viewer@remonet.io",
      role: "viewer",
    });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockDbQuery.mockReset();
    mockDbQuery.mockImplementation(async (sql, params = []) => {
      if (sql.includes("FROM users WHERE id = $1 AND is_active = true")) {
        const id = Number(params[0]);
        const role = id === 1 ? "admin" : "viewer";
        return {
          rows: [
            {
              id,
              username: role,
              email: `${role}@remonet.io`,
              role,
              auth_version: 0,
            },
          ],
        };
      }
      if (sql.includes("FROM devices")) {
        return {
          rows: [
            {
              mac_address: "8C:BF:EA:1B:96:18",
              dongle_id: "DNG001",
              product_type: "PowerMonitor",
            },
          ],
        };
      }
      if (sql.includes("FROM alerts")) {
        return {
          rows: [
            {
              id: 1,
              dongle_id: "DNG001",
              alert_type: "HIGH_TEMPERATURE",
              severity: "CRITICAL",
              status: "ACTIVE",
            },
          ],
        };
      }
      return { rows: [] };
    });
    mockSyncDevices.mockReset();
  });

  describe("Public Health Check Endpoint", () => {
    it("GET /api/health should return 200 OK without requiring authentication", async () => {
      const res = await request(app).get("/api/health");

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "ok" });
    });

    it("GET /api/health/ready reports 503 while the MQTT broker is disconnected", async () => {
      const { setMqttConnected } = require("../../src/mqttState");
      setMqttConnected(false);

      const res = await request(app).get("/api/health/ready");

      expect(res.status).toBe(503);
      expect(res.body.status).toBe("not_ready");
      expect(res.body.checks.database.status).toBe("up");
      expect(res.body.checks.mqtt.status).toBe("down");
    });

    it("GET /api/health/ready reports 200 when database and broker are up", async () => {
      const { setMqttConnected } = require("../../src/mqttState");
      setMqttConnected(true);

      const res = await request(app).get("/api/health/ready");

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("ready");
      setMqttConnected(false);
    });

    it("echoes a generated X-Request-Id on every response", async () => {
      const res = await request(app).get("/api/health");
      expect(res.headers["x-request-id"]).toMatch(/^[\w-]{8,}$/);
    });
  });

  describe("Cookie sessions & CSRF protection", () => {
    const cookieFor = (token) => `remonet_session=${token}`;

    it("accepts the session cookie for GET requests", async () => {
      const res = await request(app).get("/api/devices").set("Cookie", cookieFor(viewerToken));
      expect(res.status).toBe(200);
    });

    it("rejects cookie-authenticated POSTs without X-Requested-With (403)", async () => {
      const res = await request(app).post("/api/alerts/1/acknowledge").set("Cookie", cookieFor(adminToken));
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/CSRF/);
    });

    it("allows cookie-authenticated POSTs that carry X-Requested-With", async () => {
      const res = await request(app)
        .post("/api/users")
        .set("Cookie", cookieFor(adminToken))
        .set("X-Requested-With", "XMLHttpRequest")
        .send({});
      // Passed auth + CSRF; rejected only by body validation.
      expect(res.status).toBe(400);
    });

    it("does not require X-Requested-With for bearer-token clients", async () => {
      const res = await request(app).post("/api/users").set("Authorization", `Bearer ${adminToken}`).send({});
      expect(res.status).toBe(400);
    });

    it("POST /api/auth/logout clears the cookie", async () => {
      const res = await request(app).post("/api/auth/logout").set("X-Requested-With", "XMLHttpRequest");
      expect(res.status).toBe(200);
      expect(res.headers["set-cookie"].join(";")).toMatch(/remonet_session=;/);
    });

    it("POST /api/auth/logout refuses cross-site requests without the CSRF header", async () => {
      const res = await request(app).post("/api/auth/logout");
      expect(res.status).toBe(403);
    });
  });

  describe("Input validation", () => {
    it("POST /api/auth/login rejects non-string credentials with 400 instead of crashing", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .send({ identifier: { $ne: "" }, password: "x" });
      expect(res.status).toBe(400);
    });

    it("PATCH /api/users/:id rejects a non-numeric id", async () => {
      const res = await request(app)
        .patch("/api/users/abc")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ role: "viewer" });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/positive integer/);
    });

    it("PATCH /api/users/:id treats a zero-padded id as the same user (cannot disable self)", async () => {
      const res = await request(app)
        .patch("/api/users/01")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ is_active: false });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/your own account/);
    });

    it("POST /api/users reports which fields are invalid", async () => {
      const res = await request(app)
        .post("/api/users")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ username: "ab", email: "nope", password: "short" });
      expect(res.status).toBe(400);
      const fields = res.body.details.map((d) => d.field);
      expect(fields).toEqual(expect.arrayContaining(["username", "email", "password"]));
    });

    it("POST /api/alerts/:id/acknowledge rejects a non-numeric id", async () => {
      const res = await request(app)
        .post("/api/alerts/1;DROP/acknowledge")
        .set("Authorization", `Bearer ${adminToken}`);
      expect(res.status).toBe(400);
    });

    it("returns 400 JSON for a malformed JSON body", async () => {
      const res = await request(app).post("/api/auth/login").set("Content-Type", "application/json").send("{not json");
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/valid JSON/);
    });
  });

  describe("API surface", () => {
    it("unknown /api routes return JSON 404", async () => {
      const res = await request(app).get("/api/does-not-exist").set("Authorization", `Bearer ${adminToken}`);
      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/No route/);
    });

    it("serves the OpenAPI document", async () => {
      const res = await request(app).get("/api/openapi.json");
      expect(res.status).toBe(200);
      expect(res.body.openapi).toBe("3.1.0");
      expect(Object.keys(res.body.paths)).toEqual(expect.arrayContaining(["/api/auth/login", "/api/devices"]));
    });

    it("exposes Prometheus metrics to authenticated callers", async () => {
      const res = await request(app).get("/api/metrics/prometheus").set("x-api-key", process.env.API_KEY);
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/iot_http_request_duration_seconds/);
      expect(res.text).toMatch(/iot_mqtt_connected/);
    });
  });

  describe("Protected Endpoint Security Guards", () => {
    it("GET /api/devices should reject unauthenticated requests with 401", async () => {
      const res = await request(app).get("/api/devices");

      expect(res.status).toBe(401);
      expect(res.body).toHaveProperty("error");
    });

    it("GET /api/devices should accept requests with valid Bearer token", async () => {
      const res = await request(app).get("/api/devices").set("Authorization", `Bearer ${viewerToken}`);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body[0].mac_address).toBe("8C:BF:EA:1B:96:18");
    });
  });

  describe("Authentication Router (/api/auth)", () => {
    it("POST /api/auth/login should reject requests with missing credentials", async () => {
      const res = await request(app).post("/api/auth/login").send({});

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/required/i);
    });

    it("POST /api/auth/login should reject non-existent users with 401", async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      const res = await request(app)
        .post("/api/auth/login")
        .send({ identifier: "nonexistent", password: "somePassword" });

      expect(res.status).toBe(401);
      expect(res.body.error).toMatch(/invalid/i);
    });

    it("POST /api/auth/login should reject incorrect password with 401", async () => {
      const hashed = await hashPassword("RealPassword123!");
      mockDbQuery.mockResolvedValueOnce({
        rows: [
          {
            id: 1,
            username: "admin",
            email: "admin@remonet.io",
            password_hash: hashed,
            role: "admin",
          },
        ],
      });

      const res = await request(app).post("/api/auth/login").send({ identifier: "admin", password: "WrongPassword" });

      expect(res.status).toBe(401);
      expect(res.body.error).toMatch(/invalid/i);
    });

    it("POST /api/auth/login should set an httpOnly session cookie and never return the token", async () => {
      const hashed = await hashPassword("Admin@ReMoNet2026!");
      mockDbQuery.mockResolvedValueOnce({
        rows: [
          {
            id: 1,
            username: "admin",
            email: "admin@remonet.io",
            password_hash: hashed,
            role: "admin",
          },
        ],
      });

      const res = await request(app)
        .post("/api/auth/login")
        .send({ identifier: "admin@remonet.io", password: "Admin@ReMoNet2026!" });

      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty("token");
      const cookie = res.headers["set-cookie"].find((c) => c.startsWith("remonet_session="));
      expect(cookie).toBeDefined();
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Strict/i);
      expect(res.body.user).toEqual({
        id: 1,
        username: "admin",
        email: "admin@remonet.io",
        role: "admin",
      });
    });

    it("GET /api/auth/me should return the authenticated user payload", async () => {
      const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.user.username).toBe("admin");
      expect(res.body.user.role).toBe("admin");
    });
  });

  describe("Role-Based Device CSV Upload (/api/devices/upload)", () => {
    it("POST /api/devices/upload should reject viewer role with 403 Forbidden", async () => {
      const res = await request(app)
        .post("/api/devices/upload")
        .set("Authorization", `Bearer ${viewerToken}`)
        .attach("file", Buffer.from("mac_address,dongle_id\n11:22:33,D1"), "devices.csv");

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/privileges/i);
    });

    it("POST /api/devices/upload should accept admin role and sync CSV", async () => {
      mockSyncDevices.mockResolvedValueOnce({
        added: ["8C:BF:EA:1B:96:18"],
        removed: [],
        rejected: [],
        total: 1,
      });

      const res = await request(app)
        .post("/api/devices/upload")
        .set("Authorization", `Bearer ${adminToken}`)
        .attach("file", Buffer.from("mac_address,dongle_id\n8C:BF:EA:1B:96:18,DNG001"), "devices.csv");

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty("added");
      expect(res.body.added).toContain("8C:BF:EA:1B:96:18");
      expect(mockSyncDevices).toHaveBeenCalledTimes(1);
    });
  });

  describe("Alerts API Router (/api/alerts)", () => {
    it("GET /api/alerts should return active and recent alerts", async () => {
      const res = await request(app).get("/api/alerts").set("Authorization", `Bearer ${viewerToken}`);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body[0].alert_type).toBe("HIGH_TEMPERATURE");
    });

    describe("Platform management APIs", () => {
      it("requires a current and sufficiently long new password", async () => {
        const res = await request(app)
          .post("/api/auth/change-password")
          .set("Authorization", `Bearer ${adminToken}`)
          .send({ current_password: "current-password" });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/new password/i);
      });

      it("rejects viewer access to user administration and device commands", async () => {
        const usersResponse = await request(app).get("/api/users").set("Authorization", `Bearer ${viewerToken}`);
        const commandResponse = await request(app)
          .post("/api/devices/DNG001/config")
          .set("Authorization", `Bearer ${viewerToken}`)
          .send({ config: { interval: 10 } });

        expect(usersResponse.status).toBe(403);
        expect(commandResponse.status).toBe(403);
      });

      it("validates alert rules before persistence", async () => {
        const res = await request(app).post("/api/alert-rules").set("Authorization", `Bearer ${adminToken}`).send({
          metric_type: "temperature",
          alert_type: "HIGH_TEMPERATURE",
          direction: "high",
          warning_threshold: 20,
          critical_threshold: 30,
          clear_threshold: 35,
        });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/clear threshold/i);
        expect(mockDbQuery).not.toHaveBeenCalledWith(
          expect.stringContaining("INSERT INTO alert_rules"),
          expect.anything()
        );
      });

      it("rejects report ranges outside the supported date format", async () => {
        const res = await request(app)
          .get("/api/reports/daily?start=not-a-date&end=2026-01-01")
          .set("Authorization", `Bearer ${viewerToken}`);

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/date range/i);
      });
    });
  });
});
