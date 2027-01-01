import { afterEach, expect, it, vi } from 'vitest';
import { trackHomeFocus } from '../src/renderer/home-focus';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const body = {};
  const doc = {
    body,
    activeElement: body,
    hasFocus: () => true,
    addEventListener: vi.fn(),
  };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  let keyboard = true;
  const control = (key: string, tagName = 'BUTTON', text = '開く') => {
    const details = { open: false };
    const button = {
      dataset: { focus: key },
      tagName,
      textContent: text,
      details,
      closest: (s: string): object | null =>
        s === 'details'
          ? tagName === 'SUMMARY'
            ? details
            : null
          : key === 'ticket' || key.startsWith('tidy-check:')
            ? button
            : null,
      matches: (selector: string) =>
        selector === '.cv-pick' ? key === 'option' : keyboard,
      focus: () => {
        doc.activeElement = button;
      },
    };
    return button;
  };
  let current = control('initial');
  const root = {
    addEventListener: vi.fn(),
    contains: (node: object) => node === current,
    querySelector: (s: string) =>
      s === '[data-focus="' + current.dataset.focus + '"]:not(:disabled)'
        ? current
        : null,
  };
  const prepare = trackHomeFocus(root as unknown as HTMLElement);
  function render(
    key: string,
    comment?: number | string,
    tag = 'BUTTON',
    id = 'me/app#1',
    reading: string[] = [],
  ) {
    const next = control(key, tag);
    const card =
      comment !== undefined
        ? ({ querySelectorAll: () => [next] } as unknown as HTMLElement)
        : undefined;
    const restore = prepare(
      card,
      id,
      typeof comment === 'string'
        ? comment
        : comment
          ? id
              .split(' ')
              .map((x) => x + '@' + comment)
              .join(' ')
          : undefined,
      false,
      20,
      (ticket) => reading.includes(ticket),
    );
    if (doc.activeElement === current) doc.activeElement = body;
    current = next;
    const position = restore();
    return { node: next, position };
  }
  return {
    render,
    doc,
    mouse: () => {
      keyboard = false;
    },
  };
}

it('同じ確認の同じ操作へ戻す。別の確認には移さない', () => {
  const { render, doc } = setup();
  render('answer:1', 12).node.focus();
  const next = render('answer:1', 12);
  expect(doc.activeElement).toBe(next.node);
  render('answer:1', 13);
  expect(doc.activeElement).toBe(doc.body);
});

it('順番待ちの操作は実行中の「止める」に移さない', () => {
  const { render, doc } = setup();
  render('queued:me/app#1').node.focus();
  const again = render('queued:me/app#1');
  expect(doc.activeElement).toBe(again.node);
  render('running:me/app#1');
  expect(doc.activeElement).toBe(doc.body);
});

it('マウスだけで押したボタンへは戻さない', () => {
  const { render, doc, mouse } = setup();
  mouse();
  render('ticket', 12).node.focus();
  render('ticket', 12);
  expect(doc.activeElement).toBe(doc.body);
});

it.each([true, false])(
  '見出しを操作した直後は toggle より前の開閉状態も戻す（%s）',
  (open) => {
    const { render, doc } = setup();
    const first = render('tidy', 12, 'SUMMARY').node;
    first.focus();
    first.details.open = open;
    const next = render('tidy', 12, 'SUMMARY').node;
    expect(doc.activeElement).toBe(next);
    expect(next.details.open).toBe(open);
  },
);

it('読み込みを挟んで同じ確認が戻れば位置も戻し、別の確認には移さない', () => {
  const { render, doc } = setup();
  render('ticket', 12).node.focus();
  render('loading');
  render('loading');
  const after = render('ticket', 12);
  expect(doc.activeElement).toBe(after.node);
  expect(after.position).toBe(20);
  render('loading');
  render('ticket', 13);
  expect(doc.activeElement).toBe(doc.body);
});

it('読み込み中に入力欄に移った人からフォーカスを奪わない', () => {
  const { render, doc } = setup();
  render('ticket', 12).node.focus();
  render('loading');
  const field = {};
  doc.activeElement = field;
  // 実際の入力欄は列の外。再描画中に取り外すのは列の中身だけ。
  expect(render('ticket', 12).position).toBeUndefined();
  expect(doc.activeElement).toBe(field);
});
it.each(['BUTTON', 'INPUT'])(
  'まとめた相談が読み直し中だけ分かれても同じ項目へ戻す %s',
  (tag) => {
    const { doc, render } = setup();
    const pair = 'me/app#1 me/app#2';
    render('ticket', 12, tag, pair).node.focus();
    render('other', 12, tag, 'me/app#1', ['me/app#2']);
    render('other', 12, tag, 'me/app#1', ['me/app#2']);
    const restored = render('ticket', 12, tag, pair);
    expect(doc.activeElement).toBe(restored.node);
    expect(restored.position).toBe(20);
    render('other', 12, tag, 'me/app#1', ['me/app#2']);
    render('ticket', 13, tag, pair);
    expect(doc.activeElement).toBe(doc.body);
  },
);
it('別の課題だけ確認が変わっても同じチェック欄には戻る', () => {
  const { doc, render } = setup();
  const pair = 'me/app#1 me/app#2';
  const check = (key: string) =>
    render('tidy-check:me/app#1', key, 'INPUT', pair);
  check('me/app#1@12 me/app#2@13').node.focus();
  render('other', 12, 'BUTTON', 'me/app#1', ['me/app#2']);
  const same = check('me/app#2@14 me/app#1@12');
  expect(doc.activeElement).toBe(same.node);
  check('me/app#2@14 me/app#1@15');
  expect(doc.activeElement).toBe(doc.body);
});

it('マウスで押した選択肢は描き直しても同じ行に残し、移動した後は奪わない', () => {
  const { doc, mouse, render } = setup();
  mouse();
  render('option', 12).node.focus();
  expect(render('option', 12).node).toBe(doc.activeElement);
  doc.activeElement = doc.body;
  render('option', 12);
  expect(doc.activeElement).toBe(doc.body);
});
