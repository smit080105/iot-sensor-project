import { render, screen } from "@testing-library/react";
import TelemetryChart from "./TelemetryChart";
import { addMovingAverage } from "./utils/series";

// Recharts measures its container; jsdom has no layout engine.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const reading = (value, seconds) => ({
  value,
  received_at: new Date(Date.UTC(2026, 11, 22, 12, 0, seconds)).toISOString(),
});

describe("addMovingAverage", () => {
  it("averages the trailing five points", () => {
    const series = [1, 2, 3, 4, 5, 6].map((value) => ({ value }));
    expect(addMovingAverage(series).map((p) => p.movingAverage)).toEqual([1, 1.5, 2, 2.5, 3, 4]);
  });

  it("skips non-numeric values and supports a custom key", () => {
    const series = [{ temperature: 10 }, { temperature: undefined }, { temperature: 20 }];
    expect(addMovingAverage(series, "temperature").map((p) => p.movingAverage)).toEqual([10, 10, 15]);
  });
});

describe("<TelemetryChart />", () => {
  // Regression test: addMovingAverage was scoped inside another function,
  // so rendering the chart threw a ReferenceError and blanked the dashboard.
  it("renders with data without throwing", () => {
    expect(() =>
      render(<TelemetryChart temperature={[reading(21, 0), reading(22, 10)]} humidity={[reading(40, 0)]} />)
    ).not.toThrow();
  });

  it("shows loading and error states", () => {
    const { rerender } = render(<TelemetryChart temperature={[]} humidity={[]} loading />);
    expect(screen.getAllByText(/loading/i).length).toBeGreaterThan(0);
    rerender(<TelemetryChart temperature={[]} humidity={[]} error="Could not load sensor history." />);
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent("History unavailable: Could not load sensor history.");
  });
});
