import { PREVIEW_TITLE } from '../shared/types';

/**
 * 試作用のプレビューページ。本番ではチケットごとの開発サーバーを表示する。
 * 分身（Playwright）がボタンを押すと、プレビュー欄の表示がその場で変わる。
 */
const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>${PREVIEW_TITLE}</title>
<style>
  body { font-family: -apple-system, system-ui, sans-serif; margin: 0; padding: 32px; background: #fafaf7; color: #222; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  p { color: #666; margin: 0 0 24px; font-size: 13px; }
  .count { font-size: 64px; font-variant-numeric: tabular-nums; margin: 8px 0 16px; }
  button { font-size: 15px; padding: 8px 20px; border-radius: 8px; border: 1px solid #bbb; background: #fff; cursor: pointer; }
  input { margin-top: 20px; font-size: 14px; padding: 6px 10px; width: 260px; border: 1px solid #bbb; border-radius: 6px; }
</style>
</head>
<body>
  <h1>プレビュー（試作）</h1>
  <p>ここに、チケットごとの開発サーバーの画面が入ります。</p>
  <div class="count" id="count">0</div>
  <button id="inc" type="button">+1</button>
  <div><input id="note" placeholder="分身が入力するとここに文字が入ります"></div>
  <script>
    const count = document.getElementById('count');
    document.getElementById('inc').addEventListener('click', () => {
      count.textContent = String(Number(count.textContent) + 1);
    });
  </script>
</body>
</html>`;

export const PREVIEW_FIXTURE_URL = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
