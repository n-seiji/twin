import type { Tracker } from './tracker';
import type { Escalation } from './prompts';
import type { Gits } from './workspace';

/**
 * 作業用のコピーが、レビューとマージの前提を満たしているかの確認。
 * エージェントは作業用のコピーの git を書き換えられるので、判断の材料は GitHub から読み、
 * ローカルは「GitHub と同じか」を突き合わせるだけにする。
 */

/** コミットしていない変更（無視する設定のファイルは出ない。出たものを除外はしない） */
export async function uncommittedPaths(git: Gits): Promise<string[]> {
  // サブモジュールの中は見ない（その git ディレクトリの設定は、エージェントが書き換えられる）
  const out = await git.ticket([
    'status',
    '--porcelain',
    '--untracked-files=all',
    '--ignore-submodules=all',
  ]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3));
}

export type ReviewBaseCheck =
  | { kind: 'ok' }
  | { kind: 'dirty'; paths: string[] }
  | { kind: 'unpushed'; local: string; remote: string; escalation: Escalation }
  | { kind: 'consult'; escalation: Escalation };

const short = (sha: string) => sha.slice(0, 7);

/** 2 回続けてコミットしていない変更が残ったときに、本人に聞く（実装に戻して片付けさせるのは 1 回だけ） */
export function dirtyEscalation(paths: string[]): Escalation {
  return {
    headline: 'コミットしていない変更が片付かない',
    background: `作業用のコピーに、コミットしていない変更が残っています（${paths.slice(0, 10).join('、')}${paths.length > 10 ? ' など' : ''}）。実装に戻して片付けさせましたが、まだ残っています。レビューはコミットしたものだけを見るので、このままでは進めません。テストの生成物などかもしれません。`,
    question: 'どうしますか？',
    options: [
      {
        label: '分身に片付けさせる（もう一度）',
        consequence: '実装に戻して、もう一度片付けさせます。',
      },
      {
        label: '自分で片付けてから続ける',
        consequence:
          '作業用のコピーを自分で片付けたあと、続きからレビューに進みます。',
      },
      {
        label: '方針を書く',
        consequence: '書いた方針を持って、実装に戻します。',
        needs_input: true,
        input_hint: '残すもの、消すもの、.gitignore に足すものなど',
      },
    ],
    recommended_reason:
      '残っているものによって対応が変わるので、勧める案はありません。',
    look_at: [],
  };
}

export function mismatchEscalation(
  headline: string,
  background: string,
): Escalation {
  return {
    headline,
    background,
    question: 'どうしますか？',
    options: [
      {
        label: '確かめたので、もう一度実行する',
        consequence: '同じ段階から、レビューをやり直します。',
      },
      {
        label: '直してほしい点を書く',
        consequence: '書いた内容を持って、同じ段階をやり直します。',
        needs_input: true,
        input_hint: '直してほしい点',
      },
    ],
    recommended_reason:
      '原因によって対応が変わるので、勧める案はありません。作業用のコピーを確かめてください。',
    look_at: [],
  };
}

function mismatch(headline: string, background: string): ReviewBaseCheck {
  return {
    kind: 'consult',
    escalation: mismatchEscalation(headline, background),
  };
}

/**
 * レビュアーを動かす前の確認。レビュアーは `origin/<base>...HEAD` の差分を見るので、
 * (1) 未コミットの変更が無い、(2) HEAD が PR の先頭と同じ、(3) origin/<base> が GitHub のベースと同じ、を確かめる。
 * (3) が違えば 1 回だけ fetch して確かめ直し、まだ違えば、偽の差分をレビューしないよう本人に聞く
 */
export async function checkReviewBase(c: {
  tracker: Tracker;
  git: Gits;
  /** 共有クローンへの fetch を、同じ repo の別の実行の git 操作と重ねないための鍵 */
  gitLock: <T>(fn: () => Promise<T>) => Promise<T>;
  repo: string;
  branch: string;
  baseBranch: string;
  localHead: string;
  log: (kind: 'info' | 'error', text: string) => void;
}): Promise<ReviewBaseCheck> {
  const dirty = await uncommittedPaths(c.git);
  if (dirty.length) return { kind: 'dirty', paths: dirty };

  const { pullRequests, errors } = await c.tracker.listPullRequests(
    [c.repo],
    c.branch,
  );
  if (errors.length)
    throw new Error(`PR を読めませんでした: ${errors.join(' / ')}`);
  const open = pullRequests.find(
    (p) => p.state === 'open' || p.state === 'draft',
  );
  if (open) {
    const { head } = await c.tracker.getPull(c.repo, open.number);
    if (head !== c.localHead) {
      const asked = mismatch(
        '作業用のコピーが PR と違う',
        `作業用のコピーのコミット（${short(c.localHead)}）が PR #${open.number} の先頭（${short(head)}）と違います。レビューする内容と PR が食い違うので、レビューを止めました。push していない、または PR の先頭が別のコミットに進んでいる可能性があります。`,
      );
      // push し忘れがいちばん多い原因。まず実装に戻して push させ、続けて起きたら本人に聞く
      if (asked.kind !== 'consult') return asked;
      return {
        kind: 'unpushed',
        local: c.localHead,
        remote: head,
        escalation: asked.escalation,
      };
    }
  }

  const remote = await c.tracker.getBranchSha(c.repo, c.baseBranch);
  const local = async () =>
    (await c.git.root(['rev-parse', `origin/${c.baseBranch}`])).trim();
  let have = await local();
  if (have !== remote) {
    c.log(
      'info',
      `origin/${c.baseBranch}（${short(have)}）が GitHub（${short(remote)}）と違うので、fetch して確かめ直します`,
    );
    await c
      .gitLock(() => c.git.root(['fetch', 'origin', c.baseBranch]))
      .catch((error: unknown) =>
        c.log('error', `fetch できませんでした: ${String(error)}`),
      );
    have = await local();
  }
  if (have !== remote)
    return mismatch(
      'レビューの基準が GitHub と違う',
      `作業用のコピーの origin/${c.baseBranch}（${short(have)}）が、GitHub の ${c.baseBranch}（${short(remote)}）と違います。fetch しても揃わないので、違う差分をレビューしないよう止めました。`,
    );
  return { kind: 'ok' };
}
