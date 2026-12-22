const { Pool } = require("pg");
const logger = require("./logger");

// Connection settings: DATABASE_URL (as provided by Render, Heroku, Neon,
// Supabase…) takes precedence; otherwise the standard PG* variables are used.
// PGSSL=true enables TLS for managed databases; PGSSL_REJECT_UNAUTHORIZED=false
// is only for providers with self-signed certificates.
const ssl =
  process.env.PGSSL === "true" ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED !== "false" } : undefined;

const common = {
  max: Number(process.env.PG_POOL_MAX) || 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  application_name: "aerometry-backend",
  ...(ssl ? { ssl } : {}),
};

const pool = new Pool(
  process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL, ...common }
    : {
        host: process.env.PGHOST || "postgres",
        port: Number(process.env.PGPORT) || 5432,
        user: process.env.PGUSER || "iotuser",
        password: process.env.PGPASSWORD || "iotpassword",
        database: process.env.PGDATABASE || "iotdb",
        ...common,
      }
);

pool.on("error", (err) => {
  logger.error("Unexpected error on idle Postgres client", err);
});

module.exports = pool;
