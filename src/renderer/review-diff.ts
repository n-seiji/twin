import { escapeHiddenChars } from '../shared/printable';
import type { DiffFile, DiffHunk, DiffLine } from '../shared/ticket-diff';
import { el } from './dom';
import {
  CHUNK_ROWS,
  chunkRanges,
  placeholderHeight,
  rowCount,
} from './review-chunks';
import { CLIPPED_LINE_TEXT } from './review-omitted';
import type { ReviewComment } from './review-send';

/**
 * 差分の描画（ファイルごとの枠）。分身が書いたコードそのままの文字列なので、必ず textContent で入れる（innerHTML は使わない）。
 * 20,000 行の差分でも固まらないよう、枠は画面の近くに来てから、1 フレーム CHUNK_ROWS 行ずつ作る
 */

export const BINARY_TEXT = 'バイナリのため表示できません';
export const CUT_TEXT = 'ここから先は長いので省いています';

export interface LineRef {
  path: string;
  line: number;
  removed: boolean;
}

export interface DiffDeps {
  /** スクロールする枠（画面の近くに来たかを測る） */
  scroller: HTMLElement;
  /** ファイルの枠を畳んでいるか（パスごと。描き直しても、本人が畳んだものを保つ） */
  collapsed: Map<string, boolean>;
  comments: () => readonly ReviewComment[];
  selected: () => LineRef | undefined;
}

export interface DiffBoxes {
  nodes: HTMLElement[];
  select(next: LineRef | undefined): void;
  syncComments(): void;
  dispose(): void;
}

const rowKey = (r: LineRef): string => `${r.path}\0${r.line}\0${r.removed}`;

/** 本文は、隠れる・並べ替わる文字を見える形にする。タブはコードの字下げなので残す。行末の CR（CRLF の改行）は表示しない */
export const codeText = (text: string): string =>
  text.replace(/\r$/, '').split('\t').map(escapeHiddenChars).join('\t');

const STATUS_TEXT = { added: '追加', deleted: '削除', renamed: '名前の変更' };

function fileTitle(file: DiffFile): string {
  const path = escapeHiddenChars(file.path);
  return file.status === 'renamed' && file.oldPath
    ? `${escapeHiddenChars(file.oldPath)} → ${path}`
    : path;
}

function lineRow(file: DiffFile, line: DiffLine): HTMLTableRowElement {
  const removed = line.kind === 'removed';
  const n = removed ? line.oldLine : line.newLine;
  const pick = (shown: number | null, on: boolean) =>
    on && n !== null
      ? el(
          'button',
          {
            type: 'button',
            class: 'rv-pick',
            'aria-pressed': 'false',
            'aria-label': `${escapeHiddenChars(file.path)} の ${n} 行目${removed ? '（削除前）' : ''}を指す`,
          },
          String(n),
        )
      : shown === null
        ? ''
        : String(shown);
  return el(
    'tr',
    {
      class: `rv-row ${line.kind}`,
      ...(n === null ? {} : { 'data-ln': String(n) }),
      ...(removed ? { 'data-old': '1' } : {}),
    },
    el('td', { class: 'rv-ln' }, pick(line.oldLine, removed)),
    el('td', { class: 'rv-ln' }, pick(line.newLine, !removed)),
    el(
      'td',
      { class: 'rv-sg', 'aria-hidden': 'true' },
      line.kind === 'added' ? '+' : removed ? '−' : '',
    ),
    el('td', { class: 'rv-cd' }, codeText(line.text)),
  );
}

const hunkRow = (h: DiffHunk): HTMLTableRowElement =>
  el(
    'tr',
    { class: 'rv-hunk' },
    el('td', { colspan: '4' }, escapeHiddenChars(h.header)),
  );

/** 長すぎて後ろを切った行の、すぐ後ろに出す断り（行の末尾に何があったかは、ここには無い） */
const clipRow = (): HTMLTableRowElement =>
  el(
    'tr',
    { class: 'rv-clipnote' },
    el('td', { colspan: '4' }, CLIPPED_LINE_TEXT),
  );

/** hunk の区切りの行と本文の行を、順に 1 行ずつ返す（切った行のあとに断りの行） */
function* rowsOf(file: DiffFile): Generator<HTMLTableRowElement> {
  for (const h of file.hunks) {
    yield hunkRow(h);
    for (const line of h.lines) {
      yield lineRow(file, line);
      if (line.clipped) yield clipRow();
    }
  }
}

const noteEl = (text: string) => el('p', { class: 'rv-note' }, text);

