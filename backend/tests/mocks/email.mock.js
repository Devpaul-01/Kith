// tests/mocks/email.mock.js
//
// jest.fn()-based mock of config/email.js's getEmailClient().emails.send(),
// used unconditionally (even in integration tests — Doc 3 Section 1's
// "mock external SaaS always" rule). We never want a test run to
// actually attempt to send a real email via Brevo.
//
// USAGE:
//   jest.mock('../../src/config/email', () => require('../mocks/email.mock'));
//
// Then in a test:
//   const { __mockEmailsSend } = require('../../../tests/mocks/email.mock');
//   expect(__mockEmailsSend).toHaveBeenCalledWith(expect.objectContaining({ to: 'user@example.com' }));

const mockEmailsSend = jest.fn(() => Promise.resolve({ data: { id: 'mock-email-id' }, error: null }));

const mockEmailClient = {
  emails: { send: mockEmailsSend },
};

function getEmailClient() {
  return mockEmailClient;
}

module.exports = {
  getEmailClient,
  // Exposed for test assertions / resetting.
  __mockEmailsSend: mockEmailsSend,
  __resetEmailMock: () => mockEmailsSend.mockClear(),
};
