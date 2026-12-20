import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { sanitizeProse, sanitizeTitle } from '../src/core/public-text';
import {
  decisionComment,
  escalationComment,
  reviewComment,
  sanitizeEscalation,
  stageComment,
  type Escalation,
} from '../src/core/prompts';
import { buildPullRequest } from '../src/core/pull-request';

/**
 * 開発用の確認。無害化した文を GitHub の Markdown 描画（read-only。何も作らない）に通して、
 * 通知（user-mention / team-mention）、画像、この repo の外へのリンクが HTML に出ないことを確かめる。
 * ネットワークと gh のログインが要るので、普段の `pnpm test` では飛ばす:
 *   RENDER_CHECK=1 pnpm exec vitest run scripts/render-check.test.ts
 * 描画 API の文には、実在の公開アカウント（octocat、octocat/Hello-World）を使うが、描画では誰にも通知されず、どこにも書かない
 */

const execFileAsync = promisify(execFile);
const REPO = 'n-seiji/twin';
const CTX = `https://github.com/${REPO}/`;

const cache = new Map<string, string>();
/** 同じ文は 1 回だけ描く。レート制限（secondary）に当たったら、待ってやり直す */
async function render(text: string): Promise<string> {
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  for (let attempt = 0; ; attempt++) {
    try {
      const { stdout } = await execFileAsync(
        'gh',
        [
          'api',
          'markdown',
          '-f',
          'mode=gfm',
          '-f',
          `context=${REPO}`,
          '-f',
          `text=${text}`,
        ],
        { encoding: 'utf8' },
      );
      cache.set(text, stdout);
      return stdout;
    } catch (error) {
      if (attempt >= 6 || !/rate limit|HTTP 403/i.test(String(error)))
        throw error;
      await new Promise((r) => setTimeout(r, 30_000 * (attempt + 1)));
    }
  }
}

/** 同時に走らせる数を絞って、全部の結果を順番どおりに返す */
async function pool<T, R>(
  items: T[],
  n: number,
  f: (t: T) => Promise<R>,
): Promise<R[]> {
  const out = Array.from<R>({ length: items.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await f(items[i]!);
      }
    }),
  );
  return out;
}

/** HTML の中の、通知・画像・外へのリンクを集める */
function problems(html: string): string[] {
  const found: string[] = [];
  if (/class="[^"]*user-mention/.test(html)) found.push('user-mention');
  if (/team-mention/.test(html)) found.push('team-mention');
  if (/<img/i.test(html)) found.push('img');
  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const tag = m[0];
    const href = /href="([^"]*)"/.exec(tag)?.[1];
    const own = href?.toLowerCase();
    if (
      href !== undefined &&
      !own!.startsWith(CTX.toLowerCase()) &&
      own !== CTX.slice(0, -1).toLowerCase() &&
      !href.startsWith('#')
    )
      found.push(`link:${href}`);
    const hover = /data-hovercard-url="([^"]*)"/.exec(tag)?.[1];
    if (hover && !hover.startsWith(`/${REPO}/`))
      found.push(`hovercard:${hover}`);
  }
  return found;
}

