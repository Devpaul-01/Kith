import { test, expect } from '@playwright/test';
import { writeFileSync } from 'fs';
import { seed, signInAs, shot, call } from './support';

const AXE = '/home/claude/infra/axe/node_modules/axe-core/axe.min.js';

async function standardData(tag: string) {
  const s = await seed(tag, { members: 2, target: 50000 });
  for (const [u, amt] of [[s.members[0], 50000], [s.members[1], 20000]] as const) {
    await call('POST', `${s.base}/ledger`, { token: u.token, body: { entry_type: 'contribution', original_amount: amt, original_currency: 'NGN', base_amount: amt, note: 'June contribution' } });
  }
  const pending = await call('GET', `${s.base}/ledger`, { token: s.admin.token });
  const rows = pending.data?.entries || pending.data || [];
  const first = rows.find((e: any) => Number(e.original_amount) === 50000);
  if (first) await call('POST', `${s.base}/ledger/${first.id}/confirm`, { token: s.admin.token, body: {} });
  return s;
}

const VIEWPORTS = [
  { name: 'phone-390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  { name: 'tablet-768', viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true },
  { name: 'desktop-1366', viewport: { width: 1366, height: 860 }, isMobile: false, hasTouch: false },
];

test.describe('Responsive layout', () => {
  for (const vp of VIEWPORTS) {
    test(`core screens at ${vp.name}`, async ({ browser }) => {
      const s = await standardData(`rsp${vp.viewport.width}`);
      const ctx = await browser.newContext({ viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: vp.hasTouch });
      await signInAs(ctx, s.admin, s.workspaceId);
      const page = await ctx.newPage();
      const report: Record<string, { overflowPx: number; clipped: string[] }> = {};
      for (const [n, p] of [['dashboard', '/app/dashboard'], ['container', `/app/containers/${s.containerId}`], ['ledger', `/app/containers/${s.containerId}/ledger`], ['summary', `/app/containers/${s.containerId}/summary`], ['members', '/app/members']] as const) {
        await page.goto(p);
        await page.waitForTimeout(1500);
        report[n] = await page.evaluate(() => {
          const clipped: string[] = [];
          document.querySelectorAll('main *').forEach((el) => {
            const e = el as HTMLElement;
            if (e.children.length === 0 && e.innerText && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis') clipped.push(e.innerText.slice(0, 40));
          });
          const vw = window.innerWidth;
          document.querySelectorAll('header button').forEach((b) => { const r = (b as HTMLElement).getBoundingClientRect(); if (r.right > vw + 1) clipped.push(`header button off-screen (${b.getAttribute('title') || 'untitled'})`); });
          return { overflowPx: document.documentElement.scrollWidth - vw, clipped: clipped.slice(0, 10) };
        });
        await shot(page, `UX-06${VIEWPORTS.indexOf(vp)}-${vp.name}-${n}`, { fullPage: true });
      }
      test.info().annotations.push({ type: `layout-${vp.name}`, description: JSON.stringify(report) });
      for (const [k, v] of Object.entries(report)) expect.soft(v.clipped, `${vp.name} ${k}: clipped/off-screen content`).toEqual([]);
      await ctx.close();
    });
  }
});

test.describe('Accessibility', () => {
  test('axe-core scan (WCAG 2.1 A/AA) on core screens and the payment form', async ({ browser }) => {
    const s = await standardData('a11y');
    const ctx = await browser.newContext();
    await signInAs(ctx, s.members[1], s.workspaceId);
    const page = await ctx.newPage();
    const summary: Record<string, { id: string; impact: string; nodes: number; help: string }[]> = {};
    const scan = async (label: string) => {
      await page.addScriptTag({ path: AXE });
      const res: any = await page.evaluate(async () => (window as any).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } }));
      summary[label] = res.violations.map((v: any) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help }));
    };
    for (const [n, p] of [['dashboard', '/app/dashboard'], ['ledger', `/app/containers/${s.containerId}/ledger`], ['summary', `/app/containers/${s.containerId}/summary`]] as const) {
      await page.goto(p); await page.waitForTimeout(1500); await scan(n);
    }
    await page.goto(`/app/containers/${s.containerId}/ledger`);
    await page.getByRole('button', { name: /^Add$/ }).click();
    await page.waitForTimeout(500);
    await scan('payment-form-modal');
    // label association of the form controls a screen reader user depends on
    const controls = await page.getByRole('dialog').locator('input, select, textarea').evaluateAll((els) => els.map((e) => {
      const el = e as HTMLInputElement;
      const lab = (el.labels && el.labels[0]?.innerText) || el.getAttribute('aria-label') || '';
      return { tag: el.tagName.toLowerCase(), placeholder: el.getAttribute('placeholder'), accessibleLabel: lab };
    }));
    test.info().annotations.push({ type: 'payment-form-labels', description: JSON.stringify(controls) });
    // keyboard: can the modal be closed with Escape, and does focus start inside it?
    const focusInDialog = await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    const dialogClosed = (await page.getByRole('dialog').count()) === 0;
    test.info().annotations.push({ type: 'modal-keyboard', description: JSON.stringify({ focusInDialog, dialogClosedByEscape: dialogClosed }) });
    // icon-only buttons without an accessible name
    await page.goto('/app/dashboard'); await page.waitForTimeout(1000);
    const unnamed = await page.locator('button').evaluateAll((bs) => bs.filter((b) => !(b.textContent || '').trim() && !b.getAttribute('aria-label') && !b.getAttribute('title')).length);
    test.info().annotations.push({ type: 'unnamed-icon-buttons-dashboard', description: String(unnamed) });
    // keyboard-only: tab through the shell and record what receives focus
    const order: string[] = [];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      order.push(await page.evaluate(() => { const a = document.activeElement as HTMLElement; return `${a.tagName.toLowerCase()}:${(a.innerText || a.getAttribute('title') || a.getAttribute('aria-label') || '').trim().slice(0, 25)}`; }));
    }
    test.info().annotations.push({ type: 'tab-order', description: order.join(' → ') });
    await shot(page, 'UX-070-keyboard-focus-visible');
    test.info().annotations.push({ type: 'axe-violations', description: JSON.stringify(summary) });
    writeFileSync('../audit-evidence/api/05-axe-violations.json', JSON.stringify({ summary, controls, focusInDialog, dialogClosed, unnamed, order }, null, 2));
    const serious = Object.values(summary).flat().filter((v) => v.impact === 'critical' || v.impact === 'serious');
    expect.soft(serious, 'no serious/critical WCAG violations').toEqual([]);
    await ctx.close();
  });
});
