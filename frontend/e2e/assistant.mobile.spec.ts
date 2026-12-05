import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { createEvent, createTask, createWorkspace } from './support/api';
import { sqlValue } from './support/env';
import { conversations, openAssistant, proposal, replies, say } from './support/assistant';

async function expectOnScreen(page: Page, target: Locator, what: string) {
  const box = await target.boundingBox();
  const size = page.viewportSize()!;
  expect(box, what).not.toBeNull();
  expect(box!.x, `${what}: left`).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, `${what}: right`).toBeLessThanOrEqual(size.width);
  expect(box!.y + box!.height, `${what}: bottom`).toBeLessThanOrEqual(size.height);
}

test.describe('Assistant on a phone', () => {
  test('conversation history opens as a sheet, switches conversation and closes', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);
    await say(page, 'First question');
    await expect(replies(page)).toBeVisible();
    await page.getByRole('button', { name: 'New chat' }).tap();
    await expect(page.getByTestId('assistant-empty')).toBeVisible();

    const open = page.getByRole('button', { name: 'Conversation history' });
    await open.tap();
    const sheet = page.getByRole('dialog', { name: 'Conversation history' });
    await expect(sheet).toBeVisible();
    // Let the sheet settle before measuring colours.
    await page.waitForTimeout(400);
    const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
    await page.getByRole('button', { name: 'Close history' }).tap();
    await expect(sheet).toBeHidden();

    await open.tap();
    await sheet.getByRole('link', { name: 'First question' }).tap();
    await expect(sheet).toBeHidden();
    const [[id]] = conversations(ws.id);
    await expect(page).toHaveURL(new RegExp(`/app/assistant/${id}$`));
    await expect(page.getByTestId('assistant-user-message')).toContainText('First question');
  });

  test('the composer stays on screen when the keyboard takes half of it, and Enter makes a new line', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);
    const composer = page.getByRole('textbox', { name: 'Message the assistant' });

    await composer.tap();
    await page.setViewportSize({ width: 390, height: 420 });
    await composer.fill('Line one');
    await composer.press('Enter');
    await composer.pressSequentially('Line two');
    await expect(composer).toHaveValue('Line one\nLine two');
    expect(conversations(ws.id)).toEqual([]);
    await expectOnScreen(page, composer, 'composer');
    await expectOnScreen(page, page.getByRole('button', { name: 'Send message' }), 'send button');

    await page.getByRole('button', { name: 'Send message' }).tap();
    await expect(replies(page)).toBeVisible();
  });

  test('a choice and an approval card fit the screen and work by touch', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    await createTask(ws, event.id, 'Order chairs for the main hall and the garden', ws.admin);
    const paint = await createTask(ws, event.id, 'Paint chairs', ws.admin);
    const page = await signIn(ws.admin);
    await openAssistant(page);

    await say(page, 'Please complete the task "chairs"');
    const choices = page.getByTestId('assistant-selection').getByRole('radio');
    await expect(choices).toHaveCount(2);
    // The card is redrawn once as the streamed reply becomes the saved one.
    await expect(page.getByTestId('assistant-live-turn')).toHaveCount(0);
    await expect(choices.nth(1)).toBeVisible();
    const [first, second] = [await choices.nth(0).boundingBox(), await choices.nth(1).boundingBox()];
    expect(second!.y, 'choices stack').toBeGreaterThanOrEqual(first!.y + first!.height);
    await choices.filter({ hasText: 'Paint chairs' }).tap();

    const approve = proposal(page).getByRole('button', { name: 'Approve' });
    await expect(approve).toBeVisible();
    await approve.scrollIntoViewIfNeeded();
    await expectOnScreen(page, approve, 'approve button');
    expect((await approve.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const sideways = await page.getByTestId('assistant-messages').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(sideways).toBeLessThanOrEqual(0);
    await approve.tap();

    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');
    expect(sqlValue(`select status from container_tasks where id = :'t';`, { t: paint.id })).toBe('completed');
  });
});
