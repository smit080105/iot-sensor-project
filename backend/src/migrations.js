const fs = require("fs");
const path = require("path");
const pool = require("./db");
const logger = require("./logger");

const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR || path.resolve(__dirname, "../../database/migrations");

async function runMigrations() {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(741852963)");
    await client.query(`
      CREATE TABLE IF NOT EXISTS app_migrations (
        name VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((name) => /^\d+_.+\.sql$/.test(name))
      .sort();

    for (const name of files) {
      const alreadyApplied = await client.query("SELECT 1 FROM app_migrations WHERE name = $1", [name]);
      if (alreadyApplied.rowCount) continue;

      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, name), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO app_migrations (name) VALUES ($1)", [name]);
        await client.query("COMMIT");
        logger.info(`[db] applied migration ${name}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Database migration ${name} failed: ${error.message}`, { cause: error });
      }
    }
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(741852963)");
    } finally {
      client.release();
    }
  }
}

module.exports = { runMigrations };
