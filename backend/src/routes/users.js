const express = require("express");
const pool = require("../db");
const { hashPassword } = require("../authUtil");
const { requireAdmin } = require("../middleware/auth");
const { logAuditEvent, getClientIp } = require("../auditLogger");
const { disconnectUser } = require("../ws");
const logger = require("../logger");
const { validate, schemas } = require("../validation");

const router = express.Router();

router.use(requireAdmin);

router.get("/", async (req, res) => {
  try {
    const result = await pool.query("SELECT id, username, email, role, is_active, created_at FROM users ORDER BY id");
    res.json(result.rows);
  } catch (err) {
    logger.error("[users] Failed to list users:", err.message);
    res.status(500).json({ error: "Could not load users." });
  }
});

router.post(
  "/",
  validate(
    schemas.createUserBody,
    "body",
    "Provide a 3-50 character username, valid email, password of at least 12 characters, and supported role."
  ),
  async (req, res) => {
    const { username, email, password, role } = req.body; // already trimmed/normalised by zod
    try {
      const passwordHash = await hashPassword(password);
      const result = await pool.query(
        `INSERT INTO users (username, email, password_hash, role)
       VALUES ($1, $2, $3, $4)
       RETURNING id, username, email, role, is_active, created_at`,
        [username, email, passwordHash, role]
      );
      logAuditEvent({
        userId: req.user?.id,
        username: req.user?.username,
        action: "USER_CREATED",
        resourceType: "USER",
        resourceId: String(result.rows[0].id),
        ipAddress: getClientIp(req),
        details: { role },
      });
      res.status(201).json(result.rows[0]);
    } catch (err) {
      if (err.code === "23505") return res.status(409).json({ error: "Username or email is already in use." });
      logger.error("[users] Failed to create user:", err.message);
      res.status(500).json({ error: "Could not create user." });
    }
  }
);

router.patch(
  "/:id",
  validate(schemas.idParam, "params", "User id must be a positive integer."),
  validate(schemas.updateUserBody, "body", "Provide a valid role and/or boolean is_active value."),
  async (req, res) => {
    const { role, is_active: isActive } = req.body;
    const userId = String(req.validated.params.id); // normalised: "05" and "5" are the same user
    if (String(req.user.id) === userId && isActive === false) {
      return res.status(400).json({ error: "You cannot disable your own account." });
    }
    if (String(req.user.id) === userId && role && role !== "admin") {
      return res.status(400).json({ error: "You cannot remove your own administrator role." });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const activeAdmins = await client.query(
        "SELECT id FROM users WHERE role = 'admin' AND is_active = true ORDER BY id FOR UPDATE"
      );
      const current = await client.query("SELECT role, is_active FROM users WHERE id = $1 FOR UPDATE", [userId]);
      if (!current.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "User not found." });
      }
      if (
        current.rows[0].role === "admin" &&
        current.rows[0].is_active &&
        ((role !== undefined && role !== "admin") || isActive === false) &&
        activeAdmins.rowCount <= 1
      ) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "The last active administrator cannot be demoted or disabled." });
      }
      const result = await client.query(
        `UPDATE users
       SET role = COALESCE($1, role), is_active = COALESCE($2, is_active),
           auth_version = auth_version + 1
       WHERE id = $3
       RETURNING id, username, email, role, is_active, created_at`,
        [role ?? null, isActive ?? null, userId]
      );
      await client.query("COMMIT");
      disconnectUser(userId);
      logAuditEvent({
        userId: req.user?.id,
        username: req.user?.username,
        action: "USER_UPDATED",
        resourceType: "USER",
        resourceId: userId,
        ipAddress: getClientIp(req),
        details: { role, is_active: isActive },
      });
      res.json(result.rows[0]);
    } catch (err) {
      if (client) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          logger.error("[users] Failed to roll back user update:", rollbackError.message);
        }
      }
      logger.error("[users] Failed to update user:", err.message);
      res.status(500).json({ error: "Could not update user." });
    } finally {
      client?.release();
    }
  }
);

module.exports = router;
