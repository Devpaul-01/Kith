// src/config/email.js
//
// Outbound email through Brevo's transactional API (POST /v3/smtp/email).
// The client keeps the `emails.send({ from, to, subject, html, attachments })`
// shape the services already use.
//
// send() THROWS on any non-2xx response or timeout, so a rejected email is
// recorded as failed and retried instead of being marked delivered.

const logger = require('../utils/logger');

const BREVO_SEND_URL = 'https://api.brevo.com/v3/smtp/email';
const SEND_TIMEOUT_MS = 15_000;

let client;

/** "Kith <noreply@x.com>" or "noreply@x.com" -> Brevo's sender object. */
function parseSender(from) {
  const match = /^\s*(.*?)\s*<\s*([^<>]+?)\s*>\s*$/.exec(from);
  if (!match) return { email: from.trim() };
  const name = match[1].replace(/^"(.*)"$/, '$1');
  return name ? { name, email: match[2] } : { email: match[2] };
}

function createClient(apiKey) {
  async function send({ from, to, subject, html, attachments }) {
    const body = {
      sender: parseSender(from),
      to: [{ email: to }],
      subject,
      htmlContent: html,
    };
    if (attachments?.length) {
      // `content` is already base64.
      body.attachment = attachments.map((a) => ({ name: a.filename, content: a.content }));
    }

    const res = await fetch(BREVO_SEND_URL, {
      method: 'POST',
      headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Brevo rejected the email (HTTP ${res.status}): ${data.code || 'unknown'} ${data.message || ''}`.trim());
    }
    return data;
  }

  return { emails: { send } };
}

/** The email client, or null when email is not configured. */
function getEmailClient() {
  if (!client) {
    if (!process.env.BREVO_API_KEY || !process.env.EMAIL_FROM) {
      logger.warn('BREVO_API_KEY or EMAIL_FROM not set — email notifications disabled');
      return null;
    }
    client = createClient(process.env.BREVO_API_KEY);
  }
  return client;
}

module.exports = { getEmailClient, parseSender };
