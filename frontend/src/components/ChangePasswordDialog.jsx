import React, { useEffect, useRef, useState } from "react";
import { apiJson } from "../api";

const MIN_LENGTH = 12;

/**
 * Modal form for POST /api/auth/change-password. A successful change revokes
 * every session on the server, so the user is signed out afterwards.
 */
export default function ChangePasswordDialog({ open, onClose, onPasswordChanged }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const firstFieldRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    setCurrent("");
    setNext("");
    setConfirm("");
    setError(null);
    firstFieldRef.current?.focus();
    const onKey = (event) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  function validate() {
    if (next.length < MIN_LENGTH) return `The new password must be at least ${MIN_LENGTH} characters.`;
    if (next === current) return "Choose a new password different from the current one.";
    if (next !== confirm) return "The new passwords do not match.";
    return null;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiJson("/api/auth/change-password", {
        method: "POST",
        body: { current_password: current, new_password: next },
      });
      onPasswordChanged();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="change-password-title">
        <h2 id="change-password-title" className="card-title">
          Change password
        </h2>
        <p className="empty-text">You will be signed out on every device and asked to sign in again.</p>

        {error && (
          <p className="err-text" role="alert">
            {error}
          </p>
        )}

        <form className="modal-form" onSubmit={handleSubmit} noValidate>
          <label htmlFor="cp-current">Current password</label>
          <input
            ref={firstFieldRef}
            id="cp-current"
            type="password"
            className="filter-input"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />

          <label htmlFor="cp-new">New password</label>
          <input
            id="cp-new"
            type="password"
            className="filter-input"
            autoComplete="new-password"
            aria-describedby="cp-hint"
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
          <small id="cp-hint" className="empty-text">
            At least {MIN_LENGTH} characters.
          </small>

          <label htmlFor="cp-confirm">Confirm new password</label>
          <input
            id="cp-confirm"
            type="password"
            className="filter-input"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />

          <div className="modal-actions">
            <button type="button" className="btn-pagination" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn-load-data" disabled={busy}>
              {busy ? "Saving…" : "Change password"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
