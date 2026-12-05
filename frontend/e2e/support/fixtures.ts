import { test as base, expect, type Browser, type Page, type BrowserContextOptions } from '@playwright/test';
import { logInViaUi } from '../helpers';
import { clearRateLimits, waitForRequestBudget } from './env';
import type { Account } from './api';

interface Fixtures {
  /** Uncaught errors from every page the test opened. Any of them fails it. */
  pageErrors: string[];
  /** A separate browser session, signed in through the real login form. */
  signIn: (account: Account, options?: BrowserContextOptions) => Promise<Page>;
}

export const test = base.extend<Fixtures>({
  pageErrors: [
    async ({ context }, use, testInfo) => {
      clearRateLimits();
      await waitForRequestBudget();
      const errors: string[] = [];
      context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)));
      await use(errors);
      if (testInfo.status === testInfo.expectedStatus) expect(errors, 'uncaught errors in the page').toEqual([]);
    },
    // Its own timeout, so waiting for the rate limit is not charged to the test.
    { auto: true, timeout: 90_000 },
  ],

  signIn: async ({ browser, contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL, pageErrors }, use, testInfo) => {
    const opened: { close: () => Promise<void>; page: Page }[] = [];
    await use(async (account, options = {}) => {
      const context = await (browser as Browser).newContext({
        ...contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL, ...options,
      });
      const page = await context.newPage();
      page.on('pageerror', (error) => pageErrors.push(error.message));
      opened.push({ close: () => context.close(), page });
      clearRateLimits();
      await logInViaUi(page, account);
      await expect(page).toHaveURL(/\/app\/dashboard/);
      return page;
    });
    for (const [index, session] of opened.entries()) {
      if (testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach(`session-${index + 1}.png`, { body: await session.page.screenshot({ fullPage: true }), contentType: 'image/png' });
      }
      await session.close();
    }
  },
});

export { expect };
