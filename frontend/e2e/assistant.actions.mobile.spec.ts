import type { Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { createWorkspace } from './support/api';
import { openAssistant, replies, say, userMessages } from './support/assistant';

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
test.use({
  launchOptions: {
    ...(executablePath ? { executablePath } : {}),
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

const fits = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

test.describe('Assistant on a phone: message actions and voice', () => {
  test('actions show without hovering, and recording fits the composer', async ({ signIn }, testInfo) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin, { permissions: ['microphone'] });
    await openAssistant(page);
    await say(page, 'Good morning');
    await expect(replies(page)).toHaveCount(1);
    await expect(userMessages(page).getByRole('button', { name: 'Send again' })).toBeVisible();

    await page.getByRole('button', { name: 'Record a message' }).tap();
    for (const name of ['Discard recording', 'Stop recording and transcribe', 'Send message']) {
      await expect(page.getByRole('button', { name })).toBeInViewport();
    }
    await fits(page);
    await testInfo.attach('recording.png', { body: await page.screenshot(), contentType: 'image/png' });
    await page.getByRole('button', { name: 'Stop recording and transcribe' }).tap();
    await expect(page.getByRole('textbox', { name: 'Message the assistant' })).toHaveValue('Who has not paid yet?');
    await fits(page);
  });
});
