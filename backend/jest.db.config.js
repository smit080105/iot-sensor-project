// Tests in tests/db/ run against a real PostgreSQL instance (PG* env vars).
// They DROP and recreate the public schema: use a throwaway database only.
module.exports = {
  testEnvironment: "node",
  testMatch: ["**/tests/db/**/*.db.test.js"],
  testTimeout: 30000,
};
