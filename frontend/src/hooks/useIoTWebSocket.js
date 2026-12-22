import { useState, useEffect, useRef, useCallback } from "react";
import { wsUrl } from "../api";

const HISTORY_CAP = 200;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30000;
const SESSION_REVOKED_CODE = 4001;

/** Exponential backoff with jitter: 1s, 2s, 4s … capped at 30s. */
export function reconnectDelay(attempt) {
  const exp = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt);
  return Math.round(exp / 2 + Math.random() * (exp / 2));
}

function mergeLatest(prev, rows) {
  const copy = [...prev];
  for (const r of rows) {
    const key = `${r.sensor_id}::${r.sensor_type}`;
    const idx = copy.findIndex((s) => `${s.sensor_id}::${s.sensor_type}` === key);
    if (idx >= 0) copy[idx] = r;
    else copy.push(r);
  }
  return copy;
}

/**
 * Custom hook managing WebSocket connection lifecycle and real-time telemetry dispatching
 */
export function useIoTWebSocket({ enabled }) {
  const [wsStatus, setWsStatus] = useState("connecting");
  const [connErr, setConnErr] = useState(null);

  const [feed, setFeed] = useState([]);
  const [latest, setLatest] = useState([]);
  const [regLog, setRegLog] = useState([]);
  const [deviceStatuses, setDeviceStatuses] = useState({});
  const [deviceFeeds, setDeviceFeeds] = useState({});

  const [tempHistory, setTempHistory] = useState([]);
  const [humHistory, setHumHistory] = useState([]);

  const [alerts, setAlerts] = useState([]);
  const [alertSummary, setAlertSummary] = useState({
    active_total: 0,
    critical: 0,
    warning: 0,
    acknowledged: 0,
  });

  const appendHistory = useCallback((rows) => {
    const temps = rows.filter((r) => r.sensor_type === "temperature");
    const hums = rows.filter((r) => r.sensor_type === "humidity");
    if (temps.length) setTempHistory((prev) => [...prev, ...temps].slice(-HISTORY_CAP));
    if (hums.length) setHumHistory((prev) => [...prev, ...hums].slice(-HISTORY_CAP));
  }, []);

  const wsRef = useRef(null);

  useEffect(() => {
    if (!enabled) return;
    let reconnectTimer;
    let cancelled = false;
    let attempt = 0;

    function connect() {
      // The browser attaches the httpOnly session cookie to the handshake,
      // so no token ever appears in the URL (where it would be logged).
      const ws = new WebSocket(wsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setWsStatus("connected");
        setConnErr(null);
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);

          if (msg.type === "raw-feed") {
            const rows = Array.isArray(msg.data) ? msg.data : [msg.data];
            setFeed((prev) => [...rows, ...prev].slice(0, 50));
            setLatest((prev) => mergeLatest(prev, rows));
            appendHistory(rows);
          }

          if (msg.type === "reg-log") {
            setRegLog((prev) => [msg.data, ...prev].slice(0, 30));
          }

          if (msg.type === "device-status") {
            setDeviceStatuses((prev) => ({ ...prev, [msg.data.dongle_id]: msg.data }));
          }

          if (msg.type === "device-feed") {
            setDeviceFeeds((prev) => ({ ...prev, [msg.data.dongle_id]: msg.data }));
          }

          if (msg.type === "new-alert") {
            setAlerts((prev) => [msg.data, ...prev.filter((a) => a.id !== msg.data.id)]);
            setAlertSummary((prev) => ({
              ...prev,
              active_total: prev.active_total + 1,
              critical: msg.data.severity === "CRITICAL" ? prev.critical + 1 : prev.critical,
              warning: msg.data.severity === "WARNING" ? prev.warning + 1 : prev.warning,
            }));
          }

          if (msg.type === "alert-resolved") {
            setAlerts((prev) =>
              prev.map((a) =>
                a.id === msg.data.id ? { ...a, status: "RESOLVED", resolved_at: msg.data.resolved_at } : a
              )
            );
            setAlertSummary((prev) => ({
              ...prev,
              active_total: Math.max(0, prev.active_total - 1),
              critical: msg.data.severity === "CRITICAL" ? Math.max(0, prev.critical - 1) : prev.critical,
              warning: msg.data.severity === "WARNING" ? Math.max(0, prev.warning - 1) : prev.warning,
            }));
          }

          if (msg.type === "alert-acknowledged") {
            setAlerts((prev) => prev.map((a) => (a.id === msg.data.id ? { ...a, status: "ACKNOWLEDGED" } : a)));
          }
        } catch (e) {
          console.warn("[ws] could not parse message", e);
        }
      };

      ws.onclose = (event) => {
        if (cancelled) return;
        setWsStatus("disconnected");
        if (event?.code === SESSION_REVOKED_CODE) return; // the REST 401 handler signs the user out
        reconnectTimer = setTimeout(connect, reconnectDelay(attempt));
        attempt += 1;
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    connect();

    return () => {
      cancelled = true;
      clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
    };
  }, [enabled, appendHistory]);

  return {
    wsStatus,
    connErr,
    setConnErr,
    feed,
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
    setTempHistory,
    humHistory,
    setHumHistory,
    alerts,
    setAlerts,
    alertSummary,
    setAlertSummary,
  };
}
