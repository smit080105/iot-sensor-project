import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import DashboardHeader from "./DashboardHeader";

const noAlerts = { active_total: 0, critical: 0, warning: 0, acknowledged: 0 };

function renderHeader(overrides = {}) {
  const props = {
    selectedDevice: { dongle_id: "dng001", product_type: "sensor" },
    setSelectedDevice: vi.fn(),
    alertSummary: noAlerts,
    setIsAlertDrawerOpen: vi.fn(),
    linkDown: false,
    ...overrides,
  };
  render(<DashboardHeader {...props} />);
  return props;
}

describe("<DashboardHeader />", () => {
  it("shows the selected device as the page heading", () => {
    renderHeader();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("DNG001");
  });

  it("offers a labelled back button only when a device is selected", async () => {
    const props = renderHeader();
    await userEvent.click(screen.getByRole("button", { name: /back to overview/i }));
    expect(props.setSelectedDevice).toHaveBeenCalledWith(null);
  });

  it("hides the back button on the overview", () => {
    renderHeader({ selectedDevice: null });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("DASHBOARD");
    expect(screen.queryByRole("button", { name: /back/i })).not.toBeInTheDocument();
  });

  it("describes the alert count to screen readers", () => {
    renderHeader({ alertSummary: { ...noAlerts, active_total: 3, critical: 1 } });
    expect(screen.getByRole("button", { name: "Open alert center: 3 active alerts, 1 critical" })).toBeInTheDocument();
  });

  it("uses singular wording and opens the drawer", async () => {
    const props = renderHeader({ alertSummary: { ...noAlerts, active_total: 1 } });
    await userEvent.click(screen.getByRole("button", { name: "Open alert center: 1 active alert" }));
    expect(props.setIsAlertDrawerOpen).toHaveBeenCalledWith(true);
  });

  it("announces the live connection state", () => {
    renderHeader({ linkDown: true });
    expect(screen.getByRole("status")).toHaveTextContent("Offline");
  });
});
