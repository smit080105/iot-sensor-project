// Single entry point for every call to the backend.
//
// The session lives in an httpOnly cookie set by POST /api/auth/login, so the
// browser attaches it automatically once `credentials: "include"` is set.
// JavaScript never sees or stores the token.
//
// X-Requested-With is the CSRF guard the backend requires on state-changing
// requests (see backend/src/session.js).

export const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

let unauthorizedHandler = null;

/** Register a callback run whenever the API answers 401 (expired/revoked session). */
export function onUnauthorized(handler) {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = null;
  };
}

/** fetch() wrapper: same signature, but path is relative to API_BASE. */
export async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("X-Requested-With", "XMLHttpRequest");
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: "include",
  });
  if (response.status === 401 && unauthorizedHandler && !path.startsWith("/api/auth/")) {
    unauthorizedHandler();
  }
  return response;
}

/** apiFetch + JSON parsing + throws ApiError on non-2xx responses. */
export async function apiJson(path, options = {}) {
  const init = { ...options };
  if (init.body !== undefined && !(init.body instanceof FormData) && typeof init.body !== "string") {
    init.body = JSON.stringify(init.body);
    init.headers = { "Content-Type": "application/json", ...(init.headers || {}) };
  }
  const response = await apiFetch(path, init);
  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!response.ok) {
    const message = (body && body.error) || `Request failed (${response.status})`;
    throw new ApiError(message, response.status, body);
  }
  return body;
}

export function wsUrl() {
  return `${API_BASE.replace(/^http/, "ws")}/`;
}
