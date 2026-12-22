module.exports = {
  testEnvironment: "node",
  testMatch: ["**/tests/**/*.test.js"],
  // Tests that need a real PostgreSQL run separately: npm run test:db
  testPathIgnorePatterns: ["/node_modules/", "/tests/db/"],
  clearMocks: true,
  restoreMocks: true,
  testTimeout: 10000,
  collectCoverageFrom: ["src/**/*.js", "!src/index.js", "!src/db.js"],
  // Floor just below current coverage: CI fails if a change lowers it. Raise over time.
  coverageThreshold: { global: { lines: 50, statements: 50 } },
  coverageReporters: ["text-summary", "lcov", "html"],
};
