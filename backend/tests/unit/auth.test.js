process.env.JWT_SECRET = "test-jwt-secret-key-123456789012345";
process.env.API_KEY = "test-api-key-abcdef123456";

const mockAuthDbQuery = jest.fn();
jest.mock("../../src/db", () => ({
  query: (...args) => mockAuthDbQuery(...args),
}));

const {
  hashPassword,
  comparePassword,
  generateToken,
  verifyToken,
} = require("../../src/authUtil");

const {
  authenticateToken,
  requireRole,
  requireAdmin,
  isValidApiKey,
  timingSafeEqual,
} = require("../../src/middleware/auth");

describe("Authentication & RBAC Unit Tests", () => {
  describe("Password Hashing & Verification (bcrypt)", () => {
    it("should hash a plain password and verify successfully", async () => {
      const password = "SecurePassword@2026!";
      const hash = await hashPassword(password);

      expect(typeof hash).toBe("string");
      expect(hash.startsWith("$2")).toBe(true);

      const isValid = await comparePassword(password, hash);
      expect(isValid).toBe(true);
    });

    it("should reject an incorrect password against a hash", async () => {
      const hash = await hashPassword("CorrectPassword");
      const isValid = await comparePassword("WrongPassword", hash);

      expect(isValid).toBe(false);
    });
  });

  describe("JWT Token Generation & Verification", () => {
    const mockUser = {
      id: 42,
      username: "alice_operator",
      email: "alice@remonet.io",
      role: "viewer",
    };

    it("should generate a signed JWT token containing user claims", () => {
      const token = generateToken(mockUser);
      expect(typeof token).toBe("string");

      const decoded = verifyToken(token);
      expect(decoded).not.toBeNull();
      expect(decoded.id).toBe(42);
      expect(decoded.username).toBe("alice_operator");
      expect(decoded.email).toBe("alice@remonet.io");
      expect(decoded.role).toBe("viewer");
    });

    it("should return null for malformed or tampered tokens", () => {
      const token = generateToken(mockUser);
      const tampered = token.slice(0, -5) + "abcde";

      const decoded = verifyToken(tampered);
      expect(decoded).toBeNull();
    });

    it("should return null for completely invalid token string", () => {
      expect(verifyToken("invalid.token.here")).toBeNull();
      expect(verifyToken("")).toBeNull();
    });
  });

  describe("Timing-safe Comparison & API Key Validation", () => {
    it("should validate matching strings safely", () => {
      expect(timingSafeEqual("my-secret-key", "my-secret-key")).toBe(true);
      expect(timingSafeEqual("my-secret-key", "wrong-secret-key")).toBe(false);
      expect(timingSafeEqual("short", "much-longer-string")).toBe(false);
    });

    it("should validate candidate against configured API_KEY", () => {
      expect(isValidApiKey("test-api-key-abcdef123456")).toBe(true);
      expect(isValidApiKey("wrong-key")).toBe(false);
      expect(isValidApiKey("")).toBe(false);
      expect(isValidApiKey(null)).toBe(false);
    });
  });

  describe("authenticateToken Middleware", () => {
    let req, res, next;

    beforeEach(() => {
      mockAuthDbQuery.mockReset();
      mockAuthDbQuery.mockResolvedValue({
        rows: [{ id: 1, username: "admin", email: "admin@test.local", role: "admin", auth_version: 0 }],
      });
      req = {
        header: jest.fn(),
        query: {},
        method: "GET",
        originalUrl: "/api/devices",
      };
      res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };
      next = jest.fn();
    });

    it("should authenticate a valid Bearer JWT token against the current user record", async () => {
      const token = generateToken({ id: 1, username: "admin", role: "admin" });
      req.header.mockImplementation((name) => {
        if (name.toLowerCase() === "authorization") return `Bearer ${token}`;
        return null;
      });

      await authenticateToken(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(req.user).toBeDefined();
      expect(req.user.username).toBe("admin");
      expect(req.user.role).toBe("admin");
      expect(res.status).not.toHaveBeenCalled();
    });

    it("should reject a token when the account session version has changed", async () => {
      mockAuthDbQuery.mockResolvedValueOnce({
        rows: [{ id: 1, username: "admin", role: "admin", auth_version: 1 }],
      });
      const token = generateToken({ id: 1, username: "admin", role: "admin", auth_version: 0 });
      req.header.mockImplementation((name) => {
        if (name.toLowerCase() === "authorization") return `Bearer ${token}`;
        return null;
      });

      await authenticateToken(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it("should reject an invalid Bearer token with 401", async () => {
      req.header.mockImplementation((name) => {
        if (name.toLowerCase() === "authorization") return "Bearer fake.jwt.token";
        return null;
      });

      await authenticateToken(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringMatching(/invalid token/i) })
      );
    });

    it("should authenticate a valid x-api-key header as admin service account", async () => {
      req.header.mockImplementation((name) => {
        if (name.toLowerCase() === "x-api-key") return "test-api-key-abcdef123456";
        return null;
      });

      await authenticateToken(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(req.user).toEqual({
        id: 0,
        username: "api-service",
        role: "admin",
      });
      expect(res.status).not.toHaveBeenCalled();
    });

    it("should reject an invalid x-api-key with 401", async () => {
      req.header.mockImplementation((name) => {
        if (name.toLowerCase() === "x-api-key") return "invalid-api-key";
        return null;
      });

      await authenticateToken(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringMatching(/unauthorized/i) })
      );
    });

    it("should reject requests missing both JWT and API key with 401", () => {
      req.header.mockReturnValue(null);

      authenticateToken(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });
  });

  describe("Role-Based Access Control (requireRole & requireAdmin)", () => {
    let req, res, next;

    beforeEach(() => {
      res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };
      next = jest.fn();
    });

    it("should allow request if user has required role", () => {
      req = { user: { username: "superadmin", role: "admin" } };
      const guard = requireRole("admin");

      guard(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    });

    it("should return 403 Forbidden if user role does not match required role", () => {
      req = { user: { username: "readonly_user", role: "viewer" } };
      const guard = requireRole("admin");

      guard(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringMatching(/forbidden/i) })
      );
    });

    it("should return 401 if user is not authenticated on requireRole", () => {
      req = {};
      const guard = requireAdmin;

      guard(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });
  });
});