/** 行を、1 フレーム CHUNK_ROWS 行ずつ tbody に足す。足した行は、行番号で引けるよう built に控える。足し終えたら done */
function appendChunked(
  file: DiffFile,
  tbody: HTMLElement,
  built: Map<string, HTMLTableRowElement>,
  alive: () => boolean,
  done: () => void,
): void {
  const it = rowsOf(file);
  const ranges = chunkRanges(rowCount(file), CHUNK_ROWS);
  const next = (i: number) => {
    if (!alive()) return;
    const [from, to] = ranges[i]!;
    const frag = document.createDocumentFragment();
    for (let k = from; k < to; k++) {
      const tr = it.next().value as HTMLTableRowElement;
      const ln = tr.dataset.ln;
      if (ln)
        built.set(
          rowKey({
            path: file.path,
            line: Number(ln),
            removed: 'old' in tr.dataset,
          }),
          tr,
        );
      frag.append(tr);
    }
    tbody.append(frag);
    if (i + 1 < ranges.length) requestAnimationFrame(() => next(i + 1));
    else done();
  };
  next(0);
}

interface BodyCtx {
  built: Map<string, HTMLTableRowElement>;
  alive: () => boolean;
  /** 本文を作り終えた（選んだ行と指摘の印を付ける） */
  done: () => void;
  folded: () => boolean;
}

/** ファイルの本文の枠と、それを作る関数（畳んでいるあいだと、作り始めたあとは何もしない） */
function fileBody(file: DiffFile, ctx: BodyCtx) {
  const rows = rowCount(file);
  // まだ作っていない本文にも、できあがりの高さを取っておく（取らないと、全部の枠が画面の近くに見えて、全部をいっぺんに作ってしまう）
  const body = el('div', {
    class: 'rv-fbody',
    style:
      rows && !file.binary ? `min-height:${placeholderHeight(rows)}px` : '',
  });
  let started = false;
  const build = () => {
    if (started || ctx.folded()) return;
    started = true;
    if (file.binary) return body.append(noteEl(BINARY_TEXT));
    if (!rows)
      return body.append(
        noteEl(
          file.truncated
            ? CUT_TEXT
            : '表示できる変更がありません（名前や権限だけが変わりました）',
        ),
      );
    const tbody = el('tbody', {});
    body.append(
      el('div', { class: 'rv-scroll' }, el('table', { class: 'rv-df' }, tbody)),
    );
    appendChunked(file, tbody, ctx.built, ctx.alive, () => {
      body.style.minHeight = '';
      if (file.truncated) body.append(noteEl(CUT_TEXT));
      ctx.done();
    });
  };
  return { body, build };
}

function commentRow(c: ReviewComment): HTMLTableRowElement {
  return el(
    'tr',
    { class: 'rv-cm' },
    el('td', { colspan: '4' }, el('div', {}, el('span', {}, 'あなた'), c.text)),
  );
}

export function diffBoxes(
  files: readonly DiffFile[],
  deps: DiffDeps,
): DiffBoxes {
  const built = new Map<string, HTMLTableRowElement>();
  const builders = new Map<Element, () => void>();
  let marked: HTMLElement | undefined;
  let disposed = false;

  const markRow = (r: LineRef | undefined) => {
    marked?.classList.remove('pt');
    marked?.querySelector('.rv-pick')?.setAttribute('aria-pressed', 'false');
    marked = r ? built.get(rowKey(r)) : undefined;
    marked?.classList.add('pt');
    marked?.querySelector('.rv-pick')?.setAttribute('aria-pressed', 'true');
  };

  const syncComments = () => {
    for (const old of document.querySelectorAll('.rv-cm')) old.remove();
    for (const c of deps.comments()) {
      if (c.path === undefined || c.line === undefined) continue;
      built
        .get(rowKey({ path: c.path, line: c.line, removed: !!c.removed }))
        ?.after(commentRow(c));
    }
  };

  const box = (file: DiffFile): HTMLElement => {
    const folded = () => deps.collapsed.get(file.path) === true;
    const { body, build } = fileBody(file, {
      built,
      alive: () => !disposed,
      done: () => {
        markRow(deps.selected());
        syncComments();
      },
      folded,
    });
    const head = el(
      'button',
      {
        type: 'button',
        class: 'rv-fhd',
        'aria-expanded': String(!folded()),
        onclick: () => {
          deps.collapsed.set(file.path, !folded());
          head.setAttribute('aria-expanded', String(!folded()));
          wrap.classList.toggle('folded', folded());
          if (!folded()) build();
        },
      },
      el('span', { class: 'rv-fname' }, fileTitle(file)),
      file.status !== 'modified'
        ? el('span', { class: 'rv-badge' }, STATUS_TEXT[file.status])
        : null,
      el('span', { class: 'rv-fstat' }, `+${file.added} −${file.removed}`),
    );
    const wrap = el(
      'div',
      {
        class: `rv-file${folded() ? ' folded' : ''}`,
        'data-path': file.path,
      },
      head,
      body,
    );
    builders.set(wrap, build);
    io.observe(wrap);
    return wrap;
  };

  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) builders.get(e.target)?.();
    },
    { root: deps.scroller, rootMargin: '800px 0px' },
  );

  return {
    nodes: files.map(box),
    select: markRow,
    syncComments,
    dispose() {
      disposed = true;
      io.disconnect();
      builders.clear();
    },
  };
}
