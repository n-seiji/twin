import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';

// verify-twin で起動した開発版のポートを TWIN_PANE_TEST_PORT で指定する。
const port = process.env.TWIN_PANE_TEST_PORT;
it.skipIf(!port)(
  '課題から別の課題、ホーム、面を閉じる操作で購読が増えない',
  async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
    const page = browser.contexts()[0]!.pages()[0]!;
    const url = /\/conversation-log\.ts(\?|$)/;
    try {
      await page.route(url, async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
          'listeners.add(listener);',
          'listeners.add(listener); window.paneListeners = listeners;',
        );
        await route.fulfill({ response, body });
      });
      await page.reload();
      await page.locator('#homeButton').click();
      await page.locator('.cv-option').first().waitFor();
      const count = () =>
        page.evaluate(
          () =>
            (window as Window & { paneListeners?: Set<unknown> }).paneListeners
              ?.size,
        );
      const base = await count();
      expect(base).toBeGreaterThan(0);
      const select = async (n: number) => {
        await page.locator('[data-focus="row:demo/app#' + n + '"]').click();
        await page.locator('.pane-consult').waitFor();
        await page
          .locator('.pane-id')
          .filter({ hasText: '#' + n })
          .waitFor();
      };
      for (let i = 0; i < 3; i++) {
        await page.locator('#ticketsButton').click();
        await select(3);
        const active = await count();
        expect(active).toBeGreaterThan(base!);
        await select(1);
        expect(await count()).toBe(active);
        await page.locator('#homeButton').click();
        expect(await count()).toBe(base);
        await page.locator('#ticketsButton').click();
        await page.locator('.pane-close').click();
        expect(await count()).toBe(base);
      }
    } finally {
      await page.unroute(url);
      await page.reload();
      await browser.close();
    }
  },
  30000,
);
