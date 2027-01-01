import type { CheckResult } from '../../shared/types';
import { errorMessage } from './agent';

const TITLE = '画面内のブラウザを Playwright で操作できるか';

/**
 * 確かめること 2: アプリの画面内（WebContentsView）に表示したページに、
 * Playwright が CDP で接続して操作できるか。
 * 分身が「触ってみる」ときに、本人もプレビュー欄で同じ画面を見られるかの確認。
 */
export async function checkBrowser(
  cdpEndpoint: string | undefined,
  previewTitle: string,
): Promise<CheckResult> {
  if (!cdpEndpoint) {
    return {
      id: 'browser',
      title: TITLE,
      status: 'skipped',
      summary:
        'TWIN_CDP_PORT を付けて起動したときだけ確かめられます（画面内のブラウザを外から操作する入口を、普段は開けません）',
    };
  }
  let browser;
  try {
    // 読み込みに 0.1 秒かかり、確かめるときしか使わない。起動を待たせないよう、ここで読む
    const { chromium } = await import('playwright-core');
    browser = await chromium.connectOverCDP(cdpEndpoint, { timeout: 15_000 });
    const pages = browser.contexts().flatMap((context) => context.pages());
    const titles = await Promise.all(
      pages.map((p) => p.title().catch(() => '')),
    );
    const page = pages[titles.indexOf(previewTitle)];
    if (!page) {
      return {
        id: 'browser',
        title: TITLE,
        status: 'fail',
        summary: 'プレビュー欄のページが見つかりません',
        details: { titles },
      };
    }
    const before = Number(await page.locator('#count').textContent());
    await page.locator('#inc').click();
    await page.locator('#inc').click();
    await page.locator('#note').fill('分身が入力しました');
    const after = Number(await page.locator('#count').textContent());
    const ok = after === before + 2;
    return {
      id: 'browser',
      title: TITLE,
      status: ok ? 'ok' : 'fail',
      summary: ok
        ? `ボタンを 2 回押して ${before} → ${after}。プレビュー欄に反映されているはずです`
        : `カウンターが期待どおりに変わりません（${before} → ${after}）`,
      details: { pagesSeen: titles.length, before, after },
    };
  } catch (error) {
    return {
      id: 'browser',
      title: TITLE,
      status: 'fail',
      summary: `接続または操作に失敗: ${errorMessage(error)}`,
    };
  } finally {
    // connectOverCDP の close は接続を切るだけで、アプリのウィンドウは閉じない
    await browser?.close().catch(() => undefined);
  }
}
