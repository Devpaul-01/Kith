/**
 * Layout and presentation checks for the assistant across phone, tablet and
 * desktop widths, against the real stack (see docs/e2e-local-setup.md).
 *
 * One conversation is built through the real page, then the same page is
 * resized through every width. At each width it checks that nothing spills
 * past the screen, that the approval card stays compact and its buttons
 * reachable, and that the composer never covers the newest message. Each
 * width is also saved as a screenshot under test-results/visual/ so a person
 * can look at it: the assertions catch overflow, not ugliness.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { call, createEvent, createTask, createWorkspace, recordContribution } from './support/api';
import { openAssistant, proposal, replies, say } from './support/assistant';
import { useLocalFonts } from './support/fonts';

const VIEWPORTS = [
  [320, 640], [360, 740], [375, 667], [390, 844], [430, 932],
  [768, 1024], [1024, 768], [1280, 800], [1440, 900],
] as const;

const SHOTS = path.resolve(process.env.VISUAL_DIR ?? 'test-results/visual');

async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  // Wait out finite transitions (a drawer sliding away after a resize); endless
  // ones, such as the streaming caret, are part of the picture.
  await page.waitForFunction(() => document.getAnimations().every((a) =>
    a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity), undefined, { timeout: 5_000 }).catch(() => {});
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/**
 * Elements in the assistant whose box reaches past the screen's right edge,
 * other than content inside a region that scrolls sideways on purpose (tables
 * and code blocks).
 */
function overflowing(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const scrollsSideways = (el: Element) => {
      for (let node = el.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && node.scrollWidth > node.clientWidth + 1) return true;
      }
      return false;
    };
    const root = document.querySelector('[data-testid="assistant-page"]');
    const offenders: string[] = [];
    root?.querySelectorAll('*').forEach((el) => {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return;
      if (box.right > width + 0.5 && !scrollsSideways(el)) {
        offenders.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 60)} → ${Math.round(box.right)}px`);
      }
    });
    return {
      page: document.documentElement.scrollWidth - width,
      offenders: offenders.slice(0, 8),
    };
  });
}

async function expectFits(page: Page, where: string) {
  const result = await overflowing(page);
  // Soft, so every width is still captured and reported when one fails.
  expect.soft(result.page, `${where}: page scrolls sideways`).toBeLessThanOrEqual(0);
  expect.soft(result.offenders, `${where}: elements past the right edge`).toEqual([]);
}

test.describe('Assistant: layout at every width', () => {
  test.setTimeout(600_000);

  test('replies, steps, choices, cards and problems fit from 320px to 1440px', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    await createTask(ws, event.id, 'Book the caterer for Saturday lunch', ws.admin);
    await createTask(ws, event.id, 'Order chairs', ws.admin);
    await createTask(ws, event.id, 'Paint chairs', ws.admin);
    const entry = await recordContribution(ws, event.id, ws.admin, 6400);
    await call('POST', `/v1/workspaces/${ws.id}/containers/${event.id}/ledger/${entry.id}/dispute`, {
      token: ws.admin.token, body: { reason: 'The amount does not match the transfer' },
    });
    const page = await signIn(ws.admin);
    await useLocalFonts(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAssistant(page);
    const metrics: Record<string, unknown> = {};

    for (const [width, height] of VIEWPORTS) {
      await page.setViewportSize({ width, height });
      await expect(page.getByTestId('assistant-empty')).toBeVisible();
      await expectFits(page, `empty ${width}`);
      await shot(page, `empty-${width}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // Steps, then a list.
    await say(page, 'Show my open tasks');
    await expect(replies(page).last()).toContainText('Book the caterer');

    // A long reply in token-sized pieces, captured while it streams.
    await say(page, 'Give me the long answer about contributions');
    await expect(page.getByTestId('assistant-live-turn')).toContainText('What has been received', { timeout: 20_000 });
    await shot(page, 'streaming-1280');
    await expectFits(page, 'streaming 1280');
    await expect(replies(page).last()).toContainText('remind the two households', { timeout: 30_000 });

    // A choice, then a card that is approved.
    await say(page, 'Please complete the task "chairs"');
    const choices = page.getByTestId('assistant-selection').getByRole('radio');
    await expect(choices).toHaveCount(2);
    await expect(page.getByTestId('assistant-live-turn')).toHaveCount(0);
    await shot(page, 'selection-1280');
    await choices.filter({ hasText: 'Paint chairs' }).click();
    await expect(proposal(page).last()).toHaveAttribute('data-status', 'pending');
    await proposal(page).last().getByRole('button', { name: 'Approve' }).click();
    await expect(proposal(page).last()).toHaveAttribute('data-status', 'executed');

    // A sensitive card waiting for the typed confirmation.
    await say(page, 'Please resolve the dispute "does not match"');
    await expect(page.getByTestId('assistant-live-turn')).toHaveCount(0);
    await page.getByTestId('assistant-selection').last().getByRole('radio').first().click();
    await proposal(page).last().getByRole('button', { name: 'Approve, then confirm' }).click();
    await expect(proposal(page).last()).toHaveAttribute('data-status', 'awaiting_confirmation');

    // A detailed card left pending, as the newest message.
    await say(page, 'Please plan a detailed event "Grandma Adunni\'s 80th birthday thanksgiving and family reunion lunch"');
    await expect(proposal(page).last()).toHaveAttribute('data-status', 'pending');

    for (const [width, height] of VIEWPORTS) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(150);
      const card = proposal(page).last();
      await card.scrollIntoViewIfNeeded();
      await expectFits(page, `conversation ${width}`);

      const box = (await card.boundingBox())!;
      const approve = card.getByRole('button', { name: 'Approve' });
      const reject = card.getByRole('button', { name: 'Reject' });
      await expect.soft(approve).toBeInViewport();
      await expect.soft(reject).toBeInViewport();
      const button = (await approve.boundingBox())!;
      expect.soft(box.x + box.width, `card ${width}`).toBeLessThanOrEqual(width);
      expect.soft(button.height, `approve button height ${width}`).toBeGreaterThanOrEqual(width < 1024 ? 44 : 36);
      metrics[`card-${width}`] = { width: Math.round(box.width), height: Math.round(box.height), viewportHeight: height };
      await shot(page, `card-${width}`);

      // The newest message is not hidden behind the composer.
      const messages = page.getByTestId('assistant-messages');
      await messages.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await page.waitForTimeout(100);
      const list = (await messages.boundingBox())!;
      const composer = (await page.getByTestId('assistant-input').boundingBox())!;
      expect.soft(list.y + list.height, `composer overlaps messages ${width}`).toBeLessThanOrEqual(composer.y + 1);
      await shot(page, `bottom-${width}`);

      // Earlier: the long reply with its table and code.
      await page.getByTestId('assistant-reply').nth(1).scrollIntoViewIfNeeded();
      await expectFits(page, `long reply ${width}`);
      await shot(page, `long-${width}`);
    }

    // A reply that breaks off part way.
    await page.setViewportSize({ width: 390, height: 844 });
    await say(page, 'Please fail midway through');
    await expect(page.getByTestId('assistant-turn-problem')).toBeVisible({ timeout: 20_000 });
    await expectFits(page, 'problem 390');
    await shot(page, 'problem-390');

    fs.writeFileSync(path.join(SHOTS, 'metrics.json'), JSON.stringify(metrics, null, 2));
  });
});
