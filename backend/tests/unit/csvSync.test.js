// Mock the database pool before importing csvSync
const mockClient = {
  query: jest.fn(),
  release: jest.fn(),
};

jest.mock("../../src/db", () => ({
  connect: jest.fn(() => Promise.resolve(mockClient)),
  query: jest.fn(),
}));

const { syncDevicesFromCsvText } = require("../../src/csvSync");
const pool = require("../../src/db");

describe("CSV Device Registry Synchronization Unit Tests", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockClient.query.mockReset();
    mockClient.release.mockReset();

    // Default mock query responses
    mockClient.query.mockImplementation(async (sql, params) => {
      if (typeof sql === "string" && sql.startsWith("INSERT INTO devices")) {
        return { rows: [{ inserted: true }] };
      }
      if (typeof sql === "string" && sql.startsWith("DELETE FROM devices")) {
        return { rows: [] };
      }
      return { rows: [] };
    });
  });

  it("should parse valid CSV rows, uppercase MAC, and insert devices in transaction", async () => {
    const csvContent = `mac_address,serial_number,product_type,dongle_id
8c:bf:ea:1b:96:18,SN-1001,PowerMonitor,DNG-001
aa:bb:cc:dd:ee:ff,SN-1002,TempSensor,DNG-002`;

    const summary = await syncDevicesFromCsvText(csvContent);

    expect(summary.total).toBe(2);
    expect(summary.added).toEqual(["8C:BF:EA:1B:96:18", "AA:BB:CC:DD:EE:FF"]);
    expect(summary.rejected).toEqual([]);

    // Check transaction lifecycle
    expect(mockClient.query).toHaveBeenCalledWith("BEGIN");
    expect(mockClient.query).toHaveBeenCalledWith("COMMIT");
    expect(mockClient.release).toHaveBeenCalledTimes(1);

    // Verify insert parameters
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO devices"),
      ["8C:BF:EA:1B:96:18", "SN-1001", "PowerMonitor", "DNG-001"]
    );
  });

  it("should reject rows missing either mac_address or dongle_id", async () => {
    const csvContent = `mac_address,serial_number,product_type,dongle_id
8c:bf:ea:1b:96:18,SN-1001,PowerMonitor,DNG-001
,SN-1002,NoMacDevice,DNG-002
11:22:33:44:55:66,SN-1003,NoDongleDevice,
11:22:33:44:55:66,SN-1004,StillNoDongle,   `;

    const summary = await syncDevicesFromCsvText(csvContent);

    expect(summary.total).toBe(1);
    expect(summary.added).toEqual(["8C:BF:EA:1B:96:18"]);
    expect(summary.rejected).toContain("11:22:33:44:55:66");
  });

  it("should deduplicate duplicate MAC rows in same upload with last occurrence winning", async () => {
    const csvContent = `mac_address,serial_number,product_type,dongle_id
8C:BF:EA:1B:96:18,OLD-SERIAL,OldType,DNG-OLD
8C:BF:EA:1B:96:18,NEW-SERIAL,NewType,DNG-NEW`;

    const summary = await syncDevicesFromCsvText(csvContent);

    expect(summary.total).toBe(1);
    expect(summary.added).toEqual(["8C:BF:EA:1B:96:18"]);

    // Verify last occurrence won
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO devices"),
      ["8C:BF:EA:1B:96:18", "NEW-SERIAL", "NewType", "DNG-NEW"]
    );
  });

  it("should rollback transaction and release client when DB query fails", async () => {
    mockClient.query.mockImplementation(async (sql) => {
      if (typeof sql === "string" && sql.startsWith("INSERT INTO devices")) {
        throw new Error("Simulated Database Constraint Violation");
      }
      return { rows: [] };
    });

    const csvContent = `mac_address,serial_number,product_type,dongle_id
8c:bf:ea:1b:96:18,SN-1001,PowerMonitor,DNG-001`;

    await expect(syncDevicesFromCsvText(csvContent)).rejects.toThrow(
      "Simulated Database Constraint Violation"
    );

    expect(mockClient.query).toHaveBeenCalledWith("BEGIN");
    expect(mockClient.query).toHaveBeenCalledWith("ROLLBACK");
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });
});
