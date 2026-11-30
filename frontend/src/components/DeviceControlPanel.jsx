import React, { useCallback, useEffect, useState } from "react";

export default function DeviceControlPanel({ device, currentUser, apiBase, getAuthHeaders }) {
  const [configText, setConfigText] = useState('{\n  "sampling_interval_seconds": 30\n}');
  const [firmwareVersion, setFirmwareVersion] = useState("");
  const [commands, setCommands] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const loadCommands = useCallback(async () => {
    if (!device?.dongle_id) return;
    try {
      const response = await fetch(
        `${apiBase}/api/devices/${encodeURIComponent(device.dongle_id)}/commands`,
        { headers: getAuthHeaders() }
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load command history.");
      setCommands(result);
    } catch (loadError) {
      setError(loadError.message);
    }
  }, [device, apiBase, getAuthHeaders]);

  useEffect(() => {
    loadCommands();
    const timer = window.setInterval(loadCommands, 10000);
    return () => window.clearInterval(timer);
  }, [loadCommands]);

  async function sendCommand(path, body, successMessage) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(
        `${apiBase}/api/devices/${encodeURIComponent(device.dongle_id)}/${path}`,
        {
          method: "POST",
          headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not send device command.");
      setMessage(`${successMessage} Command ID: ${result.command_id}`);
      await loadCommands();
    } catch (sendError) {
      setError(sendError.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitConfig(event) {
    event.preventDefault();
    let config;
    try {
      config = JSON.parse(configText);
    } catch {
      setError("Configuration must be valid JSON.");
      return;
    }
    await sendCommand("config", { config }, "Configuration queued.");
  }

  if (!device) return null;

  return (
    <section className="dashboard-card">
      <h2 className="card-title">Device Controls</h2>
      <form className="device-command-form" onSubmit={submitConfig}>
        <label htmlFor="device-config">Remote configuration (JSON)</label>
        <textarea
          id="device-config"
          className="filter-input device-config-editor"
          value={configText}
          onChange={(event) => setConfigText(event.target.value)}
          spellCheck="false"
        />
        <button className="upload-action-btn" type="submit" disabled={busy || currentUser?.role === "viewer"}>
          {busy ? "Sending..." : "Send configuration"}
        </button>
      </form>

      {currentUser?.role === "admin" && (
        <form className="device-command-form" onSubmit={(event) => {
          event.preventDefault();
          sendCommand("firmware", { version: firmwareVersion }, "Firmware update command queued.");
        }}>
          <label htmlFor="firmware-version">Firmware version (HTTPS manifest configured server-side)</label>
          <input
            id="firmware-version"
            className="filter-input"
            value={firmwareVersion}
            onChange={(event) => setFirmwareVersion(event.target.value)}
            required
            pattern="[A-Za-z0-9._+-]{1,100}"
          />
          <button className="btn-refresh-audit" type="submit" disabled={busy}>Queue firmware update</button>
        </form>
      )}

      {error && <p className="err-text" role="alert">{error}</p>}
      {message && <p className="ok-text" role="status">{message}</p>}
      <div className="table-container">
        <table>
          <thead><tr><th>Requested</th><th>Command</th><th>Status</th></tr></thead>
          <tbody>{commands.map((command) => (
            <tr key={command.id}>
              <td>{new Date(command.created_at).toLocaleString()}</td>
              <td>{command.config.type}</td>
              <td>{command.status}</td>
            </tr>
          ))}
          {commands.length === 0 && <tr><td colSpan={3} className="empty-text">No remote commands sent.</td></tr>}
        </tbody>
      </table>
      </div>
    </section>
  );
}
