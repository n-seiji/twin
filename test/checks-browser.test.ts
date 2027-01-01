import { describe, expect, it, vi } from 'vitest';
import { checkBrowser } from '../src/core/checks/browser';

const imports = vi.hoisted(() => ({ playwright: 0 }));
vi.mock('playwright-core', () => {
  imports.playwright++;
  return {
    chromium: {
      connectOverCDP: async () => {
        throw new Error('offline');
      },
    },
  };
});

describe('browser の確認', () => {
  it('デバッグポートを開けていない（接続先が無い）ときは、失敗でなく省略にして、理由を言う', async () => {
    const r = await checkBrowser(undefined, 'preview');
    expect(r.status).toBe('skipped');
    expect(r.summary).toBe(
      'TWIN_CDP_PORT を付けて起動したときだけ確かめられます（画面内のブラウザを外から操作する入口を、普段は開けません）',
    );
  });
  it('接続先があるときまで Playwright を読み込まない', async () => {
    expect(imports.playwright).toBe(0);
    await checkBrowser(undefined, 'preview');
    expect(imports.playwright).toBe(0);
    const result = await checkBrowser('http://127.0.0.1:0', 'preview');
    expect(imports.playwright).toBe(1);
    expect(result.status).toBe('fail');
    expect(result.summary).toContain('offline');
  });
});
