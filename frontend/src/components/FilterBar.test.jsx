import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import FilterBar from "./FilterBar";

function renderBar(overrides = {}) {
  const props = {
    quickRange: "Last 24 hrs",
    setQuickRange: vi.fn(),
    startDate: "2026-12-01",
    setStartDate: vi.fn(),
    endDate: "2026-12-07",
    setEndDate: vi.fn(),
    onLoadData: vi.fn(),
    refreshInterval: 10000,
    setRefreshInterval: vi.fn(),
    onExportReport: vi.fn(),
    exportError: null,
    selectedDevice: { dongle_id: "DNG001" },
    ...overrides,
  };
  render(<FilterBar {...props} />);
  return props;
}

describe("<FilterBar />", () => {
  it("reports quick-range changes", async () => {
    const props = renderBar();
    await userEvent.selectOptions(screen.getByLabelText(/quick range/i), "Last 7 days");
    expect(props.setQuickRange).toHaveBeenCalledWith("Last 7 days");
  });

  it("constrains the date inputs to each other", () => {
    renderBar();
    expect(screen.getByLabelText(/start date/i)).toHaveAttribute("max", "2026-12-07");
    expect(screen.getByLabelText(/end date/i)).toHaveAttribute("min", "2026-12-01");
  });

  it("triggers load and export actions", async () => {
    const props = renderBar();
    await userEvent.click(screen.getByRole("button", { name: /load data/i }));
    await userEvent.click(screen.getByRole("button", { name: /export csv/i }));
    expect(props.onLoadData).toHaveBeenCalledTimes(1);
    expect(props.onExportReport).toHaveBeenCalledTimes(1);
  });

  it("disables export until a device is selected", () => {
    renderBar({ selectedDevice: null });
    expect(screen.getByRole("button", { name: /export csv/i })).toBeDisabled();
  });

  it("announces export errors", () => {
    renderBar({ exportError: "Report export failed (500)." });
    expect(screen.getByRole("alert")).toHaveTextContent("Report export failed (500).");
  });

  it("lets the user change or turn off auto-refresh", async () => {
    const props = renderBar();
    const select = screen.getByLabelText(/auto refresh/i);
    expect(select).toHaveValue("10000");
    await userEvent.selectOptions(select, "Every 1 min");
    expect(props.setRefreshInterval).toHaveBeenLastCalledWith(60000);
    await userEvent.selectOptions(select, "Off");
    expect(props.setRefreshInterval).toHaveBeenLastCalledWith(null);
  });

  it("shows Off when auto-refresh is disabled", () => {
    renderBar({ refreshInterval: null });
    expect(screen.getByLabelText(/auto refresh/i)).toHaveValue("off");
  });
});
