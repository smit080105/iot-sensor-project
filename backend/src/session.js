// Browser session handling.
//
// The dashboard's JWT lives in an httpOnly cookie, never in localStorage:
// JavaScript (including any injected script) cannot read it, so an XSS bug
// can no longer exfiltrate a reusable session token.
//
// CSRF defence for cookie-authenticated requests is layered:
//   1. SameSite=Strict (default) stops the browser sending the cookie on
//      cross-site requests at all.
//   2. Every state-changing request must carry the X-Requested-With header.
//      Browsers only allow cross-origin custom headers after a CORS preflight,
//      and CORS only allows ALLOWED_ORIGIN, so a forged form/fetch from
//      another site cannot add it.

const SESSION_COOKIE = "remonet_session";
const CSRF_HEADER = "x-requested-with";
const SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000; // matches the JWT expiry in authUtil

function cookieOptions() {
  const sameSite = (process.env.COOKIE_SAMESITE || "strict").toLowerCase();
  // SameSite=None is only honoured by browsers together with Secure.
  const secure = process.env.COOKIE_SECURE
    ? process.env.COOKIE_SECURE === "true"
    : process.env.NODE_ENV === "production" || sameSite === "none";
  return {
    httpOnly: true,
    secure,
    sameSite,
    path: "/",
    ...(process.env.COOKIE_DOMAIN ? { domain: process.env.COOKIE_DOMAIN } : {}),
  };
}

function setSessionCookie(res, token) {
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(), maxAge: SESSION_MAX_AGE_MS });
}

function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, cookieOptions());
}

/** Minimal RFC 6265 cookie header parser (avoids a dependency for one cookie). */
function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name || cookies[name] !== undefined) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

function getSessionToken(req) {
  return parseCookies(req.headers?.cookie)[SESSION_COOKIE] || null;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function isCsrfSafe(req) {
  return SAFE_METHODS.has(req.method) || Boolean(req.headers?.[CSRF_HEADER]);
}

module.exports = {
  SESSION_COOKIE,
  CSRF_HEADER,
  setSessionCookie,
  clearSessionCookie,
  parseCookies,
  getSessionToken,
  isCsrfSafe,
};