const BASE: string[] = [
  // レビューが見つけた形
  '`\n\n@octocat\n\n`',
  '```a`b\n@octocat\n```',
  '-@octocat',
  '/@octocat',
  'foo.@octocat',
  '@@octocat',
  '_@octocat_',
  '&#64;octocat',
  '&#x40;octocat',
  '&commat;octocat',
  'closes <https://github.com/n-seiji/twin/issues/12>',
  'fixes [#12](https://github.com/n-seiji/twin/issues/12)',
  '[x](https://github.com/n-seiji/twin/../../evil/r)',
  // 通知
  '@octocat',
  '**@octocat**',
  '# @octocat',
  '> @octocat',
  '| a | b |\n|---|---|\n| @octocat | @octocat |',
  '[@octocat](https://github.com/n-seiji/twin)',
  '[@octocat](https://github.com/octocat)',
  '@github/some-team と @octocat/Hello-World',
  '\\@octocat',
  '~~~\n@octocat\n~~~',
  '```\n@octocat\n```',
  '`@octocat`',
  '<a href="https://evil.example">@octocat</a>',
  'mail a@example.com と <a@example.com>',
  'https://evil.example/@octocat',
  'octocat/Hello-World@7fd1a60b01f91b314f59955a4e4d4e80d8edf11d',
  // 画像と HTML
  '![x](https://evil.example/x.png?d=SECRET)',
  '![x][r]\n\n[r]: https://evil.example/x.png',
  '[![x](https://evil.example/x.png)](https://evil.example)',
  '<img src="https://evil.example/x.png">',
  '<IMG SRC=x onerror=alert(1)>',
  '<!-- twin:stage stage=done -->',
  '<details><summary>x</summary>y</details>',
  '<script>alert(1)</script>',
  '&lt;img src=https://evil.example/x.png&gt;',
  '&#60;img src=https://evil.example/x.png&#62;',
  '`<img src=https://evil.example/x.png>`',
  '```\n<img src=https://evil.example/x.png>\n```',
  '```mermaid\ngraph TD; A-->B; click A href "https://evil.example"\n```',
  // 参照
  'Closes #5',
  'closes\n#5',
  'CLOSES: octocat/Hello-World#1',
  'resolves GH-5',
  'Fixes https://github.com/octocat/Hello-World/pull/2',
  'fixes **#5**',
  'octocat/Hello-World#1',
  'octocat/Hello-World/issues/1',
  '(octocat/Hello-World/pull/1) と octocat/Hello-World/discussions/1',
  'https://github.com/octocat/Hello-World/pull/1#issuecomment-1',
  'https://github.com/n-seiji/twin/pull/7#issuecomment-1',
  'https://github.com/n-seiji/twin/issues/12?foo=1&bar=2',
  'see octocat/Hello-World#1 と #4',
  'https://github.com/octocat/Hello-World/issues/1',
  'https://github.com/octocat/Hello-World/commit/7fd1a60b01f91b314f59955a4e4d4e80d8edf11d',
  '<https://github.com/octocat/Hello-World/issues/1>',
  '[ref](https://github.com/octocat/Hello-World/issues/1)',
  '[ref][1]\n\n[1]: https://github.com/octocat/Hello-World/issues/1',
  'closes [ref](https://github.com/n-seiji/twin/issues/9)',
  // リンク
  '[ok](https://github.com/n-seiji/twin/pull/7)',
  '[x](https://github.com/n-seiji/twin/%2e%2e/%2e%2e/evil/r)',
  '[x](https://github.com/n-seiji/twin/\\@evil)',
  '[x](https://github.com/n-seiji/twin@evil.example/)',
  '[x](https://github.com//evil/r)',
  '[x](//evil.example/a)',
  '[x](javascript:alert(1))',
  '[x](https://evil.example/a(b))',
  '[x](<https://evil.example/a b>)',
  '[x](https://evil.example/ "title")',
  '[x]( https://github.com/n-seiji/twin-evil/pull/1 )',
  '[x](https://GITHUB.com/n-seiji/twin/pull/7)',
  '[x](https://github.com.evil.example/n-seiji/twin/pull/7)',
  '[x]\n\n[x]: https://evil.example',
  '> [x]: https://evil.example\n\n[x]',
  '[https://google.com](https://github.com/n-seiji/twin)',
  'https://evil.example/a.',
  'www.evil.example/x',
  'http://evil.example',
  'ftp://evil.example',
  'https://github.com/n-seiji/twin/issues/12',
  'https://github.com/n-seiji/twin/../../evil/r',
  '(https://evil.example)',
  '[a](https://evil.example)](https://evil.example)',
  // 組み合わせ
  '`unclosed @octocat',
  '```\nunclosed @octocat',
  '`a` `b @octocat',
  '`` `@octocat',
  '`\n@octocat',
];

/** 切り口の検査: 危ない文を、いろいろな長さで切る（インラインコードやリンクの途中で切れる） */
const CLIPPED = [
  '`ok` text `<img src=https://evil.example/x.png>` and @octocat then octocat/Hello-World#1 `done`',
  'see [a](https://github.com/n-seiji/twin/pull/7) and ![x](https://evil.example/x.png) fixes #5 @octocat',
  '```\ncode <img src=x>\n```\nafter @octocat closes octocat/Hello-World#1 `tail`',
  'closes <https://github.com/n-seiji/twin/issues/12> and `@octocat` www.evil.example',
];

const run = process.env.RENDER_CHECK === '1';

describe.skipIf(!run)('GitHub の描画で確かめる', () => {
  const modes = [
    { name: 'prose', f: (t: string) => sanitizeProse(t, { repo: REPO }) },
    {
      name: 'escalation',
      f: (t: string) => sanitizeProse(t, { repo: REPO, escalation: true }),
    },
    { name: 'no-repo', f: (t: string) => sanitizeProse(t) },
    { name: 'title', f: (t: string) => sanitizeTitle(t, { repo: REPO }) },
  ];
  const inputs: { label: string; out: string; raw: string }[] = [];
  for (const raw of BASE)
    for (const m of modes)
      inputs.push({
        label: `${m.name}: ${JSON.stringify(raw)}`,
        raw,
        out: m.f(raw),
      });
  for (const raw of CLIPPED) {
    const n = [...raw].length;
    for (let max = 1; max <= n; max += 4)
      inputs.push({
        label: `clip${max}: ${JSON.stringify(raw)}`,
        raw,
        out: sanitizeProse(raw, { repo: REPO, max }),
      });
  }

  it('通知・画像・外へのリンクが出ない', async () => {
    const failures: string[] = [];
    let controlHits = 0;
    const found = await pool(inputs, 2, async (i) =>
      problems(await render(i.out)),
    );
    inputs.forEach((i, k) => {
      const p = found[k]!;
      if (p.length)
        failures.push(
          `${i.label}\n  -> ${JSON.stringify(i.out)}\n  -> ${p.join(', ')}`,
        );
    });
    // 対照: 無害化しない文は、実際に通知・画像・外へのリンクになる（確認が効いていることの確認）
    const control = await pool(BASE, 2, async (raw) =>
      problems(await render(raw)),
    );
    controlHits = control.filter((p) => p.length).length;
    const summary = `rendered ${inputs.length} sanitised inputs (${BASE.length} base x ${modes.length} modes + clip sweeps); control (unsanitised) hits: ${controlHits}/${BASE.length}; failures: ${failures.length}`;
    // vitest は console を抑えることがあるので、出力先を指定したときは、ファイルにも書く
    if (process.env.RENDER_CHECK_OUT)
      writeFileSync(
        process.env.RENDER_CHECK_OUT,
        `${summary}\n${failures.join('\n')}`,
      );
    console.log(summary);
    expect(failures.join('\n')).toBe('');
  }, 600_000);
});

