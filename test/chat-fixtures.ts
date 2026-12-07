import type { RunEvent, Ticket, TicketComment } from '../src/shared/types';

export const ticket = (over: Partial<Ticket> = {}): Ticket => ({
  id: 'me/app#1',
  repo: 'me/app',
  number: 1,
  title: 'ログインが面倒',
  body: '毎回パスワードを打つのが面倒',
  author: 'me',
  url: 'https://github.com/me/app/issues/1',
  state: 'open',
  labels: ['twin'],
  stage: 'implementation',
  kind: 'feature',
  route: [
    'problem',
    'solutions',
    'selection',
    'implementation',
    'review',
    'report',
  ],
  needsHuman: false,
  updatedAt: '2026-12-07T01:00:00Z',
  ...over,
});

export const comment = (over: Partial<TicketComment> = {}): TicketComment => ({
  id: 1,
  author: 'me',
  body: '',
  url: 'u',
  createdAt: '2026-12-07T00:00:00Z',
  byTwin: false,
  thumbsUp: 0,
  thumbsDown: 0,
  ...over,
});

export const event = (over: Partial<RunEvent> = {}): RunEvent => ({
  ticket: 'me/app#1',
  kind: 'agent',
  text: '実装を進めています',
  at: '2026-12-07T01:00:00Z',
  ...over,
});

export const ESCALATION_BODY = `<!-- twin:escalation id=e1 reason=merge -->
### 判断をお願いします

**マージしてよいか**

#### 背景
CI が通りました。

#### 質問
main にマージしますか？

#### 選択肢
1. マージする（推奨）
   - 選ぶと: main に入ります
2. 待つ

#### 推奨の理由
差分が小さいため
`;
