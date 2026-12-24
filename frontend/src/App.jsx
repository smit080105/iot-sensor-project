import React, { Suspense, lazy, useEffect, useState, useCallback, useRef } from "react";
import TelemetryChart from "./TelemetryChart";
import Login from "./Login";
import Sidebar from "./components/Sidebar";
import DashboardHeader from "./components/DashboardHeader";
import FilterBar from "./components/FilterBar";
import DeviceInfoPanel from "./components/DeviceInfoPanel";
import EnergyMetricsPanel from "./components/EnergyMetricsPanel";
import DeviceHeartbeatPanel from "./components/DeviceHeartbeatPanel";
import DeviceActivityTimeline from "./components/DeviceActivityTimeline";
import LiveFeedPanel from "./components/LiveFeedPanel";
import AlertsDrawer from "./components/AlertsDrawer";
import DeviceControlPanel from "./components/DeviceControlPanel";
import ErrorBoundary from "./components/ErrorBoundary";
import ChangePasswordDialog from "./components/ChangePasswordDialog";
import { useIoTWebSocket } from "./hooks/useIoTWebSocket";
import { useInterval } from "./hooks/useInterval";
import { useSession } from "./hooks/useSession";
import { apiFetch } from "./api";
import { rangeDates } from "./utils/dateRange";

// The admin console is only used by administrators, so it is code-split
// out of the main bundle and loaded on first visit.
const AdminPanel = lazy(() => import("./components/AdminPanel"));

const REFRESH_STORAGE_KEY = "aerometry.refreshInterval";

