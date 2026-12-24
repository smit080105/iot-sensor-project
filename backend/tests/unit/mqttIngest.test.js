process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-mqtt-ingest-jwt-secret-0123456789";

const mockQuery = jest.fn();
jest.mock("../../src/db", () => ({ query: (...args) => mockQuery(...args) }));

const mockGetMacByDongleId = jest.fn();
jest.mock("../../src/deviceRegistry", () => ({
  getMacByDongleId: (...args) => mockGetMacByDongleId(...args),
  getDeviceByMac: jest.fn(),
}));

const mockBroadcast = jest.fn();
jest.mock("../../src/ws", () => ({ broadcast: (...args) => mockBroadcast(...args) }));

jest.mock("../../src/alertEngine", () => ({
  evaluateReadingAlerts: jest.fn(() => Promise.resolve()),
  resolveInactivityAlert: jest.fn(() => Promise.resolve()),
}));
jest.mock("../../src/statusHistory", () => ({ recordDeviceStatusEvent: jest.fn() }));

const { processMessage, extractReadings, buildReadingsInsert } = require("../../src/mqtt");
const { register } = require("../../src/observability");

const MAC = "8C:BF:EA:1B:96:18";

function fakeClient() {
  return { publish: jest.fn() };
}

function lastAck(client) {
  const call = client.publish.mock.calls.find(([topic]) => topic.endsWith("/ack"));
  return call ? JSON.parse(call[1]) : null;
}

async function counterValue(kind, outcome) {
  const metric = await register.getSingleMetric("iot_mqtt_messages_total").get();
  const sample = metric.values.find((v) => v.labels.kind === kind && v.labels.outcome === outcome);
  return sample ? sample.value : 0;
}

beforeEach(() => {
  mockQuery.mockReset();
  mockGetMacByDongleId.mockReset();
  mockBroadcast.mockReset();
  mockGetMacByDongleId.mockResolvedValue(MAC);
  mockQuery.mockImplementation(async (sql, params) => ({
    rows: [
      {
        id: 1,
        mac_address: params[0],
        sensor_id: params[1],
        sensor_type: params[2],
        value: params[3],
        unit: params[4],
      },
    ],
    rowCount: 1,
  }));
});

describe("extractReadings", () => {
  it("maps aliased field names to canonical sensor types and coerces numeric strings", () => {
    const readings = extractReadings({ Temp: 24.5, RH: "61.2", EnergyMeter: { Voltage: "230.50" } });
    expect(readings).toEqual(
      expect.arrayContaining([
        { type: "temperature", value: 24.5, unit: "C" },
        { type: "humidity", value: 61.2, unit: "%" },
        { type: "voltage", value: 230.5, unit: "V" },
      ])
    );
  });

  it("skips non-numeric values", () => {
    expect(extractReadings({ Temperature: "hot" })).toEqual([]);
  });
});

describe("buildReadingsInsert", () => {
  it("numbers placeholders sequentially and never interpolates values into SQL", () => {
    const { text, values } = buildReadingsInsert(MAC, "DNG001", [
      { type: "voltage", value: 230.5, unit: "V" },
      { type: "current", value: 4.1, unit: "A" },
      { type: "power", value: 945, unit: "W" },
    ]);
    expect(text).toContain("($11, $12, $13, $14, $15)");
    expect(text).not.toContain("230.5");
    expect(values).toHaveLength(15);
  });
});

it("nacks telemetry when the database write fails, so the device can resend", async () => {
  mockQuery.mockRejectedValueOnce(new Error("connection reset"));
  const client = fakeClient();
  await processMessage(
    client,
    "device_remo/DNG001/telemetry",
    Buffer.from(JSON.stringify({ mid: "m-db", data: { Temperature: 20 } }))
  );
  expect(lastAck(client)).toEqual({ mid: "m-db", ok: false, reason: "internal storage error" });
  expect(mockBroadcast).not.toHaveBeenCalled();
});

describe("processMessage", () => {
  it("stores valid telemetry, acks ok and broadcasts to dashboards", async () => {
    const client = fakeClient();
    const before = await counterValue("telemetry", "processed");

    await processMessage(
      client,
      "device_remo/DNG001/telemetry",
      Buffer.from(JSON.stringify({ mid: "m-1", data: { Temperature: 22.1, Humidity: 40 } }))
    );

    // Both readings are written in one atomic multi-row INSERT.
    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/VALUES \(\$1, \$2, \$3, \$4, \$5\), \(\$6, \$7, \$8, \$9, \$10\)/);
    expect(params).toEqual([MAC, "DNG001", "temperature", 22.1, "C", MAC, "DNG001", "humidity", 40, "%"]);
    expect(lastAck(client)).toEqual({ mid: "m-1", ok: true });
    expect(mockBroadcast).toHaveBeenCalledWith(expect.objectContaining({ type: "raw-feed" }));
    expect(await counterValue("telemetry", "processed")).toBe(before + 1);
  });

  it("rejects telemetry whose data is not an object, with a negative ack and no DB write", async () => {
    const client = fakeClient();
    const before = await counterValue("telemetry", "invalid_schema");

    await processMessage(
      client,
      "device_remo/DNG001/telemetry",
      Buffer.from(JSON.stringify({ mid: "m-2", data: [1, 2] }))
    );

    expect(mockQuery).not.toHaveBeenCalled();
    expect(lastAck(client)).toEqual({ mid: "m-2", ok: false, reason: "malformed payload" });
    expect(await counterValue("telemetry", "invalid_schema")).toBe(before + 1);
  });

  it("ignores non-JSON payloads", async () => {
    const client = fakeClient();
    const before = await counterValue("status", "invalid_json");

    await processMessage(client, "device_remo/DNG001/status", Buffer.from("not json"));

    expect(mockQuery).not.toHaveBeenCalled();
    expect(await counterValue("status", "invalid_json")).toBe(before + 1);
  });

  it("drops oversized messages before parsing them", async () => {
    const client = fakeClient();
    const huge = Buffer.alloc(70 * 1024, "a");

    await processMessage(client, "device_remo/DNG001/feed", huge);

    expect(mockQuery).not.toHaveBeenCalled();
    expect(await counterValue("feed", "too_large")).toBeGreaterThan(0);
  });

  it("rejects telemetry from dongles that are not in the registry", async () => {
    mockGetMacByDongleId.mockResolvedValue(null);
    const client = fakeClient();

    await processMessage(
      client,
      "device_remo/UNKNOWN/telemetry",
      Buffer.from(JSON.stringify({ mid: "m-3", data: { Temperature: 20 } }))
    );

    expect(mockQuery).not.toHaveBeenCalled();
    expect(lastAck(client)).toEqual({ mid: "m-3", ok: false, reason: "dongle_id not registered" });
  });

  it("rejects a status heartbeat with a negative uptime", async () => {
    await processMessage(
      fakeClient(),
      "device_remo/DNG001/status",
      Buffer.from(JSON.stringify({ state: "online", uptime_sec: -5 }))
    );
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("accepts a status heartbeat whose uptime is a numeric string", async () => {
    mockQuery.mockResolvedValue({ rows: [{ dongle_id: "DNG001", state: "online" }], rowCount: 1 });
    await processMessage(
      fakeClient(),
      "device_remo/DNG001/status",
      Buffer.from(JSON.stringify({ state: "online", uptime_sec: "120" }))
    );
    expect(mockQuery).toHaveBeenCalled();
  });

  it("ignores topics outside the device namespace", async () => {
    await processMessage(fakeClient(), "some/other/topic", Buffer.from("{}"));
    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockGetMacByDongleId).not.toHaveBeenCalled();
  });
});
