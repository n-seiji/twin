import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConsultLoader } from '../src/renderer/consult-loader';
import type {
  RunState,
  Ticket,
  TicketComment,
  TicketDetail,
} from '../src/shared/types';

const idle: RunState = { active: [], last: {} };
const ticket = (n: number, updatedAt = 'v1'): Ticket =>
  ({
    id: `me/app#${n}`,
    repo: 'me/app',
    number: n,
    title: `t${n}`,
    body: '',
    url: '',
    state: 'open',
    labels: [],
    stage: 'problem',
    route: ['problem', 'done'],
    needsHuman: true,
    updatedAt,
  }) as Ticket;

const comment = (headline: string): TicketComment => ({
  id: 1,
  author: 'me',
  body: `<!-- twin:escalation id=e-1 reason=agent -->\n### 判断をお願いします\n\n**${headline}**\n\n#### 質問\nどちらですか？\n\n#### 選択肢\n1. A（推奨）\n2. B`,
  url: '',
  createdAt: '',
  byTwin: true,
  marker: { kind: 'escalation', attrs: { reason: 'agent' } },
  thumbsUp: 0,
  thumbsDown: 0,
});

const detail = (headline: string): TicketDetail =>
  ({
    ticket: ticket(1),
    comments: [comment(headline)],
    pullRequests: [],
    pullRequestErrors: [],
  }) as TicketDetail;

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(
  getTicket: (id: string) => Promise<TicketDetail>,
  tickets: Ticket[],
) {
  vi.stubGlobal('window', { twin: { getTicket } });
  const changed = vi.fn();
  const loader = createConsultLoader({
    tickets: () => tickets,
    runState: () => idle,
    changed,
    loaded: () => {},
  });
  return { loader, changed };
}

afterEach(() => vi.unstubAllGlobals());

describe('createConsultLoader', () => {
  it('1 件につき getTicket は 1 回で、見出しも詳細のコメントから作る', async () => {
    const getTicket = vi.fn(async () => detail('どちらにするか'));
    const ts = [ticket(1), ticket(2)];
    const { loader } = setup(getTicket, ts);
    loader.loadDetails();
    await flush();
    expect(getTicket).toHaveBeenCalledTimes(2);
    expect(loader.askOf(ts[0]!)).toMatchObject({
      headline: 'どちらにするか',
      recommended: 'A',
    });
    // 同じ更新日時のあいだは読み直さない
    loader.loadDetails();
    await flush();
    expect(getTicket).toHaveBeenCalledTimes(2);
  });

  it('同時に読むのは 3 件まで、一覧の並び順に始める', async () => {
    const started: string[] = [];
    const release: (() => void)[] = [];
    let running = 0;
    let peak = 0;
    const getTicket = (id: string) => {
      started.push(id);
      peak = Math.max(peak, ++running);
      return new Promise<TicketDetail>((resolve) =>
        release.push(() => {
          running--;
          resolve(detail(id));
        }),
      );
    };
    const ts = [1, 2, 3, 4, 5].map((n) => ticket(n));
    const { loader } = setup(getTicket, ts);
    loader.loadDetails();
    await flush();
    expect(started).toEqual(ts.slice(0, 3).map((t) => t.id));
    release.shift()!();
    await flush();
    expect(started).toHaveLength(4);
    while (release.length) {
      release.shift()!();
      await flush();
    }
    expect(started).toEqual(ts.map((t) => t.id));
    expect(peak).toBe(3);
  });

  it('1 件が失敗しても残りは読まれ、失敗は 5 分は試さない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const getTicket = vi.fn(async (id: string) => {
      if (id.endsWith('#2')) throw new Error('boom');
      return detail('見出し');
    });
    const ts = [ticket(1), ticket(2), ticket(3)];
    const { loader } = setup(getTicket, ts);
    loader.loadDetails();
    await flush();
    expect(loader.detailOf(ts[0]!)).toBeDefined();
    expect(loader.detailOf(ts[2]!)).toBeDefined();
    expect(loader.errorOf(ts[1]!)).toContain('boom');
    loader.loadDetails();
    await flush();
    expect(getTicket).toHaveBeenCalledTimes(3);
  });

  it('更新日時が変わって読み直しているあいだは、前の見出しが残る。forget で読み直せる', async () => {
    let headline = '前の見出し';
    let gate: Promise<void> = Promise.resolve();
    const getTicket = vi.fn(async () => {
      await gate;
      return detail(headline);
    });
    const ts = [ticket(1)];
    const { loader } = setup(getTicket, ts);
    loader.loadDetails();
    await flush();
    expect(loader.askOf(ts[0]!)?.headline).toBe('前の見出し');

    let open!: () => void;
    gate = new Promise((r) => (open = r));
    headline = '新しい見出し';
    ts[0] = ticket(1, 'v2');
    loader.loadDetails();
    await flush();
    expect(loader.askOf(ts[0]!)?.headline).toBe('前の見出し');
    open();
    await flush();
    expect(loader.askOf(ts[0]!)?.headline).toBe('新しい見出し');

    loader.forget(ts[0]!);
    loader.loadDetails();
    await flush();
    expect(getTicket).toHaveBeenCalledTimes(3);
  });
});
