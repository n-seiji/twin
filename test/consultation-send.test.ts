import { describe, expect, it } from 'vitest';
import {
  checkSend,
  lineFacts,
  lineNotes,
  planSend,
  type ConsultDetail,
  type ShownOption,
} from '../src/renderer/consultation-send';
import { CLOSED_PR_LINE } from '../src/renderer/reply-flow';
import { parseEscalation } from '../src/renderer/escalation-view';
import type { PullRequest, TicketComment } from '../src/shared/types';

const body = (consequence1: string, label1 = 'マージする') =>
  [
    '**マージしてよいか**',
    '#### 背景',
    '背景の文',
    '#### 質問',
    'この PR をマージしますか？',
    '#### 選択肢',
    `1. ${label1}（推奨）`,
    `   - 選ぶと: ${consequence1}`,
    '2. マージしない',
    '   - 選ぶと: 何もしません。',
  ].join('\n');

const comment = (
  id: number,
  text: string,
  reason = 'merge',
): TicketComment => ({
  id,
  author: 'twin',
  body: text,
  url: '',
  createdAt: '2026-12-01T00:00:00Z',
  byTwin: true,
  marker: { kind: 'escalation', attrs: { reason } },
  thumbsUp: 0,
  thumbsDown: 0,
});

const SHOWN: ShownOption = {
  number: 1,
  text: 'マージする',
  consequence: 'PR をマージする。',
  needsInput: false,
};

const fresh = (
  comments: TicketComment[],
  needsHuman = true,
  answeredConsultation?: number,
) => ({
  ticket: { needsHuman, answeredConsultation },
  comments,
  pullRequests: [] as PullRequest[],
});

describe('checkSend（送る直前の確かめ）', () => {
  it('本人の返答待ちで、確認も選択肢も見せたとおりなら、そのチケット自身の確認と選択肢で答える', () => {
    const c = comment(10, body('PR をマージする。'));
    const r = checkSend(10, SHOWN, fresh([c]));
    expect(r).toMatchObject({ ok: true, escalation: { id: 10 } });
    if (r.ok) expect(r.option.number).toBe(1);
  });

  it.each(['closed', 'merged'] as const)(
    'merge_head の確認で対象の PR が %s なら閉じた場合だけ止める',
    (state) => {
      const text =
        body(SHOWN.consequence) +
        '\n#### 見てほしいもの\n- [PR](https://github.com/me/app/pull/14/files)';
      const now = fresh([comment(10, text, 'merge_head')]);
      now.pullRequests = [pr(14, { state })];
      expect(checkSend(10, SHOWN, now)).toMatchObject(
        state === 'merged'
          ? { ok: true }
          : {
              ok: false,
              reason: CLOSED_PR_LINE,
            },
      );
    },
  );

  it('もう本人の返答待ちでなければ送らない', () => {
    const c = comment(10, body('PR をマージする。'));
    expect(checkSend(10, SHOWN, fresh([c], false))).toMatchObject({
      ok: false,
    });
  });

  it('答えを投稿済みの相談（アプリを開き直したあと）には、二度目を送らない', () => {
    const c = comment(10, body('PR をマージする。'));
    const r = checkSend(10, SHOWN, fresh([c], true, 10));
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toContain('もう答えています');
  });

  it('答えたのは別の相談（別の Mac や、手で付けた返答待ちで出た相談とは別）なら、いまの相談には送れる', () => {
    const c = comment(10, body('PR をマージする。'));
    expect(checkSend(10, SHOWN, fresh([c], true, 7))).toMatchObject({
      ok: true,
    });
  });

  it('確認が新しくなっていれば（コメント id が違う）送らない', () => {
    const old = comment(10, body('PR をマージする。'));
    const next = comment(11, body('PR をマージする。'));
    const r = checkSend(10, SHOWN, fresh([old, next]));
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toContain('新しく');
  });

  it('確認のコメントが無くなっていれば送らない', () => {
    expect(checkSend(10, SHOWN, fresh([]))).toMatchObject({ ok: false });
  });

  it('同じ番号の選択肢の「選ぶと」が見せたものと違えば送らない', () => {
    const c = comment(10, body('リポジトリを削除する。'));
    const r = checkSend(10, SHOWN, fresh([c]));
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toContain('選ぶと');
  });

  it('同じ番号の選択肢の文が見せたものと違えば送らない', () => {
    const c = comment(10, body('PR をマージする。', 'マージせず閉じる'));
    const r = checkSend(10, SHOWN, fresh([c]));
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toContain('文');
  });

  it('その番号の選択肢が無ければ送らない', () => {
    const c = comment(10, body('PR をマージする。'));
    expect(checkSend(10, { ...SHOWN, number: 5 }, fresh([c]))).toMatchObject({
      ok: false,
    });
  });

  it('入力が要るかどうかが違えば送らない', () => {
    const c = comment(10, body('PR をマージする。'));
    expect(
      checkSend(10, { ...SHOWN, needsInput: true }, fresh([c])),
    ).toMatchObject({ ok: false });
  });
});

const pr = (n: number, over: Partial<PullRequest> = {}): PullRequest => ({
  repo: 'me/app',
  number: n,
  title: `pr${n}`,
  url: `https://github.com/me/app/pull/${n}`,
  state: 'open',
  body: '',
  additions: 34,
  deletions: 5,
  changedFiles: 2,
  checks: 'passing',
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});

const detail = (
  text: string,
  prs: PullRequest[] = [],
  reason = 'merge',
): ConsultDetail => ({
  escalation: comment(1, text, reason),
  parsed: parseEscalation(text),
  pullRequests: prs,
});