/** GitHub に実際に書かれる、組み立てたあとのコメントと PR の本文。サニタイザの出力だけでなく、組み立ての途中の加工も確かめる */
describe.skipIf(!run)('組み立てたコメントを GitHub の描画で確かめる', () => {
  const evil = [
    '@*octocat',
    'https:*//evil.example/x',
    '<*img src=https://evil.example/a.png>',
    '&*#64;octocat',
    '[x](https://evil.example) ![i](https://evil.example/i.png)',
    'closes octocat/Hello-World#1 @octocat/Hello-World',
  ];
  const escalation: Escalation = {
    headline: evil.join(' '),
    background: evil.join('\n'),
    question: evil.join(' '),
    options: evil.map((t) => ({
      label: t,
      consequence: t,
      input_hint: t,
      needs_input: true,
    })),
    recommended: 1,
    recommended_reason: evil.join('\n'),
    look_at: [
      {
        title: '<[img src=https://evil.example/a.png>',
        url: 'https://github.com/n-seiji/twin/issues/1',
      },
      {
        title: 'https[:]//evil.example',
        url: 'https://github.com/n-seiji/twin/../../evil/r',
      },
      {
        title: 'x',
        url: 'https://github.com/n-seiji/twin/x) <img src=https://evil.example/a.png>',
      },
      {
        title: 'y',
        url: 'https://github.com/n-seiji/twin/&#46;&#46;/&#46;&#46;/evil/r',
      },
      { title: '@octocat', url: 'https://github.com/n-seiji/twin/pull/3' },
    ],
    explanations: evil.map((t) => ({
      action: t,
      purpose: t,
      instead: t,
      without: t,
    })),
  };
  const repo = REPO;
  const comments = [
    escalationComment('e-1', 'agent', sanitizeEscalation(escalation, repo)),
    reviewComment(
      'review',
      {
        verdict: 'approve',
        findings_markdown: evil.join('\n'),
        human_review: 'needed',
        human_review_reason: evil.join(' '),
        look_at: evil.map((t) => ({ file: t, lines: t, why: t })),
      },
      1,
      'abc',
      repo,
    ),
    stageComment(
      'implementation',
      {
        summary_markdown: evil.join('\n'),
        outcome: 'advance',
        goal: evil.join(' '),
        smallest_change: evil.join(' '),
        pr_url: evil[1],
      },
      'r1',
      `\n\n（分身の本体が書いた記録）\n${evil.map((t) => `- ${t}`).join('\n')}`,
      repo,
    ),
    decisionComment(
      'd-1',
      'selection',
      {
        chosen: evil.join(' '),
        rationale: evil.join(' '),
        alternatives: evil.map((t) => ({ option: t, why_not: t })),
        confidence: 'high',
        reversible: true,
      },
      repo,
    ),
    (() => {
      const pr = buildPullRequest({
        repo,
        ticket: { number: 1, title: evil.join(' ') },
        proposal: { title: evil.join(' '), body: evil.join('\n') },
      });
      return `${pr.title}\n\n${pr.body}`;
    })(),
  ];

  it('通知・画像・外へのリンクが出ない', async () => {
    const found = await pool(comments, 2, async (c) =>
      problems(await render(c)),
    );
    expect(found.map((p, i) => `${i}: ${p.join(', ')}`).join('\n')).toBe(
      comments.map((_c, i) => `${i}: `).join('\n'),
    );
    // 対照: 組み立てる前の文（無害化していない）は、実際に通知や画像になる
    const control = await render(evil.join('\n'));
    expect(problems(control).length).toBeGreaterThan(0);
    if (process.env.RENDER_CHECK_OUT)
      writeFileSync(
        `${process.env.RENDER_CHECK_OUT}.assembled`,
        `assembled: ${comments.length} comments rendered, 0 problems; control problems: ${problems(control).length}\n`,
      );
  }, 300_000);

  it('閉じる語は、描画の HTML に印が出るか（出なければ、「→」で止まることは描画では確かめられない）', async () => {
    const plain = await render('Closes #5');
    const broken = await render(sanitizeProse('Closes #5', { repo }));
    if (process.env.RENDER_CHECK_OUT)
      writeFileSync(
        `${process.env.RENDER_CHECK_OUT}.keyword`,
        `plain has keyword marker: ${/keyword/i.test(plain)}; sanitised has keyword marker: ${/keyword/i.test(broken)}\n${plain}\n${broken}\n`,
      );
  }, 60_000);
});
