import { KIND_NAME, STAGE_LABEL, type Stage } from '../shared/types';
import '../shared/repo-routes';
import { clear, el, errorText } from './dom';
import {
  buildProcedure,
  type Procedure,
  type ProcedureLine,
  type RepoProcedure,
} from './procedure';

/**
 * 「手順と任せ方」の手順。repo ごとに、種類ごとの手順を、ダイヤと同じ駅と線で描く。
 * 塗りの丸は止まる駅、中空の丸は通らない駅。朱は「あなたの番」だけに使うので、ここには出さない
 */

/** 手順の変更を頼む例。「分身に聞く」が提案にできる形（バグの手順に、無い駅を足す）にしてある */
export const CHANGE_EXAMPLE = `${KIND_NAME.bug}の手順に${STAGE_LABEL.solutions}を足して`;

const dot = (stage: Stage, stops: boolean): HTMLElement =>
  el('i', {
    class: `mk ${stops ? 'passed' : 'todo'}`,
    role: 'img',
    'aria-label': `${STAGE_LABEL[stage]}: ${stops ? '止まる' : '通らない'}`,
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
        { class: `dg-cell${lines}`, title: STAGE_LABEL[c.stage] },
        dot(c.stage, c.stops),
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
      ? el('div', {}, ...r.lines.map(lineRow))
      : el('p', { class: 'rt-problem' }, r.problem),
  );
}

const key = (stops: boolean, text: string): HTMLElement =>
  el('span', { class: 'rt-key' }, dot('problem', stops), text);

function howToChange(): HTMLElement {
  return el(
    'div',
    { class: 'rt-foot' },
    el(
      'p',
      { class: 'muted' },
      `変えるには、ホームで「${CHANGE_EXAMPLE}」のように頼みます。`,
      el(
        'button',
        {
          type: 'button',
          class: 'link',
          onclick: () =>
            window.dispatchEvent(
              new CustomEvent('twin:ask-home', {
                detail: { text: CHANGE_EXAMPLE },
              }),
            ),
        },
        'ホームで頼む',
      ),
    ),
    el(
      'p',
      { class: 'rt-keys muted' },
      key(true, '止まる'),
      key(false, '通らない'),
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

/**
 * 設定の画面を開いたとき、設定を保存したときに読み直す。読み直すのは手順の部分だけで、下の設定の入力には触れない。
 * 読めるまでは前の表示を残す
 */
export function mountProcedure(section: HTMLElement): void {
  let seq = 0;
  const load = () => {
    const mine = ++seq;
    const read = window.twin.repoRoutes;
    void (
      read
        ? read()
        : Promise.reject(new Error('この版では、手順を読む口がありません'))
    ).then(
      (loaded) => {
        if (mine !== seq) return;
        clear(
          section,
          el('h2', {}, '手順'),
          ...procedureView(
            buildProcedure(
              loaded.map((r) => r.repo),
              loaded,
            ),
          ),
        );
      },
      (error: unknown) => {
        if (mine !== seq) return;
        clear(
          section,
          el('h2', {}, '手順'),
          el(
            'p',
            { class: 'rt-problem' },
            `手順を読めませんでした: ${errorText(error)}`,
          ),
        );
      },
    );
  };
  window.addEventListener('twin:settings', (e) => {
    if ((e as CustomEvent<{ on: boolean }>).detail.on) load();
  });
  window.addEventListener('twin:config', load);
}