describe('lineFacts（何に答えるのかを、チケットごとに見せる）', () => {
  it('マージの確認は、PR の番号と変更の大きさ', () => {
    const f = lineFacts('merge', [detail(body('x'), [pr(12)])]);
    expect(f[0]!.agree).toBe('PR #12（+34 / −5）');
  });

  it('見てほしいものの URL に合う PR を選ぶ', () => {
    const text = `${body('x')}\n#### 見てほしいもの\n- [PR](https://github.com/me/app/pull/13)`;
    const f = lineFacts('merge', [
      detail(text, [pr(12), pr(13, { additions: 1, deletions: 2 })]),
    ]);
    expect(f[0]!.agree).toBe('PR #13（+1 / −2）');
  });

  it('PR を読めていなければ、出さない', () => {
    expect(lineFacts('merge', [detail(body('x'))])[0]!.agree).toBeUndefined();
  });

  it('許可の確認は、止めた操作の 1 文', () => {
    const text = `${body('x')}\n<details><summary>デプロイを実行しようとしました</summary>\n~~~~\nvercel deploy --prod\n~~~~\n</details>`;
    const f = lineFacts('permission', [detail(text, [], 'deploy')]);
    expect(f[0]!.agree).toBe('デプロイを実行しようとしました');
  });

  it('許可の確認に分身の説明があれば、したかったことと代わりにしたことを添える。無ければ添えない', () => {
    const text = `${body('x')}\n#### 分身の説明\n- 操作\n  - したかったこと: 見出しの確認\n  - 代わりにしたこと: API で確かめた\n`;
    const f = lineFacts('permission', [detail(text), detail(body('x'))]);
    expect(f[0]!.explained).toBe(
      'したかったこと: 見出しの確認 / 代わりにしたこと: API で確かめた',
    );
    expect(f[1]!.explained).toBeUndefined();
  });

  it('背景は、チケットごとに違うときだけ出す', () => {
    const same = lineFacts('merge', [detail(body('x')), detail(body('x'))]);
    expect(same.map((x) => x.background)).toEqual([undefined, undefined]);
    const other = body('x').replace('背景の文', '別の背景');
    const differ = lineFacts('merge', [detail(body('x')), detail(other)]);
    expect(differ.map((x) => x.background)).toEqual(['背景の文', '別の背景']);
  });
});

describe('lineNotes（まとめた相談の、チケットごとの行に出す文）', () => {
  const text = `${body('x')}\n#### 分身の説明\n- 操作\n  - したかったこと: 見出しの確認\n  - 代わりにしたこと: API で確かめた\n<details><summary>デプロイを実行しようとしました</summary>\n~~~~\nvercel deploy --prod\n~~~~\n</details>`;
  const facts = lineFacts('permission', [detail(text, [], 'deploy')])[0];

  it('まとめた許可の確認では、操作の 1 文のあとに、したかったこと・代わりにしたことが付く', () => {
    const n = lineNotes(facts, { bundle: true, group: 'permission' });
    expect(n.filter(Boolean)).toEqual([
      'デプロイを実行しようとしました',
      'したかったこと: 見出しの確認 / 代わりにしたこと: API で確かめた',
    ]);
  });

  it('1 件だけの相談では、説明は別の欄に出るので、行には付けない', () => {
    const n = lineNotes(facts, { bundle: false, group: 'permission' });
    expect(n.some((x) => x?.includes('したかったこと'))).toBe(false);
  });
});

describe('planSend: ボタンで 1 件に答える直前の確かめと、送る返答', () => {
  const read: ConsultDetail = {
    escalation: comment(10, body('PR をマージする。')),
    parsed: parseEscalation(body('PR をマージする。')),
    pullRequests: [],
  };
  const pick = read.parsed.options[0]!;
  const now = (comments: TicketComment[]) => fresh(comments);

  it('読み直しても同じ確認なら、選択肢の行だけを返答にする', () => {
    expect(planSend(pick, undefined, read, now([read.escalation]))).toEqual({
      ok: true,
      text: '1. マージする',
      escalationId: 10,
      permitOption: undefined,
    });
  });

  it('作り直された PR が初めて見えたら止め、すでにその PR を見ていれば答える', () => {
    const text =
      body(SHOWN.consequence) +
      '\n#### 見てほしいもの\n- [PR](https://github.com/me/app/pull/14/files)';
    const old = detail(text, [pr(14)]);
    const next = detail(text, [pr(14, { state: 'closed' }), pr(15)]);
    const latest = {
      ...fresh([old.escalation]),
      pullRequests: next.pullRequests,
    };
    expect(planSend(pick, undefined, old, latest).ok).toBe(false);
    expect(planSend(pick, undefined, next, latest).ok).toBe(true);
  });

  it('確認が新しくなっていたら送らない', () => {
    const plan = planSend(
      pick,
      undefined,
      read,
      now([comment(11, body('PR をマージする。'))]),
    );
    expect(plan).toMatchObject({ ok: false });
  });

  it('選択肢の文が書き換わっていたら送らない', () => {
    const plan = planSend(
      pick,
      undefined,
      read,
      now([comment(10, body('PR をマージする。', 'マージしない'))]),
    );
    expect(plan).toMatchObject({ ok: false });
  });

  it('許可は、見せた操作の印が無ければ送らない', () => {
    const permit = { ...pick, text: '許可する（分身が実行して続ける）' };
    const plan = planSend(permit, 'seen', read, now([read.escalation]));
    expect(plan).toMatchObject({ ok: false });
  });
});
