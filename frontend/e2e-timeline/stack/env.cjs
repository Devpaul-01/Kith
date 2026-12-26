// Ports and secrets for the disposable Timeline E2E stack. Test values only.
module.exports = {
  API: 'http://localhost:3100',
  APP: 'http://localhost:5273',
  GATEWAY: 'http://localhost:3005',
  DATABASE_URL: process.env.TEST_DATABASE_URL || 'postgres://postgres:test@localhost:5432/kith_test',
  REDIS_URL: process.env.TEST_REDIS_URL || 'redis://localhost:63790/3',
};
