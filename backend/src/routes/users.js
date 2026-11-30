const express = require("express");
const pool = require("../db");
const { hashPassword } = require("../authUtil");
const { requireAdmin } = require("../middleware/auth");
const { logAuditEvent, getClientIp } = require("../auditLogger");
const { disconnectUser } = require("../ws");

const router = express.Router();
const VALID_ROLES = new Set(["viewer", "operator", "admin"]);

router.use(requireAdmin);

router.get("/", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, username, email, role, is_active, created_at FROM users ORDER BY id"
    );
    res.json(result.rows);
  } catch (err) {
    console.error("[users] Failed to list users:", err.message);
    res.status(500).json({ error: "Could not load users." });
  }
});

router.post("/", async (req, res) => {
  const { username, email, password, role = "viewer" } = req.body;
  if (typeof username !== "string" || username.trim().length < 3 || username.trim().length > 50 ||
      typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== "string" || password.length < 12 || !VALID_ROLES.has(role)) {
    return res.status(400).json({ error: "Provide a 3-50 character username, valid email, password of at least 12 characters, and supported role." });
  }
  try {
    const passwordHash = await hashPassword(password);
    const result = await pool.query(
      `INSERT INTO users (username, email, password_hash, role)
       VALUES ($1, $2, $3, $4)
       RETURNING id, username, email, role, is_active, created_at`,
      [username.trim(), email.trim().toLowerCase(), passwordHash, role]
    );
    logAuditEvent({
      userId: req.user?.id, username: req.user?.username, action: "USER_CREATED",
      resourceType: "USER", resourceId: String(result.rows[0].id), ipAddress: getClientIp(req),
      details: { role },
    });
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === "23505") return res.status(409).json({ error: "Username or email is already in use." });
    console.error("[users] Failed to create user:", err.message);
    res.status(500).json({ error: "Could not create user." });
  }
});

router.patch("/:id", async (req, res) => {
  const { role, is_active: isActive } = req.body;
  if ((role !== undefined && !VALID_ROLES.has(role)) ||
      (isActive !== undefined && typeof isActive !== "boolean") ||
      (role === undefined && isActive === undefined)) {
    return res.status(400).json({ error: "Provide a valid role and/or boolean is_active value." });
  }
  if (String(req.user.id) === req.params.id && isActive === false) {
    return res.status(400).json({ error: "You cannot disable your own account." });
  }
  if (String(req.user.id) === req.params.id && role && role !== "admin") {
    return res.status(400).json({ error: "You cannot remove your own administrator role." });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const activeAdmins = await client.query(
      "SELECT id FROM users WHERE role = 'admin' AND is_active = true ORDER BY id FOR UPDATE"
    );
    const current = await client.query(
      "SELECT role, is_active FROM users WHERE id = $1 FOR UPDATE",
      [req.params.id]
    );
    if (!current.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "User not found." });
    }
    if (current.rows[0].role === "admin" && current.rows[0].is_active &&
        ((role !== undefined && role !== "admin") || isActive === false) &&
        activeAdmins.rowCount <= 1) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "The last active administrator cannot be demoted or disabled." });
    }
    const result = await client.query(
      `UPDATE users
       SET role = COALESCE($1, role), is_active = COALESCE($2, is_active),
           auth_version = auth_version + 1
       WHERE id = $3
       RETURNING id, username, email, role, is_active, created_at`,
      [role ?? null, isActive ?? null, req.params.id]
    );
    await client.query("COMMIT");
    disconnectUser(req.params.id);
    logAuditEvent({
      userId: req.user?.id, username: req.user?.username, action: "USER_UPDATED",
      resourceType: "USER", resourceId: req.params.id, ipAddress: getClientIp(req),
      details: { role, is_active: isActive },
    });
    res.json(result.rows[0]);
  } catch (err) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("[users] Failed to roll back user update:", rollbackError.message);
      }
    }
    console.error("[users] Failed to update user:", err.message);
    res.status(500).json({ error: "Could not update user." });
  } finally {
    client?.release();
  }
});

module.exports = router;
