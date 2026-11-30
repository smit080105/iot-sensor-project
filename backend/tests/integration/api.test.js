process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-integration-jwt-secret-xyz987";
process.env.API_KEY = "test-integration-api-key-555";

const request = require("supertest");
const bcrypt = require("bcryptjs");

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
          rows: [{
            id,
            username: role,
            email: `${role}@remonet.io`,
            role,
            auth_version: 0,
          }],
        };
      }
      if (sql.includes("FROM devices")) {
        return {
          rows: [{
            mac_address: "8C:BF:EA:1B:96:18",
            dongle_id: "DNG001",
            product_type: "PowerMonitor",
          }],
        };
      }
      if (sql.includes("FROM alerts")) {
        return {
          rows: [{
            id: 1,
            dongle_id: "DNG001",
            alert_type: "HIGH_TEMPERATURE",
            severity: "CRITICAL",
            status: "ACTIVE",
          }],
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
  });

  describe("Protected Endpoint Security Guards", () => {
    it("GET /api/devices should reject unauthenticated requests with 401", async () => {
      const res = await request(app).get("/api/devices");

      expect(res.status).toBe(401);
      expect(res.body).toHaveProperty("error");
    });

    it("GET /api/devices should accept requests with valid Bearer token", async () => {
      const res = await request(app)
        .get("/api/devices")
        .set("Authorization", `Bearer ${viewerToken}`);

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

      const res = await request(app)
        .post("/api/auth/login")
        .send({ identifier: "admin", password: "WrongPassword" });

      expect(res.status).toBe(401);
      expect(res.body.error).toMatch(/invalid/i);
    });

    it("POST /api/auth/login should authenticate valid user and issue JWT token", async () => {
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
      expect(res.body).toHaveProperty("token");
      expect(res.body.user).toEqual({
        id: 1,
        username: "admin",
        email: "admin@remonet.io",
        role: "admin",
      });
    });

    it("GET /api/auth/me should return the authenticated user payload", async () => {
      const res = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${adminToken}`);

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
        .attach(
          "file",
          Buffer.from("mac_address,dongle_id\n8C:BF:EA:1B:96:18,DNG001"),
          "devices.csv"
        );

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty("added");
      expect(res.body.added).toContain("8C:BF:EA:1B:96:18");
      expect(mockSyncDevices).toHaveBeenCalledTimes(1);
    });
  });

  describe("Alerts API Router (/api/alerts)", () => {
    it("GET /api/alerts should return active and recent alerts", async () => {
      const res = await request(app)
        .get("/api/alerts")
        .set("Authorization", `Bearer ${viewerToken}`);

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
        const usersResponse = await request(app)
          .get("/api/users")
          .set("Authorization", `Bearer ${viewerToken}`);
        const commandResponse = await request(app)
          .post("/api/devices/DNG001/config")
          .set("Authorization", `Bearer ${viewerToken}`)
          .send({ config: { interval: 10 } });

        expect(usersResponse.status).toBe(403);
        expect(commandResponse.status).toBe(403);
      });

      it("validates alert rules before persistence", async () => {
        const res = await request(app)
          .post("/api/alert-rules")
          .set("Authorization", `Bearer ${adminToken}`)
          .send({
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
