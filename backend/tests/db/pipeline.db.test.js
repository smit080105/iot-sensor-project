/**
 * End-to-end pipeline test against a REAL PostgreSQL database.
 *
 *   CSV registry -> MQTT telemetry ingestion -> database -> REST API (cookie session)
 *
 * Runs in CI against a postgres service container (see .github/workflows/ci.yml).
 * Locally:  docker run --rm -p 5432:5432 -e POSTGRES_PASSWORD=test postgres:16-alpine
 *           PGHOST=localhost PGUSER=postgres PGPASSWORD=test PGDATABASE=postgres npm run test:db
 *
 * WARNING: drops and recreates the schema of the target database. Never point
 * it at a database whose data you need.
 */
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "db-pipeline-test-jwt-secret-0123456789abcdef";
process.env.API_KEY = "db-pipeline-test-api-key";

const fs = require("fs");
const path = require("path");
const request = require("supertest");

jest.mock("../../src/ws", () => ({
  broadcast: jest.fn(),
  initWebSocket: jest.fn(),
  disconnectUser: jest.fn(),
}));

const pool = require("../../src/db");
const app = require("../../src/app");
const { initUsersTable } = require("../../src/authUtil");
const { initAlertsTable } = require("../../src/alertEngine");
const { initAuditTable } = require("../../src/auditLogger");
const { initDeviceStatusEventsTable } = require("../../src/statusHistory");
const { runMigrations } = require("../../src/migrations");
const { processMessage } = require("../../src/mqtt");

const ADMIN = { username: "ci-admin", email: "ci-admin@example.test", password: "CorrectHorseBattery9!" };
const MAC = "8C:BF:EA:1B:96:18";
const DONGLE = "DNG001";

function fakeMqttClient() {
  return { publish: jest.fn() };
}

beforeAll(async () => {
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await pool.query(fs.readFileSync(path.resolve(__dirname, "../../../database/init.sql"), "utf8"));
  await initUsersTable();
  await initAlertsTable();
  await initAuditTable();
  await initDeviceStatusEventsTable();
  await runMigrations();
}, 30000);

afterAll(async () => {
  await pool.end();
});

describe("database pipeline", () => {
  let sessionCookie;

  it("an API-key service account can create an administrator", async () => {
    const res = await request(app)
      .post("/api/users")
      .set("x-api-key", process.env.API_KEY)
      .send({ ...ADMIN, role: "admin" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ username: ADMIN.username, role: "admin", is_active: true });
  });

  it("rejects a duplicate username with 409", async () => {
    const res = await request(app)
      .post("/api/users")
      .set("x-api-key", process.env.API_KEY)
      .send({ ...ADMIN, role: "admin" });
    expect(res.status).toBe(409);
  });

  it("the administrator can sign in and receives a session cookie", async () => {
    const res = await request(app).post("/api/auth/login").send({ identifier: ADMIN.email, password: ADMIN.password });
    expect(res.status).toBe(200);
    sessionCookie = res.headers["set-cookie"].find((c) => c.startsWith("remonet_session=")).split(";")[0];
    expect(sessionCookie).toBeDefined();
  });

  it("uploading the CSV registry adds the device", async () => {
    const csv = `mac_address,serial_number,product_type,dongle_id\n${MAC},SN0001,machine_monitor_sensors,${DONGLE}\n`;
    const res = await request(app)
      .post("/api/devices/upload")
      .set("Cookie", sessionCookie)
      .set("X-Requested-With", "XMLHttpRequest")
      .attach("file", Buffer.from(csv), "devices.csv");
    expect(res.status).toBe(200);
    expect(res.body.added).toContain(MAC);

    const devices = await request(app).get("/api/devices").set("Cookie", sessionCookie);
    expect(devices.body.map((d) => d.dongle_id)).toContain(DONGLE);
  });

  it("MQTT telemetry from the registered device is stored and acknowledged", async () => {
    const client = fakeMqttClient();
    await processMessage(
      client,
      `device_remo/${DONGLE}/telemetry`,
      Buffer.from(JSON.stringify({ mid: "ci-1", data: { Temperature: 23.4, Humidity: 51.2 } }))
    );

    const ack = client.publish.mock.calls.find(([topic]) => topic === `device_remo/${DONGLE}/ack`);
    expect(JSON.parse(ack[1])).toEqual({ mid: "ci-1", ok: true });

    const { rows } = await pool.query(
      "SELECT sensor_type, value::float AS value FROM sensor_readings WHERE mac_address = $1",
      [MAC]
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        { sensor_type: "temperature", value: 23.4 },
        { sensor_type: "humidity", value: 51.2 },
      ])
    );
  });

  it("telemetry from an unregistered dongle is not stored", async () => {
    const client = fakeMqttClient();
    await processMessage(
      client,
      "device_remo/ROGUE/telemetry",
      Buffer.from(JSON.stringify({ mid: "x", data: { Temperature: 99 } }))
    );
    const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM sensor_readings WHERE value = 99");
    expect(rows[0].n).toBe(0);
  });

  it("the stored readings are served by the REST API", async () => {
    const res = await request(app).get("/api/sensors/latest").set("Cookie", sessionCookie);
    expect(res.status).toBe(200);
    const types = res.body.filter((r) => r.mac_address === MAC).map((r) => r.sensor_type);
    expect(types).toEqual(expect.arrayContaining(["temperature", "humidity"]));
  });

  it("heartbeats update the device status and readiness sees the database", async () => {
    await processMessage(
      fakeMqttClient(),
      `device_remo/${DONGLE}/status`,
      Buffer.from(JSON.stringify({ state: "online", uptime_sec: 42, firmware_version: "1.2.3" }))
    );
    const status = await request(app).get(`/api/status/${DONGLE}`).set("Cookie", sessionCookie);
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({ dongle_id: DONGLE, state: "online" });

    const ready = await request(app).get("/api/health/ready");
    expect(ready.body.checks.database.status).toBe("up");
  });

  it("changing the password revokes the existing session", async () => {
    const change = await request(app)
      .post("/api/auth/change-password")
      .set("Cookie", sessionCookie)
      .set("X-Requested-With", "XMLHttpRequest")
      .send({ current_password: ADMIN.password, new_password: "AnEvenLongerPassword42!" });
    expect(change.status).toBe(200);

    const stale = await request(app).get("/api/devices").set("Cookie", sessionCookie);
    expect(stale.status).toBe(401);
  });
});
