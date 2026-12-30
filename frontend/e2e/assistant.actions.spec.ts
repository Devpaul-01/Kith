/**
 * Message actions, voice input and the "open it" link on executed cards. The
 * microphone is Chromium's fake capture device; everything behind it is real
 * except the model (see support/scripted-model.cjs).
 */
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { addMember, call, createEvent, createWorkspace, recordContribution } from './support/api';
import { sqlValue } from './support/env';
import { openAssistant, proposal, replies, savedMessages, say, userMessages, watchChat } from './support/assistant';

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
test.use({
  launchOptions: {
    ...(executablePath ? { executablePath } : {}),
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

const microphone = { permissions: ['microphone', 'clipboard-read', 'clipboard-write'] };
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message the assistant' });
const record = (page: Page) => page.getByRole('button', { name: 'Record a message' });
const stop = (page: Page) => page.getByRole('button', { name: 'Stop recording and transcribe' });
const TRANSCRIPT = 'Who has not paid yet?';

test.describe('Assistant: message actions', () => {
  test('copy, edit and send again work, and keep what is being typed', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin, microphone);
    await openAssistant(page);
    await say(page, 'Good morning');
    await expect(replies(page)).toHaveCount(1);
    const first = userMessages(page).first();

    await first.hover();
    await first.getByRole('button', { name: 'Copy message' }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Good morning');

    await composer(page).fill('half written');
    await first.hover();
    await first.getByRole('button', { name: 'Send again' }).click();
    await expect(replies(page)).toHaveCount(2);
    await expect(composer(page)).toHaveValue('half written');

    await first.hover();
    await first.getByRole('button', { name: 'Edit message' }).click();
    await expect(composer(page)).toHaveValue('half written\nGood morning');
    await expect(composer(page)).toBeFocused();

    await page.reload();
    await expect(userMessages(page)).toHaveCount(2);
    expect(savedMessages(ws.id).filter(([role]) => role === 'user').map(([, text]) => text))
      .toEqual(['Good morning', 'Good morning']);

    const { violations } = await new AxeBuilder({ page }).include('[data-testid="assistant-page"]').analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  });

  test('a message that produced a card cannot be sent again, even after a reload', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);
    await say(page, 'Please create an event "Picnic"');
    await expect(proposal(page)).toHaveAttribute('data-status', 'pending');
    await expect(page.getByRole('button', { name: 'Edit message' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Send again' })).toHaveCount(0);
    await page.reload();
    await expect(proposal(page)).toHaveAttribute('data-status', 'pending');
    await expect(page.getByRole('button', { name: 'Send again' })).toHaveCount(0);
  });
});

test.describe('Assistant: voice input', () => {
  test('a recording becomes editable text and nothing is sent', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin, microphone);
    const sent = watchChat(page);
    await openAssistant(page);
    await composer(page).fill('Before:');

    await record(page).click();
    await expect(page.getByRole('status').filter({ hasText: 'Recording 0:0' })).toBeVisible();
    await page.waitForTimeout(1200);
    const upload = page.waitForRequest((r) => r.url().endsWith('/agent/transcribe'));
    await stop(page).click();
    const request = await upload;
    expect(request.headers()['content-type']).toMatch(/^audio\/webm/);
    expect((await request.response())?.status()).toBe(200);

    await expect(composer(page)).toHaveValue(`Before:\n${TRANSCRIPT}`);
    await expect(record(page)).toBeEnabled();
    expect(sent).toHaveLength(0);
  });

  test('a failed upload is explained and can be retried; a discarded recording is never uploaded', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin, microphone);
    await openAssistant(page);
    let uploads = 0;
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/agent/transcribe')) uploads += 1; });

    await record(page).click();
    await page.getByRole('button', { name: 'Discard recording' }).click();
    await expect(record(page)).toBeEnabled();
    expect(uploads).toBe(0);

    await page.route('**/agent/transcribe', (route) => route.abort(), { times: 1 });
    await record(page).click();
    await page.waitForTimeout(500);
    await stop(page).click();
    await expect(page.getByText("The recording couldn't be transcribed.")).toBeVisible();
    await expect(composer(page)).toHaveValue('');

    await record(page).click();
    await page.waitForTimeout(500);
    await stop(page).click();
    await expect(composer(page)).toHaveValue(TRANSCRIPT);
  });

  test('refusing the microphone says how to allow it', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
    });
    await openAssistant(page);
    await record(page).click();
    await expect(page.getByText('Allow microphone access to record a message.')).toBeVisible();
    await expect(record(page)).toBeEnabled();
  });

  test('recording during the first reply of a new chat survives the chat getting its address', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin, microphone);
    await openAssistant(page);
    await say(page, 'Please stream slowly');
    await record(page).click();
    await expect(stop(page)).toBeVisible();
    await expect(page).toHaveURL(/\/app\/assistant\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await expect(stop(page)).toBeVisible();
    await stop(page).click();
    await expect(composer(page)).toHaveValue(TRANSCRIPT);
  });
});

test.describe('Assistant: links to what an action changed', () => {
  const approve = async (page: Page, message: string) => {
    await openAssistant(page);
    await say(page, message);
    await proposal(page).getByRole('button', { name: 'Approve' }).click();
    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');
  };

  test('a new event opens from its card, also after a reload', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await approve(page, 'Please create an event "Retreat"');
    await page.reload();
    await proposal(page).getByRole('link', { name: 'Open it' }).click();
    const id = sqlValue(`select id from containers where workspace_id = :'w' and name = 'Retreat';`, { w: ws.id });
    await expect(page).toHaveURL(new RegExp(`/app/containers/${id}$`));
    await expect(page.getByRole('heading', { name: 'Retreat' }).first()).toBeVisible();
  });

  test('a new milestone opens on the timeline', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await approve(page, 'Please add a milestone "Golden jubilee"');
    await proposal(page).getByRole('link', { name: 'View timeline' }).click();
    await expect(page).toHaveURL(/\/app\/timeline$/);
    await expect(page.getByText('Golden jubilee').first()).toBeVisible();
  });

  test('a member who raises a dispute is linked to a page they can open', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    const entry = await recordContribution(ws, event.id, member, 640);
    const confirmed = await call('POST', `/v1/workspaces/${ws.id}/containers/${event.id}/ledger/${entry.id}/confirm`,
      { token: ws.admin.token, body: {} });
    expect(confirmed.status).toBeLessThan(300);

    const page = await signIn(member);
    await openAssistant(page);
    await say(page, 'Please dispute my contribution of 640');
    await page.getByTestId('assistant-selection').getByRole('radio').click();
    await proposal(page).getByRole('button', { name: 'Approve, then confirm' }).click();
    await proposal(page).getByRole('textbox').fill('confirm');
    await proposal(page).getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');

    await proposal(page).getByRole('link', { name: 'View payments' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/containers/${event.id}/ledger$`));
  });
});