export default function App() {
  // Authentication & session state (httpOnly cookie; nothing in localStorage)
  const { user: currentUser, status: sessionStatus, login: handleLogin, logout } = useSession();
  const isAuthenticated = sessionStatus === "authenticated";

  // Device registry & UI navigation
  const [devices, setDevices] = useState([]);
  const [devicesErr, setDevicesErr] = useState(null);
  const [selectedDevice, setSelectedDevice] = useState(null);
  const [devicesExpanded, setDevicesExpanded] = useState(true);
  const [viewMode, setViewMode] = useState("dashboard"); // 'dashboard' | 'admin'
  const [isPasswordDialogOpen, setIsPasswordDialogOpen] = useState(false);

  // Auto-refresh interval (ms, or null = off). A UI preference, not sensitive,
  // so it is remembered in localStorage.
  const [refreshInterval, setRefreshInterval] = useState(() => {
    const saved = localStorage.getItem(REFRESH_STORAGE_KEY);
    if (saved === "off") return null;
    const ms = Number(saved);
    return Number.isFinite(ms) && ms >= 5000 ? ms : 10000;
  });
  const [lastSyncedAt, setLastSyncedAt] = useState(null);

  // Date filters
  const [initialRange] = useState(() => rangeDates("Last 24 hrs"));
  const [startDate, setStartDate] = useState(initialRange.start);
  const [endDate, setEndDate] = useState(initialRange.end);
  const [quickRange, setQuickRange] = useState("Last 24 hrs");
  const [chartTemperature, setChartTemperature] = useState([]);
  const [chartHumidity, setChartHumidity] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState(null);
  const [exportError, setExportError] = useState(null);
  const historyRequestId = useRef(0);
  const [activityAlerts, setActivityAlerts] = useState([]);
  const [activityStatusEvents, setActivityStatusEvents] = useState([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState(null);
  const activityRequestId = useRef(0);

  // Alerts & Incident drawer
  const [isAlertDrawerOpen, setIsAlertDrawerOpen] = useState(false);
  const [alertFilter, setAlertFilter] = useState("ACTIVE");

  // CSV upload state
  const [csvFile, setCsvFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState(null);
  const [uploadErr, setUploadErr] = useState(null);

  // Audit logs state
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditSummary, setAuditSummary] = useState(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditFilterAction, setAuditFilterAction] = useState("");

  // WebSocket real-time subscription
  const {
    wsStatus,
    connErr,
    setConnErr,
    setFeed,
    latest,
    setLatest,
    regLog,
    setRegLog,
    deviceStatuses,
    setDeviceStatuses,
    deviceFeeds,
    setDeviceFeeds,
    tempHistory,
    humHistory,
    alerts,
    setAlerts,
    alertSummary,
    setAlertSummary,
  } = useIoTWebSocket({ enabled: isAuthenticated });

  const closePasswordDialog = useCallback(() => setIsPasswordDialogOpen(false), []);

  const handleLogout = useCallback(() => {
    setViewMode("dashboard");
    logout();
  }, [logout]);

  const loadDevices = useCallback(() => {
    if (!isAuthenticated) return;
    apiFetch("/api/devices")
      .then((r) => {
        if (r.status === 401) throw new Error("Session expired");
        return r.json();
      })
      .then((data) => {
        if (Array.isArray(data)) {
          setDevices(data);
          setDevicesErr(null);
        }
      })
      .catch((e) => setDevicesErr(e.message));
  }, [isAuthenticated]);

  useEffect(() => {
    loadDevices();
  }, [loadDevices]);

  // Set default selected device on load
  useEffect(() => {
    if (devices.length > 0 && !selectedDevice) {
      setSelectedDevice(devices[0]);
    }
  }, [devices, selectedDevice]);

  const loadAuditLogs = useCallback(() => {
    if (!isAuthenticated || currentUser?.role !== "admin") return;
    setAuditLoading(true);
    const query = auditFilterAction ? `?action=${encodeURIComponent(auditFilterAction)}&limit=100` : `?limit=100`;

    Promise.all([
      apiFetch(`/api/audit${query}`).then((r) => r.json()),
      apiFetch("/api/audit/summary").then((r) => r.json()),
    ])
      .then(([logs, summary]) => {
        if (Array.isArray(logs)) setAuditLogs(logs);
        if (summary && !summary.error) setAuditSummary(summary);
      })
      .catch((e) => console.warn("Failed to load audit records:", e))
      .finally(() => setAuditLoading(false));
  }, [isAuthenticated, currentUser, auditFilterAction]);

  useEffect(() => {
    if (viewMode === "admin" && currentUser?.role === "admin") {
      loadAuditLogs();
    }
  }, [viewMode, currentUser, loadAuditLogs]);

  const pollSensors = useCallback(() => {
    if (!isAuthenticated) return;
    const getJson = (path) => apiFetch(path).then((r) => r.json());
    Promise.all([
      getJson("/api/sensors/latest"),
      getJson("/api/sensors?limit=25"),
      getJson("/api/debug/reg-log"),
      getJson("/api/status"),
      getJson("/api/feed"),
      getJson(`/api/alerts?status=${alertFilter === "ALL" ? "" : "ACTIVE"}`),
      getJson("/api/alerts/summary"),
    ])
      .then(([latestRows, feedRows, regLogRows, statusRows, deviceFeedRows, alertsData, summaryData]) => {
        setLatest(Array.isArray(latestRows) ? latestRows : []);
        setFeed(Array.isArray(feedRows) ? feedRows : []);

        setRegLog(Array.isArray(regLogRows) ? regLogRows : []);

        if (Array.isArray(statusRows)) {
          setDeviceStatuses(Object.fromEntries(statusRows.map((s) => [s.dongle_id, s])));
        }
        if (Array.isArray(deviceFeedRows)) {
          setDeviceFeeds(Object.fromEntries(deviceFeedRows.map((f) => [f.dongle_id, f])));
        }

        if (Array.isArray(alertsData)) setAlerts(alertsData);
        if (summaryData && typeof summaryData.active_total === "number") setAlertSummary(summaryData);

        setConnErr(null);
        setLastSyncedAt(new Date());
      })
      .catch((e) => setConnErr(e.message));
  }, [
    isAuthenticated,
    alertFilter,
    setLatest,
    setFeed,
    setRegLog,
    setDeviceStatuses,
    setDeviceFeeds,
    setAlerts,
    setAlertSummary,
    setConnErr,
  ]);

  const loadChartHistory = useCallback(async () => {
    if (!isAuthenticated || !selectedDevice?.mac_address) return;
    const requestId = ++historyRequestId.current;
    if (!startDate || !endDate || startDate > endDate) {
      setHistoryError("Choose a valid date range. The start date must not be after the end date.");
      setHistoryLoading(false);
      return;
    }
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const query = new URLSearchParams({
        start: startDate,
        end: endDate,
        mac_address: selectedDevice.mac_address,
        range: quickRange,
      });
      const response = await apiFetch(`/api/sensors/history?${query}`);
      const rows = await response.json();
      if (!response.ok) throw new Error(rows.error || `Could not load history (${response.status})`);
      if (requestId !== historyRequestId.current) return;
      const sortedRows = Array.isArray(rows) ? rows : [];
      setChartTemperature(sortedRows.filter((r) => r.sensor_type === "temperature"));
      setChartHumidity(sortedRows.filter((r) => r.sensor_type === "humidity"));
    } catch (error) {
      if (requestId !== historyRequestId.current) return;
      setChartTemperature([]);
      setChartHumidity([]);
      setHistoryError(error.message || "Could not load sensor history.");
    } finally {
      if (requestId === historyRequestId.current) setHistoryLoading(false);
    }
  }, [isAuthenticated, selectedDevice, startDate, endDate, quickRange]);

  useEffect(() => {
    if (selectedDevice) loadChartHistory();
  }, [selectedDevice, loadChartHistory]);

  const loadDeviceActivity = useCallback(async () => {
    if (!isAuthenticated || !selectedDevice?.dongle_id) return;
    const requestId = ++activityRequestId.current;
    if (!startDate || !endDate || startDate > endDate) {
      setActivityError("Choose a valid date range.");
      setActivityLoading(false);
      return;
    }
    setActivityLoading(true);
    setActivityError(null);
    try {
      const query = new URLSearchParams({
        dongle_id: selectedDevice.dongle_id,
        start: startDate,
        end: endDate,
        range: quickRange,
      });
      const [alertsResponse, statusResponse] = await Promise.all([
        apiFetch(`/api/alerts/history?${query}`),
        apiFetch(`/api/status/${encodeURIComponent(selectedDevice.dongle_id)}/history?${query}`),
      ]);
      const [alertsRows, statusRows] = await Promise.all([alertsResponse.json(), statusResponse.json()]);
      if (!alertsResponse.ok) throw new Error(alertsRows.error || `Could not load alerts (${alertsResponse.status})`);
      if (!statusResponse.ok)
        throw new Error(statusRows.error || `Could not load status history (${statusResponse.status})`);
      if (requestId === activityRequestId.current) {
        setActivityAlerts(Array.isArray(alertsRows) ? alertsRows : []);
        setActivityStatusEvents(Array.isArray(statusRows) ? statusRows : []);
      }
    } catch (error) {
      if (requestId !== activityRequestId.current) return;
      setActivityAlerts([]);
      setActivityStatusEvents([]);
      setActivityError(error.message || "Could not load alert history.");
    } finally {
      if (requestId === activityRequestId.current) setActivityLoading(false);
    }
  }, [isAuthenticated, selectedDevice, startDate, endDate, quickRange]);

  const exportTelemetryReport = useCallback(async () => {
    if (!selectedDevice?.mac_address) return;
    setExportError(null);
    try {
      const query = new URLSearchParams({
        start: startDate,
        end: endDate,
        mac_address: selectedDevice.mac_address,
      });
      const response = await apiFetch(`/api/reports/export.csv?${query}`);
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || `Report export failed (${response.status}).`);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `telemetry-${selectedDevice.dongle_id}-${startDate}-${endDate}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(error.message || "Could not export telemetry.");
    }
  }, [selectedDevice, startDate, endDate]);

  useEffect(() => {
    if (selectedDevice) loadDeviceActivity();
  }, [selectedDevice, loadDeviceActivity]);

  useEffect(() => {
    localStorage.setItem(REFRESH_STORAGE_KEY, refreshInterval === null ? "off" : String(refreshInterval));
  }, [refreshInterval]);

  // Periodic re-sync (live readings arrive over the WebSocket regardless).
  useInterval(pollSensors, refreshInterval);

  // With auto-refresh off, still load once on sign-in and when the alert filter changes.
  useEffect(() => {
    if (refreshInterval === null) pollSensors();
  }, [refreshInterval, pollSensors]);

  async function uploadCsv(e) {
    if (e) e.preventDefault();
    if (!csvFile) return;

    setUploading(true);
    setUploadResult(null);
    setUploadErr(null);

    try {
      const formData = new FormData();
      formData.append("file", csvFile);

      const res = await apiFetch("/api/devices/upload", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();

      if (!res.ok) {
        setUploadErr(data.error || `Upload failed (${res.status})`);
      } else {
        setUploadResult(data);
        setCsvFile(null);
        loadDevices();
        loadAuditLogs();
      }
    } catch (err) {
      setUploadErr(err.message);
    } finally {
      setUploading(false);
    }
  }

  const acknowledgeAlert = async (id) => {
    try {
      await apiFetch(`/api/alerts/${id}/acknowledge`, { method: "POST" });
      pollSensors();
      if (currentUser?.role === "admin") loadAuditLogs();
    } catch (err) {
      console.error("Failed to acknowledge alert:", err);
    }
  };

  const resolveAlert = async (id) => {
    try {
      await apiFetch(`/api/alerts/${id}/resolve`, { method: "POST" });
      pollSensors();
      if (currentUser?.role === "admin") loadAuditLogs();
    } catch (err) {
      console.error("Failed to resolve alert:", err);
    }
  };

  const selectedDeviceStatus = selectedDevice ? deviceStatuses[selectedDevice.dongle_id] : null;

  // Keep the device's firmware version in sync with what its heartbeat reports.
  // (Must run before the early returns below: hooks cannot be conditional.)
  useEffect(() => {
    const firmwareVersion = selectedDeviceStatus?.firmware_version;
    if (!selectedDevice || !firmwareVersion || selectedDevice.firmware_version === firmwareVersion) return;
    setSelectedDevice((current) =>
      current?.dongle_id === selectedDevice.dongle_id ? { ...current, firmware_version: firmwareVersion } : current
    );
    setDevices((current) =>
      current.map((device) =>
        device.dongle_id === selectedDevice.dongle_id ? { ...device, firmware_version: firmwareVersion } : device
      )
    );
  }, [selectedDevice, selectedDeviceStatus?.firmware_version]);

  if (sessionStatus === "checking") {
    return (
      <div className="login-overlay" role="status" aria-live="polite">
        <p className="login-subtitle">Restoring your session…</p>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Login onLogin={handleLogin} />;
  }

  const linkDown = connErr || wsStatus === "disconnected";
  const activeMac = selectedDevice?.mac_address || "";
  const deviceReadings = latest.filter((s) => s.mac_address === activeMac);
  const selectedDeviceFeed = selectedDevice ? deviceFeeds[selectedDevice.dongle_id] : null;

  const selectedDeviceLastActive = deviceReadings.length
    ? new Date(Math.max(...deviceReadings.map((r) => new Date(r.received_at).getTime()))).toISOString()
    : null;

  const selectedTempTrend = chartTemperature.filter((r) => r.mac_address === activeMac);
  const selectedHumTrend = chartHumidity.filter((r) => r.mac_address === activeMac);

  return (
    <div className="remonet-layout">
      {/* Sidebar Navigation */}
      <Sidebar
        devices={devices}
        selectedDevice={selectedDevice}
        setSelectedDevice={setSelectedDevice}
        viewMode={viewMode}
        setViewMode={setViewMode}
        devicesExpanded={devicesExpanded}
        setDevicesExpanded={setDevicesExpanded}
        currentUser={currentUser}
        handleLogout={handleLogout}
        onChangePassword={() => setIsPasswordDialogOpen(true)}
      />

      {/* Main Content Area */}
      <main className="main-content">
        {viewMode === "dashboard" ? (
          <>
            <DashboardHeader
              selectedDevice={selectedDevice}
              setSelectedDevice={setSelectedDevice}
              alertSummary={alertSummary}
              setIsAlertDrawerOpen={setIsAlertDrawerOpen}
              linkDown={linkDown}
            />

            <FilterBar
              quickRange={quickRange}
              setQuickRange={(range) => {
                setQuickRange(range);
                const dates = rangeDates(range);
                setStartDate(dates.start);
                setEndDate(dates.end);
              }}
              startDate={startDate}
              setStartDate={(date) => {
                setStartDate(date);
                setQuickRange("Custom range");
              }}
              endDate={endDate}
              setEndDate={(date) => {
                setEndDate(date);
                setQuickRange("Custom range");
              }}
              onLoadData={() => {
                loadChartHistory();
                loadDeviceActivity();
                pollSensors();
              }}
              selectedDevice={selectedDevice}
              onExportReport={exportTelemetryReport}
              exportError={exportError}
              refreshInterval={refreshInterval}
              setRefreshInterval={setRefreshInterval}
            />

            {selectedDevice ? (
              <div className="dashboard-grid-layout">
                {/* Left Column: Device Info, Metrics, Heartbeat & Feed */}
                <div className="column-left">
                  <ErrorBoundary name="Device panels" resetKey={selectedDevice.dongle_id}>
                    <DeviceInfoPanel
                      selectedDevice={selectedDevice}
                      selectedDeviceLastActive={selectedDeviceLastActive}
                    />

                    {currentUser?.role !== "viewer" && (
                      <DeviceControlPanel device={selectedDevice} currentUser={currentUser} />
                    )}

                    <EnergyMetricsPanel deviceReadings={deviceReadings} />

                    <DeviceHeartbeatPanel selectedDeviceStatus={selectedDeviceStatus} />

                    <LiveFeedPanel selectedDeviceFeed={selectedDeviceFeed} />
                  </ErrorBoundary>
                </div>

                {/* Right Column: Trend Graph */}
                <div className="column-right">
                  <ErrorBoundary name="Sensor trend chart" resetKey={selectedDevice.dongle_id}>
                    <div className="dashboard-card chart-card">
                      <TelemetryChart
                        temperature={selectedTempTrend}
                        humidity={selectedHumTrend}
                        loading={historyLoading}
                        error={historyError}
                      />
                    </div>
                  </ErrorBoundary>
                  <ErrorBoundary name="Activity timeline" resetKey={selectedDevice.dongle_id}>
                    <DeviceActivityTimeline
                      temperature={selectedTempTrend}
                      humidity={selectedHumTrend}
                      alerts={activityAlerts}
                      statusEvents={activityStatusEvents}
                      range={quickRange}
                      startDate={startDate}
                      endDate={endDate}
                      loading={activityLoading}
                      error={activityError}
                    />
                  </ErrorBoundary>
                </div>
              </div>
            ) : (
              <div className="empty-selection-placeholder">
                <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18" />
                  <line x1="7" y1="2" x2="7" y2="22" />
                </svg>
                <p>Select a device from the sidebar to display real-time sensor metrics and analysis trend lines.</p>
                {devicesErr && (
                  <p className="err-text" role="alert">
                    Could not load devices: {devicesErr}
                  </p>
                )}
              </div>
            )}

            {/* Footer Bar */}
            <footer className="main-footer-nav">
              <span className="footer-status">{tempHistory.length + humHistory.length} live points this session</span>
              <span className="footer-status" aria-live="off">
                {lastSyncedAt ? `Last synced ${lastSyncedAt.toLocaleTimeString()}` : "Not synced yet"}
                {" · "}
                {refreshInterval === null ? "auto-refresh off" : `auto-refresh every ${refreshInterval / 1000}s`}
              </span>
            </footer>
          </>
        ) : (
          <Suspense
            fallback={
              <p className="empty-text" role="status">
                Loading administration console…
              </p>
            }
          >
            <ErrorBoundary name="Administration console">
              <AdminPanel
                csvFile={csvFile}
                setCsvFile={setCsvFile}
                uploading={uploading}
                uploadResult={uploadResult}
                uploadErr={uploadErr}
                uploadCsv={uploadCsv}
                devices={devices}
                regLog={regLog}
                auditLogs={auditLogs}
                auditSummary={auditSummary}
                auditLoading={auditLoading}
                auditFilterAction={auditFilterAction}
                setAuditFilterAction={setAuditFilterAction}
                loadAuditLogs={loadAuditLogs}
              />
            </ErrorBoundary>
          </Suspense>
        )}
      </main>

      {/* Slide-over Incident & Alerts Center Drawer */}
      <AlertsDrawer
        isOpen={isAlertDrawerOpen}
        onClose={() => setIsAlertDrawerOpen(false)}
        alertSummary={alertSummary}
        alertFilter={alertFilter}
        setAlertFilter={setAlertFilter}
        alerts={alerts}
        acknowledgeAlert={acknowledgeAlert}
        resolveAlert={resolveAlert}
      />

      <ChangePasswordDialog
        open={isPasswordDialogOpen}
        onClose={closePasswordDialog}
        onPasswordChanged={() => {
          setIsPasswordDialogOpen(false);
          // The server revoked every session, this one included.
          handleLogout();
        }}
      />
    </div>
  );
}
