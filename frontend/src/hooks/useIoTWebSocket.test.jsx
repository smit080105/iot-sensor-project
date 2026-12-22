import { act, renderHook } from "@testing-library/react";
import { vi } from "vitest";
import { reconnectDelay, useIoTWebSocket } from "./useIoTWebSocket";

class FakeWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.close = vi.fn();
    FakeWebSocket.instances.push(this);
  }
  emit(type, data) {
    act(() => {
      if (type === "message") this.onmessage({ data: JSON.stringify(data) });
      else if (type === "close") this.onclose(data || {});
      else this[`on${type}`]();
    });
  }
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useIoTWebSocket", () => {
  it("does not connect until the session is authenticated", () => {
    renderHook(() => useIoTWebSocket({ enabled: false }));
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it("connects without putting a token in the URL", () => {
    renderHook(() => useIoTWebSocket({ enabled: true }));
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0].url).toMatch(/^ws:\/\/[^?]+\/$/);
  });

  it("merges live readings and builds temperature history", () => {
    const { result } = renderHook(() => useIoTWebSocket({ enabled: true }));
    const ws = FakeWebSocket.instances[0];
    ws.emit("open");
    expect(result.current.wsStatus).toBe("connected");

    const reading = (value) => ({ sensor_id: "DNG001", sensor_type: "temperature", value, mac_address: "AA" });
    ws.emit("message", { type: "raw-feed", data: [reading(21)] });
    ws.emit("message", { type: "raw-feed", data: [reading(22)] });

    expect(result.current.latest).toEqual([reading(22)]); // latest value per sensor
    expect(result.current.tempHistory.map((r) => r.value)).toEqual([21, 22]);
    expect(result.current.feed).toHaveLength(2);
  });

  it("keeps the alert summary in sync with new and resolved alerts", () => {
    const { result } = renderHook(() => useIoTWebSocket({ enabled: true }));
    const ws = FakeWebSocket.instances[0];

    ws.emit("message", { type: "new-alert", data: { id: 7, severity: "CRITICAL", status: "ACTIVE" } });
    expect(result.current.alertSummary).toMatchObject({ active_total: 1, critical: 1 });

    ws.emit("message", { type: "alert-resolved", data: { id: 7, severity: "CRITICAL", resolved_at: "now" } });
    expect(result.current.alertSummary).toMatchObject({ active_total: 0, critical: 0 });
    expect(result.current.alerts[0].status).toBe("RESOLVED");
  });

  it("ignores malformed messages", () => {
    const { result } = renderHook(() => useIoTWebSocket({ enabled: true }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    act(() => FakeWebSocket.instances[0].onmessage({ data: "{not json" }));
    expect(result.current.feed).toEqual([]);
  });

  it("reconnects with backoff after the connection drops", () => {
    const { result } = renderHook(() => useIoTWebSocket({ enabled: true }));
    FakeWebSocket.instances[0].emit("close", { code: 1006 });
    expect(result.current.wsStatus).toBe("disconnected");

    act(() => vi.advanceTimersByTime(1000));
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it("does not reconnect when the server revokes the session", () => {
    renderHook(() => useIoTWebSocket({ enabled: true }));
    FakeWebSocket.instances[0].emit("close", { code: 4001 });
    act(() => vi.advanceTimersByTime(60_000));
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("closes the socket on unmount", () => {
    const { unmount } = renderHook(() => useIoTWebSocket({ enabled: true }));
    unmount();
    expect(FakeWebSocket.instances[0].close).toHaveBeenCalled();
  });
});

describe("reconnectDelay", () => {
  it("grows exponentially and is capped at 30s", () => {
    vi.spyOn(Math, "random").mockReturnValue(1);
    expect(reconnectDelay(0)).toBe(1000);
    expect(reconnectDelay(3)).toBe(8000);
    expect(reconnectDelay(20)).toBe(30000);
  });

  it("applies jitter of up to half the delay", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    expect(reconnectDelay(3)).toBe(4000);
  });
});
