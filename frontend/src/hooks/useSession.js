import { useCallback, useEffect, useState } from "react";
import { apiFetch, apiJson, onUnauthorized } from "../api";

/**
 * Cookie-based session state.
 *
 * status: "checking" while the initial /api/auth/me request is in flight,
 *         then "authenticated" or "anonymous".
 */
export function useSession() {
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState("checking");

  useEffect(() => {
    let cancelled = false;
    apiJson("/api/auth/me")
      .then((body) => {
        if (cancelled) return;
        setUser(body.user);
        setStatus("authenticated");
      })
      .catch(() => {
        if (cancelled) return;
        setUser(null);
        setStatus("anonymous");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const clearSession = useCallback(() => {
    setUser(null);
    setStatus("anonymous");
  }, []);

  // Any API call answering 401 (expired or revoked session) signs the user out.
  useEffect(() => onUnauthorized(clearSession), [clearSession]);

  const login = useCallback((nextUser) => {
    setUser(nextUser);
    setStatus("authenticated");
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Network failure: still clear local state; the cookie expires on its own.
    }
    clearSession();
  }, [clearSession]);

  return { user, status, login, logout };
}
