/** 偽の GitHub の最初の状態。架空の repo（demo/app）と本人（demo）だけを使う */
const REPO = 'demo/app';
const OWNER = 'demo';
const FOOTER = '<sub>🤖 このコメントは分身（twin）が書きました</sub>';

const LANDING_OPTIONS = `1. マージする
   - 選ぶと: 分身がこの PR をマージし、作業用のコピーを片付けます。
2. 直してほしい点を書く
   - 選ぶと: 実装に戻して直します。
   - 入力が必要: 直してほしい点
3. マージしないで終える
   - 選ぶと: PR は開いたままで、チケットを完了にします。`;

const mergeAsk = (
  issue,
  pr,
  sha,
) => `<!-- twin:escalation id=e-demo-app-${issue}-1 reason=merge head=${sha} -->
### 判断をお願いします

**PR #${pr} をマージしてよいか**

#### 背景
分身は、人が見たほうがよいと判断しました。

#### 質問
この PR をマージしてよいですか？

#### 選択肢
${LANDING_OPTIONS}

#### 見てほしいもの
- [変更](https://github.com/${REPO}/pull/${pr}/files)

${FOOTER}`;

const choiceAsk = `<!-- twin:escalation id=e-demo-app-3-1 reason=agent -->
### 判断をお願いします

**検索結果の並び順をどちらにするか**

#### 背景
新しい順と関連順で、試した人の意見が分かれました。

#### 質問
検索結果の並び順をどちらにしますか？

#### 選択肢
1. 新しい順（推奨）
   - 選ぶと: 更新日時の新しいものから並べます。
2. 関連順
   - 選ぶと: 言葉の一致が多いものから並べます。

#### 推奨の理由
いまの一覧と同じ並びで、説明が要りません。

${FOOTER}`;

export function seed(now = Date.now()) {
  const ago = (hours) => new Date(now - hours * 3_600_000).toISOString();
  const issue = (number, title, labels, hours) => ({
    number,
    title,
    body: `${title}（確認用の架空の Issue）`,
    html_url: `https://github.com/${REPO}/issues/${number}`,
    state: 'open',
    state_reason: null,
    updated_at: ago(hours),
    closed_at: null,
    user: { login: OWNER },
    labels: labels.map((name) => ({ name })),
  });
  const pull = (number, ticket, state) => ({
    number,
    title: `docs: チケット ${ticket} の変更`,
    body: `Issue: ${REPO}#${ticket}`,
    html_url: `https://github.com/${REPO}/pull/${number}`,
    state,
    draft: false,
    merged: false,
    mergeable: true,
    additions: 3,
    deletions: 1,
    changed_files: 1,
    updated_at: ago(30),
    head: {
      sha: String(number).repeat(20),
      ref: `twin/app-${ticket}`,
      repo: { full_name: REPO },
    },
    base: { ref: 'main' },
  });
  const comment = (id, number, body, hours) => ({
    id,
    body,
    html_url: `https://github.com/${REPO}/issues/${number}#issuecomment-${id}`,
    created_at: ago(hours),
    user: { login: OWNER, type: 'User' },
    reactions: { '+1': 0, '-1': 0 },
  });
  const pulls = [pull(11, 1, 'open'), pull(12, 2, 'closed')];
  return {
    viewer: OWNER,
    repo: REPO,
    nextNumber: 20,
    nextId: 1000,
    labels: [],
    issues: [
      issue(
        1,
        '使い方の説明に検索の項を足す',
        ['twin', 'twin:report', 'twin:needs-human', 'twin:kind/docs'],
        30,
      ),
      issue(
        2,
        '古い手順の記述を消す',
        ['twin', 'twin:report', 'twin:needs-human', 'twin:kind/docs'],
        40,
      ),
      issue(
        3,
        '検索結果を見やすくする',
        ['twin', 'twin:selection', 'twin:needs-human', 'twin:kind/feature'],
        20,
      ),
      issue(
        4,
        '保存ボタンが 2 回押せる',
        ['twin', 'twin:implementation', 'twin:kind/bug'],
        10,
      ),
      issue(
        5,
        '通知の仕組みを調べる',
        ['twin', 'twin:done', 'twin:kind/investigation'],
        50,
      ),
      issue(6, 'まだ任せていない課題', [], 5),
    ],
    comments: {
      1: [comment(101, 1, mergeAsk(1, 11, pulls[0].head.sha), 30)],
      2: [comment(102, 2, mergeAsk(2, 12, pulls[1].head.sha), 40)],
      3: [comment(103, 3, choiceAsk, 20)],
    },
    pulls,
  };
}
