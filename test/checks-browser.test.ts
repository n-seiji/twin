import { describe, expect, it } from 'vitest';
import { checkBrowser } from '../src/core/checks/browser';

describe('browser の確認', () => {
  it('デバッグポートを開けていない（接続先が無い）ときは、失敗でなく省略にして、理由を言う', async () => {
    const r = await checkBrowser(undefined, 'preview');
    expect(r.status).toBe('skipped');
    expect(r.summary).toBe(
      'TWIN_CDP_PORT を付けて起動したときだけ確かめられます（画面内のブラウザを外から操作する入口を、普段は開けません）',
    );
  });
});
