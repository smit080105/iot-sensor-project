const { parseCookies, getSessionToken, isCsrfSafe } = require("../../src/session");

describe("session helpers", () => {
  it("parses a cookie header, decoding values and keeping the first duplicate", () => {
    expect(parseCookies("a=1; remonet_session=abc%2Edef; a=2; flag")).toEqual({
      a: "1",
      remonet_session: "abc.def",
    });
  });

  it("returns an empty object for a missing header", () => {
    expect(parseCookies(undefined)).toEqual({});
  });

  it("reads the session token from the request", () => {
    expect(getSessionToken({ headers: { cookie: "remonet_session=tok" } })).toBe("tok");
    expect(getSessionToken({ headers: {} })).toBeNull();
  });

  it.each([
    ["GET", {}, true],
    ["HEAD", {}, true],
    ["POST", {}, false],
    ["PATCH", {}, false],
    ["POST", { "x-requested-with": "XMLHttpRequest" }, true],
  ])("isCsrfSafe(%s, %j) === %s", (method, headers, expected) => {
    expect(isCsrfSafe({ method, headers })).toBe(expected);
  });
});

describe("logger", () => {
  it("keeps every console-style argument in the message", () => {
    const logger = require("../../src/logger");
    const spy = jest.spyOn(logger.pino, "warn").mockImplementation(() => {});
    logger.warn("[mqtt] Skipping", "Temp", 42);
    expect(spy).toHaveBeenCalledWith("[mqtt] Skipping Temp 42");
  });
});
