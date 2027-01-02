import { beforeEach, expect, it, vi } from 'vitest';

// 失敗の知らせの中身だけを確かめる、最小の偽の DOM
class N {
  children: N[] = [];
  onclick: (() => void) | undefined;
  own = '';
  append(...c: (N | string)[]) {
    for (const x of c) {
      if (typeof x !== 'string') this.children.push(x);
      else this.own += x;
    }
  }
  setAttribute() {}
  addEventListener(type: string, f: () => void) {
    if (type === 'click') this.onclick = f;
  }
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join('\n');
  }
}

let cv: typeof import('../src/renderer/consult-view');
const redraw = vi.fn();
const shown = (id?: string) =>
  cv.reportNotice(redraw, id) as unknown as N | null;

beforeEach(async () => {
  vi.resetModules();
  redraw.mockClear();
  vi.stubGlobal('document', {
    createElement: () => new N(),
    createTextNode: (s: string) => Object.assign(new N(), { own: s }),
  });
  cv = await import('../src/renderer/consult-view');
});

it('2 件のチケットの失敗を、どちらも残す', () => {
  cv.reportFailure('me/app#1', 'me/app#1: 理由 A', redraw);
  cv.reportFailure('me/app#2', 'me/app#2: 理由 B', redraw);
  expect(shown()?.textContent).toContain('me/app#1: 理由 A');
  expect(shown()?.textContent).toContain('me/app#2: 理由 B');
  // チケットの面には、そのチケットの分だけ
  expect(shown('me/app#1')?.textContent).toContain('理由 A');
  expect(shown('me/app#1')?.textContent).not.toContain('理由 B');
});

it('同じチケットの失敗は、最後の理由だけを出す', () => {
  cv.reportFailure('me/app#1', 'me/app#1: 理由 A', redraw);
  cv.reportFailure('me/app#1', 'me/app#1: 理由 B', redraw);
  expect(shown()?.textContent).not.toContain('理由 A');
  expect(shown()?.textContent).toContain('理由 B');
});

it('1 件が動き始めたら、その失敗だけを消す', () => {
  cv.reportFailure('me/app#1', 'me/app#1: 理由 A', redraw);
  cv.reportFailure('me/app#2', 'me/app#2: 理由 B', redraw);
  cv.clearFailure('me/app#1');
  expect(shown()?.textContent).not.toContain('理由 A');
  expect(shown()?.textContent).toContain('理由 B');
  cv.clearFailure('me/app#2');
  expect(shown()).toBeNull();
});

it('自動再開を止めた理由は、ほかの失敗があっても書き換わり、閉じたあとは出ない', () => {
  cv.reportFailure('me/app#1', 'me/app#1: 理由 A', redraw);
  cv.reportFailure('me/app#2', 'me/app#2: 理由 B', redraw);
  cv.updateFailure('me/app#1', '理由 A', '止めました', redraw);
  expect(shown()?.textContent).toContain('me/app#1: 止めました');
  expect(shown()?.textContent).toContain('理由 B');
  shown()!.children.at(-1)!.onclick!();
  expect(shown()).toBeNull();
  cv.updateFailure('me/app#1', '止めました', 'また', redraw);
  expect(shown()).toBeNull();
});

it('面で閉じても、ほかのチケットの失敗はホームに残る', () => {
  cv.reportFailure('me/app#1', 'me/app#1: 理由 A', redraw);
  cv.reportFailure('me/app#2', 'me/app#2: 理由 B', redraw);
  shown('me/app#1')!.children.at(-1)!.onclick!();
  expect(shown('me/app#1')).toBeNull();
  expect(shown()?.textContent).toContain('理由 B');
});
