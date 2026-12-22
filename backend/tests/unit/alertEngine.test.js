// Mock db and ws dependencies before importing alertEngine
const mockDbQuery = jest.fn();
jest.mock("../../src/db", () => ({
  query: (...args) => mockDbQuery(...args),
}));

const mockBroadcast = jest.fn();
jest.mock("../../src/ws", () => ({
  broadcast: (...args) => mockBroadcast(...args),
}));

const { evaluateReadingAlerts } = require("../../src/alertEngine");

describe("Alert Engine & Anomaly Detection Unit Tests", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDbQuery.mockReset();
    mockBroadcast.mockReset();

    // Default query returns empty rows (no existing alert)
    mockDbQuery.mockImplementation(async (sql, params) => {
      if (typeof sql === "string" && sql.includes("FROM alerts")) {
        return { rows: [] }; // No existing alert by default
      }
      if (typeof sql === "string" && sql.includes("INSERT INTO alerts")) {
        return {
          rows: [
            {
              id: 101,
              dongle_id: params[0],
              mac_address: params[1],
              alert_type: params[2],
              severity: params[3],
              message: params[4],
              reading_value: params[5],
              unit: params[6],
              status: "ACTIVE",
              created_at: new Date().toISOString(),
            },
          ],
        };
      }
      if (typeof sql === "string" && sql.includes("UPDATE alerts")) {
        return {
          rows: [
            {
              id: 101,
              dongle_id: params[0],
              alert_type: params[1],
              status: "RESOLVED",
            },
          ],
        };
      }
      return { rows: [] };
    });
  });

  describe("Temperature Alert Thresholds", () => {
    it("should trigger CRITICAL HIGH_TEMPERATURE when reading >= 35°C", async () => {
      const readings = [{ type: "temperature", value: 36.5, unit: "°C" }];
      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", readings);

      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO alerts"),
        expect.arrayContaining(["DNG001", "8C:BF:EA:1B:96:18", "HIGH_TEMPERATURE", "CRITICAL"])
      );
      expect(mockBroadcast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "new-alert",
          data: expect.objectContaining({ alert_type: "HIGH_TEMPERATURE", severity: "CRITICAL" }),
        })
      );
    });

    it("should trigger WARNING HIGH_TEMPERATURE when reading is between 30°C and 34.9°C", async () => {
      const readings = [{ type: "temperature", value: 32.0, unit: "°C" }];
      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", readings);

      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO alerts"),
        expect.arrayContaining(["DNG001", "8C:BF:EA:1B:96:18", "HIGH_TEMPERATURE", "WARNING"])
      );
    });

    it("should auto-resolve HIGH_TEMPERATURE when reading drops to safe zone (<= 28°C)", async () => {
      const readings = [{ type: "temperature", value: 24.5, unit: "°C" }];
      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", readings);

      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE alerts"),
        expect.arrayContaining(["DNG001", "HIGH_TEMPERATURE"])
      );
      expect(mockBroadcast).toHaveBeenCalledWith(expect.objectContaining({ type: "alert-resolved" }));
    });
  });

  describe("Voltage Surge & Sag Thresholds", () => {
    it("should trigger CRITICAL VOLTAGE_SURGE when voltage exceeds 250V", async () => {
      const readings = [{ type: "voltage", value: 265, unit: "V" }];
      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", readings);

      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO alerts"),
        expect.arrayContaining(["DNG001", "8C:BF:EA:1B:96:18", "VOLTAGE_SURGE", "CRITICAL"])
      );
    });

    it("should trigger WARNING VOLTAGE_SAG when voltage drops below 190V", async () => {
      const readings = [{ type: "voltage", value: 175, unit: "V" }];
      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", readings);

      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO alerts"),
        expect.arrayContaining(["DNG001", "8C:BF:EA:1B:96:18", "VOLTAGE_SAG", "WARNING"])
      );
    });

    it("should auto-resolve voltage alerts when voltage normalizes (200V - 245V)", async () => {
      const readings = [{ type: "voltage", value: 230, unit: "V" }];
      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", readings);

      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE alerts"),
        expect.arrayContaining(["DNG001", "VOLTAGE_SURGE"])
      );
      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE alerts"),
        expect.arrayContaining(["DNG001", "VOLTAGE_SAG"])
      );
    });
  });

  describe("Current Draw Anomaly Thresholds", () => {
    it("should trigger CRITICAL OVERCURRENT when current exceeds 15A", async () => {
      const readings = [{ type: "current", value: 18.2, unit: "A" }];
      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", readings);

      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO alerts"),
        expect.arrayContaining(["DNG001", "8C:BF:EA:1B:96:18", "OVERCURRENT", "CRITICAL"])
      );
    });

    it("should trigger WARNING OVERCURRENT when current is between 10A and 15A", async () => {
      const readings = [{ type: "current", value: 12.5, unit: "A" }];
      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", readings);

      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO alerts"),
        expect.arrayContaining(["DNG001", "8C:BF:EA:1B:96:18", "OVERCURRENT", "WARNING"])
      );
    });

    it("should auto-resolve OVERCURRENT when current drops below safe ceiling (<= 8A)", async () => {
      const readings = [{ type: "current", value: 4.2, unit: "A" }];
      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", readings);

      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE alerts"),
        expect.arrayContaining(["DNG001", "OVERCURRENT"])
      );
    });
  });

  describe("Alert Deduplication & Defensive Handling", () => {
    it("uses configured database thresholds instead of built-in defaults", async () => {
      mockDbQuery.mockImplementation(async (sql, params) => {
        if (typeof sql === "string" && sql.includes("FROM alert_rules")) {
          return {
            rows: [
              {
                dongle_id: null,
                metric_type: "temperature",
                alert_type: "HIGH_TEMPERATURE",
                direction: "high",
                warning_threshold: "32",
                critical_threshold: "40",
                clear_threshold: "25",
                unit: "C",
                enabled: true,
              },
            ],
          };
        }
        if (typeof sql === "string" && sql.includes("FROM alerts")) return { rows: [] };
        if (typeof sql === "string" && sql.includes("INSERT INTO alerts")) {
          return {
            rows: [
              {
                id: 8,
                dongle_id: params[0],
                alert_type: params[2],
                severity: params[3],
                created_at: new Date().toISOString(),
              },
            ],
          };
        }
        return { rows: [] };
      });

      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", [{ type: "temperature", value: 31, unit: "C" }]);
      expect(mockDbQuery).not.toHaveBeenCalledWith(expect.stringContaining("INSERT INTO alerts"), expect.anything());

      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", [{ type: "temperature", value: 33, unit: "C" }]);
      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO alerts"),
        expect.arrayContaining(["DNG001", "8C:BF:EA:1B:96:18", "HIGH_TEMPERATURE", "WARNING"])
      );
    });

    it("should not create a duplicate alert when an active one already exists in DB", async () => {
      // Mock active alert exists
      mockDbQuery.mockImplementation(async (sql) => {
        if (typeof sql === "string" && sql.includes("FROM alerts")) {
          return {
            rows: [
              {
                id: 50,
                dongle_id: "DNG001",
                alert_type: "HIGH_TEMPERATURE",
                status: "ACTIVE",
              },
            ],
          };
        }
        return { rows: [] };
      });

      const readings = [{ type: "temperature", value: 40.0, unit: "°C" }];
      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", readings);

      // Should check DB for active alert
      expect(mockDbQuery).toHaveBeenCalledWith(
        expect.stringContaining("FROM alerts"),
        expect.arrayContaining(["DNG001", "HIGH_TEMPERATURE"])
      );
      // But should NOT insert a new alert row
      expect(mockDbQuery).not.toHaveBeenCalledWith(expect.stringContaining("INSERT INTO alerts"), expect.anything());
    });

    it("should gracefully ignore non-numeric reading values", async () => {
      const readings = [
        { type: "temperature", value: "not-a-number", unit: "°C" },
        { type: "voltage", value: null, unit: "V" },
      ];
      await evaluateReadingAlerts("DNG001", "8C:BF:EA:1B:96:18", readings);

      expect(mockDbQuery).not.toHaveBeenCalledWith(expect.stringContaining("INSERT INTO alerts"), expect.anything());
    });
  });
});
