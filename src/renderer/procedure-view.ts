import { STAGE_LABEL, type Stage } from '../shared/types';
import { currentKinds, definitionsWarning, loadDefinitions } from './kinds';
import { NOT_ASKED_HERE, STOPPED_HEADING, STOPPED_NOTE } from './autonomy';
import { clear, el, errorText } from './dom';
import {
  buildProcedure,
  buildStopped,
  type Procedure,
  type ProcedureLine,
  type RepoProcedure,
  type RepoStopped,
} from './procedure';
import type { KindDef } from '../shared/definitions';
import type { RepoRoutes } from '../shared/repo-routes';

/**
 * 「手順と任せ方」の手順。repo ごとに、種類ごとの手順を、ダイヤと同じ駅と線で描く。
 * 塗りの丸は手順にある駅。手順の途中で手順に無い駅は、印を付けず、点線の線だけが通る（ダイヤの飛ばした駅と同じ。
 * 中空の丸は「まだ着いていない駅」の印なので、ここでは使わない）。朱は「あなたの番」だけに使うので、ここには出さない
 */

/**
 * 手順の変更を頼む例。「分身に聞く」が提案にできる形（ある種類の手順に、無い駅を足す）にしてある。
 * 解決策を通らない種類のうち先頭のものを使う。どれも通るなら、先頭の種類
 */
export const changeExample = (kinds: readonly KindDef[]): string => {
  const kind =
    kinds.find((k) => k.changes !== 'none' && !k.route.includes('solutions')) ??
    kinds[0];
  return `${kind ? kind.name : '種類'}の手順に${STAGE_LABEL.solutions}を足して`;
};

const dot = (stage: Stage): HTMLElement =>
  el('i', {
    class: 'mk passed',
    role: 'img',
    'aria-label': `${STAGE_LABEL[stage]}: 通る`,
  });

function lineRow(line: ProcedureLine): HTMLElement {
  return el(
    'div',
    { class: 'rt-row' },
    el('span', { class: 'rt-kind' }, line.name),
    ...line.cells.map((c) => {
      const lines = c.through
        ? ' thru il'
        : c.stops
          ? `${c.first ? '' : ' l il'}${c.last ? '' : ' r ir'}`
          : '';
      return el(
        'span',
        {
          class: `dg-cell${lines}`,
          title: c.stops
            ? STAGE_LABEL[c.stage]
            : `${STAGE_LABEL[c.stage]}（通らない）`,
        },
        c.stops ? dot(c.stage) : null,
      );
    }),
  );
}

function repoBlock(r: RepoProcedure, several: boolean): HTMLElement {
  return el(
    'div',
    { class: 'rt-repo' },
    el(several ? 'h3' : 'p', { class: 'rt-repo-name' }, r.repo),
    'lines' in r
      ? el(
          'div',
          {},
          ...r.lines.map(lineRow),
          r.ignored ? el('p', { class: 'rt-problem' }, r.ignored) : null,
        )
      : el('p', { class: 'rt-problem' }, r.problem),
  );
}

function howToChange(): HTMLElement {
  return el(
    'div',
    { class: 'rt-foot' },
    el(
      'p',
      { class: 'muted' },
      `変えるには、ホームで「${changeExample(currentKinds())}」のように頼みます。`,
      el(
        'button',
        {
          type: 'button',
          class: 'link',
          onclick: () =>
            window.dispatchEvent(
              new CustomEvent('twin:ask-home', {
                detail: { text: changeExample(currentKinds()) },
              }),
            ),
        },
        'ホームで頼む',
      ),
    ),
  );
}

function procedureView(p: Procedure): HTMLElement[] {
  if (!p.repos.length)
    return [
      el('p', { class: 'muted' }, '扱うリポジトリを設定すると、手順が出ます'),
    ];
  return [
    el(
      'div',
      { class: 'rt', style: `--n:${p.stations.length}` },
      p.stations.length
        ? el(
            'div',
            { class: 'rt-cols', 'aria-hidden': 'true' },
            el('span'),
            ...p.stations.map((s) => el('span', {}, STAGE_LABEL[s])),
          )
        : null,
      ...p.repos.map((r) => repoBlock(r, p.repos.length > 1)),
    ),
    howToChange(),
  ];
}

function stoppedBlock(r: RepoStopped, several: boolean): HTMLElement {
  return el(
    'div',
    { class: 'rt-repo' },
    several ? el('h3', { class: 'rt-repo-name' }, r.repo) : null,
    'ops' in r
      ? el(
          'ul',
          { class: 'ask-always' },
          ...r.ops.map((o) =>
            el(
              'li',
              { class: o.asks ? '' : 'ask-off' },
              o.label,
              o.asks ? null : el('span', { class: 'muted' }, NOT_ASKED_HERE),
            ),
          ),
        )
      : el('p', { class: 'rt-problem' }, r.problem),
  );
}

/** 止める操作は、WORKFLOW.md の escalation.always で repo ごとに変わるので、repo ごとに出す */
function stoppedView(loaded: RepoRoutes[]): HTMLElement[] {
  const stopped = buildStopped(loaded);
  if (!stopped.length)
    return [
      el('h2', {}, STOPPED_HEADING),
      el('p', { class: 'muted' }, '扱うリポジトリを設定すると、ここに出ます'),
    ];
  return [
    el('h2', {}, STOPPED_HEADING),
    el('p', { class: 'muted' }, STOPPED_NOTE),
    ...stopped.map((r) => stoppedBlock(r, stopped.length > 1)),
  ];
}

/**
 * 設定の画面を開いたとき、設定を保存したときに読み直す。読み直すのは手順と止める操作の部分だけで、下の設定の入力には触れない。
 * 読めるまでは前の表示を残す
 */
export function mountProcedure(
  section: HTMLElement,
  stopped: HTMLElement,
): void {
  let seq = 0;
  const load = () => {
    const mine = ++seq;
    // 種類の定義は先に読む（手順の行の名前と並びを決める）。読めなくても、前の定義で手順は出す
    void loadDefinitions()
      .then(() => window.twin.repoRoutes())
      .then(
        (loaded) => {
          if (mine !== seq) return;
          const warning = definitionsWarning();
          clear(
            section,
            el('h2', {}, '手順'),
            warning ? el('p', { class: 'rt-problem' }, warning) : null,
            ...procedureView(buildProcedure(loaded, currentKinds())),
          );
          clear(stopped, ...stoppedView(loaded));
        },
        (error: unknown) => {
          if (mine !== seq) return;
          const problem = (text: string) =>
            el('p', { class: 'rt-problem' }, `${text}: ${errorText(error)}`);
          clear(
            section,
            el('h2', {}, '手順'),
            problem('手順を読めませんでした'),
          );
          clear(
            stopped,
            el('h2', {}, STOPPED_HEADING),
            problem('止める操作を読めませんでした'),
          );
        },
      );
  };
  window.addEventListener('twin:settings', (e) => {
    if ((e as CustomEvent<{ on: boolean }>).detail.on) load();
  });
  window.addEventListener('twin:config', load);
}
