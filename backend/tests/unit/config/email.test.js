const { parseSender } = require('../../../src/config/email');

describe('Brevo email client', () => {
  const realFetch = global.fetch;
  const message = { from: 'Kith <noreply@example.com>', to: 'ada@example.com', subject: 'Hi', html: '<p>Hi</p>' };
  let getEmailClient;

  beforeEach(() => {
    jest.resetModules();
    process.env.BREVO_API_KEY = 'test-key';
    process.env.EMAIL_FROM = message.from;
    ({ getEmailClient } = require('../../../src/config/email'));
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ messageId: 'm1' }) });
  });

  afterAll(() => {
    global.fetch = realFetch;
    process.env.BREVO_API_KEY = '';
    delete process.env.EMAIL_FROM;
  });

  it('reads both forms of sender address', () => {
    expect(parseSender('Kith <a@b.co>')).toEqual({ name: 'Kith', email: 'a@b.co' });
    expect(parseSender('a@b.co')).toEqual({ email: 'a@b.co' });
  });

  it.each(['BREVO_API_KEY', 'EMAIL_FROM'])('is disabled without %s', (name) => {
    process.env[name] = '';
    expect(getEmailClient()).toBeNull();
  });

  it('posts the message and attachments to Brevo', async () => {
    await getEmailClient().emails.send({ ...message, attachments: [{ filename: 'a.csv', content: 'eA==' }] });

    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(init.headers['api-key']).toBe('test-key');
    expect(JSON.parse(init.body)).toEqual({
      sender: { name: 'Kith', email: 'noreply@example.com' },
      to: [{ email: 'ada@example.com' }],
      subject: 'Hi',
      htmlContent: '<p>Hi</p>',
      attachment: [{ name: 'a.csv', content: 'eA==' }],
    });
  });

  it('throws when Brevo rejects the email', async () => {
    global.fetch.mockResolvedValue({ ok: false, status: 401, json: async () => ({ code: 'unauthorized', message: 'Key not found' }) });
    await expect(getEmailClient().emails.send(message)).rejects.toThrow('HTTP 401): unauthorized Key not found');
  });
});
