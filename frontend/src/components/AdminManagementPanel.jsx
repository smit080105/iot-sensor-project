import React, { useCallback, useEffect, useState } from "react";
import { apiJson } from "../api";

const RULE_PRESETS = {
  HIGH_TEMPERATURE: {
    metric_type: "temperature",
    direction: "high",
    warning_threshold: 30,
    critical_threshold: 35,
    clear_threshold: 28,
    unit: "C",
  },
  VOLTAGE_SURGE: {
    metric_type: "voltage",
    direction: "high",
    warning_threshold: "",
    critical_threshold: 250,
    clear_threshold: 245,
    unit: "V",
  },
  VOLTAGE_SAG: {
    metric_type: "voltage",
    direction: "low",
    warning_threshold: 190,
    critical_threshold: "",
    clear_threshold: 200,
    unit: "V",
  },
  OVERCURRENT: {
    metric_type: "current",
    direction: "high",
    warning_threshold: 10,
    critical_threshold: 15,
    clear_threshold: 8,
    unit: "A",
  },
};

const initialRule = {
  alert_type: "HIGH_TEMPERATURE",
  dongle_id: "",
  ...RULE_PRESETS.HIGH_TEMPERATURE,
};

export default function AdminManagementPanel({ devices }) {
  const [rules, setRules] = useState([]);
  const [users, setUsers] = useState([]);
  const [ruleForm, setRuleForm] = useState(initialRule);
  const [userForm, setUserForm] = useState({ username: "", email: "", password: "", role: "viewer" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadData = useCallback(async () => {
    try {
      const [ruleRows, userRows] = await Promise.all([apiJson("/api/alert-rules"), apiJson("/api/users")]);
      setRules(ruleRows);
      setUsers(userRows);
      setError("");
    } catch (loadError) {
      setError(loadError.message);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function saveRule(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    const body = {
      ...ruleForm,
      dongle_id: ruleForm.dongle_id || null,
      warning_threshold: ruleForm.warning_threshold === "" ? null : Number(ruleForm.warning_threshold),
      critical_threshold: ruleForm.critical_threshold === "" ? null : Number(ruleForm.critical_threshold),
      clear_threshold: Number(ruleForm.clear_threshold),
    };
    try {
      await apiJson("/api/alert-rules", { method: "POST", body });
      setNotice("Alert rule saved.");
      await loadData();
    } catch (saveError) {
      setError(saveError.message);
    }
  }

  async function toggleRule(rule) {
    setError("");
    try {
      await apiJson(`/api/alert-rules/${rule.id}`, { method: "PATCH", body: { enabled: !rule.enabled } });
      await loadData();
    } catch (toggleError) {
      setError(toggleError.message);
    }
  }

  async function createUser(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    try {
      await apiJson("/api/users", { method: "POST", body: userForm });
      setUserForm({ username: "", email: "", password: "", role: "viewer" });
      setNotice("User account created.");
      await loadData();
    } catch (createError) {
      setError(createError.message);
    }
  }

  async function updateUser(user, changes) {
    setError("");
    try {
      await apiJson(`/api/users/${user.id}`, { method: "PATCH", body: changes });
      await loadData();
    } catch (updateError) {
      setError(updateError.message);
    }
  }

  function chooseAlertType(alertType) {
    setRuleForm((current) => ({ ...current, alert_type: alertType, ...RULE_PRESETS[alertType] }));
  }

  return (
    <div className="admin-grid-layout">
      <section className="dashboard-card">
        <h2 className="card-title">Configurable Alert Rules</h2>
        <form className="admin-form-grid" onSubmit={saveRule}>
          <label>
            Rule
            <select
              className="filter-select"
              value={ruleForm.alert_type}
              onChange={(event) => chooseAlertType(event.target.value)}
            >
              {Object.keys(RULE_PRESETS).map((type) => (
                <option key={type} value={type}>
                  {type.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </label>
          <label>
            Apply to device
            <select
              className="filter-select"
              value={ruleForm.dongle_id}
              onChange={(event) => setRuleForm({ ...ruleForm, dongle_id: event.target.value })}
            >
              <option value="">All devices (default)</option>
              {devices.map((device) => (
                <option key={device.dongle_id} value={device.dongle_id}>
                  {device.dongle_id}
                </option>
              ))}
            </select>
          </label>
          <label>
            Warning threshold
            <input
              className="filter-input"
              type="number"
              step="any"
              value={ruleForm.warning_threshold ?? ""}
              onChange={(event) => setRuleForm({ ...ruleForm, warning_threshold: event.target.value })}
            />
          </label>
          <label>
            Critical threshold
            <input
              className="filter-input"
              type="number"
              step="any"
              value={ruleForm.critical_threshold ?? ""}
              onChange={(event) => setRuleForm({ ...ruleForm, critical_threshold: event.target.value })}
            />
          </label>
          <label>
            Clear threshold
            <input
              className="filter-input"
              type="number"
              step="any"
              required
              value={ruleForm.clear_threshold}
              onChange={(event) => setRuleForm({ ...ruleForm, clear_threshold: event.target.value })}
            />
          </label>
          <button className="upload-action-btn" type="submit">
            Save rule
          </button>
        </form>
        <div className="table-container">
          <table>
            <thead>
              <tr>
                <th>Rule</th>
                <th>Scope</th>
                <th>Warning</th>
                <th>Critical</th>
                <th>Clear</th>
                <th>Enabled</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={rule.id}>
                  <td>{rule.alert_type.replace(/_/g, " ")}</td>
                  <td>{rule.dongle_id || "All devices"}</td>
                  <td>
                    {rule.warning_threshold ?? "N/A"} {rule.unit}
                  </td>
                  <td>
                    {rule.critical_threshold ?? "N/A"} {rule.unit}
                  </td>
                  <td>
                    {rule.clear_threshold} {rule.unit}
                  </td>
                  <td>
                    <button type="button" className="btn-refresh-audit" onClick={() => toggleRule(rule)}>
                      {rule.enabled ? "Disable" : "Enable"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="dashboard-card">
        <h2 className="card-title">Users & Roles</h2>
        <form className="admin-form-grid" onSubmit={createUser}>
          <label>
            Username
            <input
              className="filter-input"
              minLength={3}
              maxLength={50}
              required
              value={userForm.username}
              onChange={(event) => setUserForm({ ...userForm, username: event.target.value })}
            />
          </label>
          <label>
            Email
            <input
              className="filter-input"
              type="email"
              required
              value={userForm.email}
              onChange={(event) => setUserForm({ ...userForm, email: event.target.value })}
            />
          </label>
          <label>
            Temporary password
            <input
              className="filter-input"
              type="password"
              minLength={12}
              autoComplete="new-password"
              required
              value={userForm.password}
              onChange={(event) => setUserForm({ ...userForm, password: event.target.value })}
            />
          </label>
          <label>
            Role
            <select
              className="filter-select"
              value={userForm.role}
              onChange={(event) => setUserForm({ ...userForm, role: event.target.value })}
            >
              <option value="viewer">Viewer</option>
              <option value="operator">Operator</option>
              <option value="admin">Administrator</option>
            </select>
          </label>
          <button className="upload-action-btn" type="submit">
            Create user
          </button>
        </form>
        <div className="table-container">
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Email</th>
                <th>Role</th>
                <th>Account</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id}>
                  <td>{user.username}</td>
                  <td>{user.email}</td>
                  <td>
                    <select
                      className="filter-select"
                      value={user.role}
                      onChange={(event) => updateUser(user, { role: event.target.value })}
                    >
                      <option value="viewer">Viewer</option>
                      <option value="operator">Operator</option>
                      <option value="admin">Administrator</option>
                    </select>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn-refresh-audit"
                      onClick={() => updateUser(user, { is_active: !user.is_active })}
                    >
                      {user.is_active ? "Disable" : "Enable"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {error && (
        <p className="err-text" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="ok-text" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
