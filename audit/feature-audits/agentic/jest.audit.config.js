// Jest config for the agentic audit suite. Kept outside the repo's own jest
// projects so tests that reproduce open defects do not turn CI red.
//
// Needs the same services as `npm run test:integration` (Postgres on 54322,
// PostgREST behind /rest/v1 on 3001, Redis on 63790). From backend/:
//   TEST_DATABASE_URL=postgres://postgres:test@localhost:54322/kith_test \
//   npx jest -c ../audit/feature-audits/agentic/jest.audit.config.js --runInBand --forceExit
const path = require('path');

module.exports = {
  rootDir: path.resolve(__dirname, '../../../backend'),
  testEnvironment: 'node',
  setupFilesAfterEnv: ['<rootDir>/tests/setup.integration.js'],
  testMatch: ['<rootDir>/tests/audit-agentic/**/*.audit.test.js'],
};
