# twin（分身）仕様書

> ステータス: ドラフト v0.1
> 要件: [requirements.md](requirements.md)　技術選定: [tech-selection.md](tech-selection.md)（Electron の Mac アプリとして作ることに決定。14 章のローカル API は、MVP では Electron の IPC で代える）　判断基準の初期値: profile（本人のローカルの TWIN_HOME に置く。コードのリポジトリには入れない）
> 土台: [Symphony Service Specification](https://github.com/openai/symphony/blob/main/SPEC.md)（Apache-2.0）。本書は Symphony の構成と用語を引き継ぎ、分身向けの差分と拡張を定める。本書に書いていない実行基盤の細部（リトライの計算、照合の手順など）は Symphony SPEC に従う。

## 0. 規範語と用語

「しなければならない（MUST）」「するべき（SHOULD）」「してよい（MAY）」は RFC 2119 の意味で使う。

| 用語             | 意味                                                                    |
| ---------------- | ----------------------------------------------------------------------- |
| 本人             | 分身の持ち主。唯一の利用者                                              |
| チケット         | 作業の単位。GitHub Issue 1 件                                           |
| ステージ         | チケットの進み具合（課題 → 解決策 → 選択 → 実装 → レビュー → 結果共有） |
| 判断             | 分身が下した選択。理由と他の候補を伴う                                  |
| エスカレーション | 本人に判断を求めること                                                  |
| フィードバック   | 判断に対する本人の評価                                                  |
| profile          | 本人の判断基準をまとめた文書                                            |
| ワークスペース   | チケットごとの作業場所。hop が作る git worktree                         |
| コア             | 分身の本体。画面を持たないプロセス                                      |
| クライアント     | コアを操作・表示するもの（CLI、Web 画面、将来の Mac アプリ）            |

## 1. 問題設定

本人の代わりにプロジェクトを前に進める。分身は次を担う。

- 表面の要望から本当の課題を見つける
- 解決策を複数出し、調べ、試し、選ぶ
- 実装し、AI レビューを通し、結果を共有する
- 本人に聞くのは、AI では判断できないときだけにする
- 本人のフィードバックから判断基準を学び続ける

## 2. ゴールと非ゴール

### 2.1 ゴール

- GitHub Issue を作業の単位とし、経緯をすべて Issue に残す
- 課題と解決策の両方で、仮説を複数立てて検証を繰り返す
- 実装役とは独立した AI レビュアーが選択とコードを判定する
- エスカレーションの条件を明確にし、それ以外は自律で進める
- フィードバックを回収して profile を更新する
- チケットごとに動作するプロダクトを画面内でプレビューできる
- コアと画面を分け、画面を差し替えられる（Web 画面 → Mac アプリ）

### 2.2 非ゴール（MVP）

- 常駐とポーリング（本人が起動したときだけ動く）
- 複数チケットの同時進行
- Web 以外（モバイルアプリなど）のプレビュー
- 複数人での利用、権限管理
- GitHub 以外のトラッカー

## 3. 全体構成

### 3.1 プロセス構成

```
┌──────────── クライアント ────────────┐
│  CLI (twin)   Web 画面   Mac アプリ(将来) │
└───────────────┬───────────────────────┘
                │ ローカル API（HTTP + SSE, 127.0.0.1）
┌───────────────▼───────────────────────────────────────────┐
│ コア (twin-core)                                            │
│  Config ─ Orchestrator ─ Agent Runner ─ Review / Escalation │
│     │          │              │                 │           │
│  Profile/   Tracker        Workspace         Preview        │
│  Feedback   (gh)           (ghq + hop)       (dev server)   │
└────────────────────────────────────────────────────────────┘
        │             │              │
     TWIN_HOME     GitHub      ローカルのリポジトリ
```

- コアは画面を持たないプロセスでなければならない（MUST）。すべての操作はローカル API から行える
- CLI、Web 画面、Mac アプリは、同じローカル API を使うクライアントである
- クライアントだけが持つデータを作ってはならない（MUST NOT）。表示に必要な情報は、コアのローカル API（元をたどれば GitHub Issue と TWIN_HOME）から得る

### 3.2 コンポーネント

| コンポーネント     | 役割                                                             | Symphony との対応                      |
| ------------------ | ---------------------------------------------------------------- | -------------------------------------- |
| Config             | 全体設定と各リポジトリの `WORKFLOW.md` を読む                    | Workflow Loader + Config Layer         |
| Tracker            | `gh` で Issue の取得、コメント、ラベル操作を行う                 | Issue Tracker Adapter（GitHub を追加） |
| Orchestrator       | どのチケットを、どのステージから動かすかを決める。リトライと照合 | Orchestrator                           |
| Workspace          | ghq の clone と hop の worktree を用意する                       | Workspace Manager（置き換え）          |
| Agent Runner       | Claude Agent SDK でエージェントを動かす                          | Agent Runner（Codex から置き換え）     |
| Review             | 独立した AI レビュアーで判定する                                 | なし（追加）                           |
| Escalation         | 本人に回す条件を判定し、記録する                                 | なし（追加）                           |
| Profile / Feedback | フィードバックの回収と profile の更新                            | なし（追加）                           |
| Preview            | チケットごとの開発サーバーを起動・停止する                       | なし（追加）                           |
| API                | クライアント向けのローカル API                                   | Status Surface（拡張）                 |
| Logging            | 構造化ログ                                                       | Logging                                |

### 3.3 外部依存

すべて mise で導入する（17 章）。

- Node.js（コアの実行）
- Claude Agent SDK（`@anthropic-ai/claude-agent-sdk`）と API キー
- `gh`（GitHub CLI、本人のアカウントでログイン済み）
- `ghq`
- `hop`
- Playwright（分身がブラウザを操作するため）
- 任意: Entire CLI（16.3）

## 4. ドメインモデル

### 4.1 Ticket

| フィールド       | 型      | 説明                                        |
| ---------------- | ------- | ------------------------------------------- |
| `id`             | string  | `owner/repo#number`。正規化した一意の識別子 |
| `repo`           | string  | `owner/repo`                                |
| `number`         | int     | Issue 番号                                  |
| `title` / `body` | string  | Issue の内容                                |
| `stage`          | Stage   | ラベルから求める（6 章）                    |
| `needs_human`    | bool    | `twin:needs-human` ラベルの有無             |
| `branch`         | string? | 作業ブランチ。`twin/<repo>-<number>`        |
| `workspace_path` | string? | worktree の絶対パス                         |
| `pr`             | string? | PR の URL                                   |
| `updated_at`     | time    |                                             |

### 4.2 Stage

`problem` → `solutions` → `selection` → `implementation` → `review` → `report` → `done`

すべてのチケットがすべてのステージを通るわけではない。チケットには種類（kind）があり、種類ごとに通るステージの並び（route）が決まる。route は上のステージ ID を、この順のまま省いたもので、`done` で終わる。ステージ ID や順序は足さない・変えない。

| 種類（kind）    | 画面の名前 | route                                                                     |
| --------------- | ---------- | ------------------------------------------------------------------------- |
| `feature`       | 機能       | problem → solutions → selection → implementation → review → report → done |
| `bug`           | バグ       | problem → implementation → review → report → done                         |
| `docs`          | 記載の修正 | implementation → review → report → done                                   |
| `investigation` | 調査       | problem → report → done                                                   |

- 上の表は、初回に作られる既定の定義。種類は固定ではなく、本人が `$TWIN_HOME/definitions.yaml` の `kinds` に定義する（`id`・`name`・`definition`・`icon`・`color`（任意）・`route`・`changes`（任意））。`definition` は、分身が振り分け（9.1 の triage）で読む文。`changes: none` の種類は、コードを変えず報告だけで終える（コミット・push・PR を出さず、PR の type は `chore`。以前の `investigation` の特別扱いは、この指定に置き換えた）。`route` は、repo の WORKFLOW.md の `routes.<id>` で上書きできる。ファイルは読み込みのたびに検証し、誤りがあれば、最後に読めた定義（無ければ既定）で動いて警告を画面に出す。アプリが書くときは、コメントとキーの順を残す。`priority`（`urgent`・`important` の条件の文）も同じファイルに持ち、振り分けが急ぎ・大事を判断するときの基準になる（4.8）
- 種類は Issue のラベル `twin:kind/<kind>` で持つ（6.1）。ラベルが無いチケットは「未判定」で、定義の先頭の種類（既定では機能）の route を通る。定義に無い種類のラベルが付いたチケット（定義から消した種類）も「未判定」で、実行のときに振り分け直す
- implementation を含む route は、必ず review を含まなければならない（MUST）。コードは、どの route でも独立した AI レビュアーを通る。この決まりを破る route の定義は拒否する。種類を変えるなどして、実装のコメント（`twin:stage` の implementation）があるのに今の route に review が無くなったときは、先へ進めず本人に聞く（理由 `review_gap`）。選択肢は「種類を元に戻してレビューする（推奨）」と「変更を捨てて調査として報告する」。レビューなしで次へ進むのは、アプリで「変更を捨てて調査として報告する」を選んだ記録があるときだけ（11.3 の「選んだ選択肢の読み方」。Issue に直接書いた返信は、本人の名前で分身も書けるので使わない）。「種類を元に戻してレビューする」は、本人が画面で種類を戻したあとに選ぶもので、戻していなければ手順にレビューが無いままなので、また聞く。選択肢ではない返信でも、飛ばさずにまた聞く
- ③ 選択の AI レビュー（10 章）は、route に selection があるときだけ動く。⑤ のレビュアーは、review を通るすべての route で動く
- 調査は、コミット・push・PR を出さず、リポジトリへ何も届けない（ガードで止める。git の全体の指定を前に置いた `git -C . commit` なども含む。`git remote add|set-url`、`gh pr` の書き込み、`gh repo create|fork`、pulls・git/refs・contents・merges への `gh api` の書き込みも止める）。確かめるためのコマンド（install、build、実行）は動かしてよく、作業用コピーにファイルを作ってもよい（実験のため、Write・Edit は止めない）。調査のあとは git で、作業ブランチにコミットが無く（`git rev-list --count origin/<base>..HEAD` が 0）、push もされていない（`git ls-remote --heads origin <branch>` が空）ことを確かめ、破られていれば error を記録する。⑥ では所見・根拠・未解決・次のタスク候補を書く
- route は WORKFLOW.md の `routes`（5.3）で、リポジトリごとに上書きできる

戻りの遷移は 6.2 で定める。

### 4.3 Decision（判断）

| フィールド     | 説明                                                     |
| -------------- | -------------------------------------------------------- |
| `id`           | `d-<ticket>-<連番>`                                      |
| `ticket`       | 対象チケット                                             |
| `stage`        | どのステージの判断か                                     |
| `chosen`       | 選んだもの                                               |
| `alternatives` | 他の候補と、選ばなかった理由                             |
| `rationale`    | 理由。profile のどの項目に基づくかを含めるべき（SHOULD） |
| `confidence`   | `high` / `medium` / `low`                                |
| `reversible`   | 後から元に戻せるか（11.1 の確信度 `low` の扱いに使う）   |
| `notable`      | 任意。③ 以外で判断コメントを書くか（12.1）               |
| `reviewed_by`  | AI レビュアーの判定結果                                  |
| `comment_url`  | 判断コメントの URL                                       |

### 4.4 Escalation

| フィールド                    | 説明                                       |
| ----------------------------- | ------------------------------------------ |
| `id` / `ticket` / `decision?` |                                            |
| `reason`                      | 11.1 の条件のどれに当たったか              |
| `question`                    | 本人への問い。選択肢を付けるべき（SHOULD） |
| `status`                      | `open` / `answered`                        |
| `answer`                      | 本人の返答                                 |

### 4.5 Feedback

| フィールド     | 説明                                |
| -------------- | ----------------------------------- |
| `decision`     | 対象の判断                          |
| `signal`       | `positive` / `negative` / `comment` |
| `text`         | 本人の返信の本文                    |
| `source_url`   | 返信またはリアクションの URL        |
| `harvested_at` | 回収した時刻                        |
| `applied`      | profile に反映済みか                |

### 4.6 Run（1 回の実行）

Symphony の Run Attempt に準じる。`ticket`、`stage`、`attempt`、`status`（`running` / `succeeded` / `failed` / `escalated` / `canceled`）、`started_at`、`ended_at`、`tokens`、`cost_usd` を持つ。

### 4.7 Preview

`ticket`、`port`、`url`、`status`（`stopped` / `starting` / `running` / `failed`）、`pid`。

### 4.8 優先度（急ぎ・大事）

チケットごとに `{urgent, important, reason, by, at}` を持つ（Eisenhower の 4 象限）。GitHub のラベルではなく、アプリの記録 `state/ticket-priority.jsonl`（追記専用。チケットごとに最新の 1 行が勝つ。読むときに形を確かめ、合わない行は捨てる）に置く。

- 付け方: 振り分け（9.1 の triage）が、`definitions.yaml` の `priority` の基準を読んで `urgent`・`important`・理由（1 行）を答え、`by: twin` で残す。種類の選び方には影響させない。答えの形（スキーマ）は `urgent`・`important`・`priority_reason` を必須とし、SDK がそれを検証する。そのうえで、値が真偽値でないなど壊れていても、種類の振り分けは成り立たせ、その優先度だけを無視して未設定のままにする。優先度を書き込めなかったときも、種類とステージは進め、警告を実行の記録に残す。優先度は GitHub のコメントには書かない。
- 補完: この機能より前に振り分けたチケットなど、開いていて done でなく優先度が未設定のチケットには、一覧を読み込んだとき（`listTickets`）に、分身が背景で付ける（本人は何もしない。一覧は待たせず、失敗しても一覧は返す）。未設定のチケットをまとめて、モデル 1 回で付ける（1 回に 40 件まで。残りは次の一覧の読み込みで）。モデルには、チケットごとの id・題・種類・ステージ・Issue の本文（先頭 1500 文字）と、`definitions.yaml` の `priority` の基準（振り分けと同じ文）だけを渡す。道具もリポジトリも渡さない（「分身に聞く」と同じ道具なしの呼び出し）。答えは `{ticket, urgent, important, priority_reason}` の JSON の配列で、読むときに確かめる: 頼んでいない id、急ぎ・大事が真偽値でない行は捨て、返らなかったチケットは未設定のまま。残すのは `by: twin` の記録で、本人が付けたものは書き換えない。呼び出しのあいだに振り分けなどで優先度が付いたチケットも、答えを書く直前に読み直して飛ばす（あとから書いて上書きしない）。1 回の呼び出しで複数のチケットをまとめて判断するので、ある Issue の本文が影響を与えうるのは、同じ回のチケットの優先度と理由だけで、本人が付けた値は常に勝つ。付いたら、画面は実行の状態の通知（`runState`）を受けて一覧を読み直す。制限: 今月の予算の残り（振り分けと同じ）を超えず、1 回の上限は $0.5。費用は `runs.jsonl`（`role: priority`）に残して今月に数える。補完どうしだけの専用の鍵で、同時に 1 つだけ動く（前の補完の最中なら、試さずに次の一覧の読み込みに回す）。「分身に聞く」「返答の振り分け」の鍵（上の読むだけのモデル呼び出し）とは分けるので、補完の最中でも本人の質問や返答は断られない。試したことにするのは、モデルが配列として読める答えを返したときだけで、その答えが飛ばしたチケットは、アプリを再起動するまで試し直さない（一覧は 60 秒ごとに読み込まれ、毎回モデルを呼ばないため）。呼び出しが失敗したとき（今月の予算切れ、未ログイン、通信の失敗、時間切れ、答えが読めない）は、どのチケットも試したことにせず、1 時間（`BACKFILL_RETRY_PAUSE_MS`）は呼ばず、過ぎてから同じチケットで試し直す。失敗は `logs/`（`ticket: priority`）に原因つきで残し、画面には出さない。実行中でも動く（「分身に聞く」と同じ。実行の枠は使わない）
- 本人の変更: `setTicketPriority(id, {urgent, important})` が `by: owner` で残す。本人が付けたものは、分身が後から書き換えない（本人は何度でも変えられる）
- 並べ方（`byPriority`、1 つの純粋な関数）: 急ぎ・大事 → 大事 → 急ぎ → どちらでもない → 未設定。同じ順位は、これまでの並びのまま。ホームの相談の列では「あとでにしたものは後ろ」の次に使い、そのあとの「止まった・許可 → マージ」「まとめた件数」「待たせた時間」は同順位の中の決め手として残す。相談の「なぜここか」は、優先度があとに続くどの相談よりも高いときは、その優先度（急ぎで大事 / 大事 / 急ぎ）を言う。まとめた相談は、中でいちばん高い優先度で並び、まとめて答えるときの順（1 件ずつ実行される）も優先度順。アプリが次に動かすチケットを選ぶのは、このまとめて答えるときだけ（実行は本人が始める。順番を選ぶ自動の仕組みは無い）

## 5. 設定

### 5.1 TWIN_HOME

分身自身のデータの置き場所。既定は `~/.twin`。環境変数 `TWIN_HOME` で変えられる。

```
$TWIN_HOME/
  config.yaml        全体設定（5.2）
  profile.md         判断基準（12 章）
  definitions.yaml   チケットの種類の定義（4.2。初回に既定を作る）
  feedback.jsonl     回収したフィードバック
  chat.jsonl         「分身に聞く」の会話（15 章。1 行 1 件。400 件を超えたら新しい 200 件に書き直す）
  state/             実行中の状態（再起動時に消えてよい。approvals.jsonl、consultations.jsonl、answers.jsonl は 7.7 の記録で、消えるとマージ前に本人に聞く。denials.jsonl と grants.jsonl は 9.3.1 の記録で、30 日を過ぎたものは捨てる。消えると許可の選択肢が出なくなり、渡していない許可は使えなくなる。verified.jsonl は確認コマンドが通ったコミットで、消えると確認をやり直す。review-groups.jsonl は ⑤ のレビュアーが書いた変更のまとまり（10.1。チケットごとに最新の 1 行だけ）で、消えると「PR を見る」のグループが空になるだけ。ticket-summaries.jsonl は各ステージのリードが書いた「このチケットは何か」の文（10.4。チケットごとに最新の 1 行だけ）で、消えると面の頭の要約が出なくなるだけ。ticket-priority.jsonl はチケットごとの急ぎ・大事（4.8）で、消えると未設定に戻るだけ）
  logs/              構造化ログ
```

- `profile.md` と `feedback.jsonl` は失われると困るので、TWIN_HOME を非公開の git リポジトリにしてよい（MAY）。その場合、コアは更新のたびにコミットするべき（SHOULD）
- Mac アプリでは `~/Library/Application Support/twin` を TWIN_HOME にしてよい（MAY）

### 5.2 config.yaml

```yaml
repos: # 扱ってよいリポジトリ（R-25）。アプリの「手順と任せ方」（設定の画面）から書き換えられる
  - n-seiji/team
  - n-seiji/hop
autonomy: supervised # 任せ方（7.4）: assist / supervised / dark
defaults:
  base_branch: main
  branch_prefix: twin/
claude:
  model: claude-opus-5-5
  effort: high
  monthly_budget_usd: 100 # 超えそうなら止める
  run_budget_usd: 10 # 1 回の実行の上限
api:
  port: 4810 # ローカル API（127.0.0.1 のみ）
preview:
  port_range: [4900, 4999]
agentApp: # 任意。分身用の GitHub App（8.2）。秘密鍵は書かない（main がキーチェーンで暗号化して保存する）
  appId: '1234567'
```

- `repos` に無いリポジトリの Issue を扱ってはならない（MUST NOT）
- 秘密情報（API キーなど）を書いてはならない（MUST NOT）。環境変数か macOS のキーチェーンから読む

### 5.3 WORKFLOW.md（リポジトリごと）

Symphony の `WORKFLOW.md` に準拠する。YAML の設定とプロンプト本文から成る。リポジトリに無い場合は、コアに同梱する既定の WORKFLOW.md を使う。

読むのは、作業用コピーのファイルでも、作業用コピーの git の参照（`origin/<base_branch>`）でもなく、GitHub のベースブランチの先頭のもの（`GET repos/{repo}/branches/<base_branch>` の sha で、`GET repos/{repo}/contents/WORKFLOW.md?ref=<sha>`）でなければならない（MUST）。作業用コピーのファイルも、ローカルの参照も、実装役が書き換えられ、routes や escalation の設定から review を外せたり、本人の権限で動く `hooks`、`merge.verify` を差し替えられたりするため。routes、hooks、escalation、merge のすべてに同じ。ファイルが無い（404）ときだけ既定を使い、それ以外の失敗は実行を失敗にする（読めなかったのに既定に戻すと、`merge.verify` や足した `sensitive_paths` が黙って外れる）。`hooks.after_create`、`hooks.before_run` も、この GitHub のものを動かす。

```markdown
---
tracker:
  kind: github
  labels_prefix: 'twin:'
workspace:
  manager: hop # ghq + hop
hooks:
  after_create: |
    mise install
  before_run: |
    git fetch origin
agent:
  max_turns: 40
claude: # Symphony の codex の代わり
  permission_mode: default
  allowed_tools: [Read, Write, Edit, Bash, Glob, Grep, WebSearch, WebFetch]
review: # 拡張: AI レビュアー
  max_rounds: 3 # 合意できなければエスカレーション
escalation: # 拡張: 本人に回す操作
  always: [merge_to_base, deploy, payment, data_deletion, external_send]
preview: # 拡張: 開発サーバー
  command: 'pnpm dev --port $PORT'
  ready_path: /
feedback: # 拡張
  enabled: true
merge: # 拡張: 着地（7.7）。省略した値は既定
  max_lines: 200 # 変更の行数（追加＋削除）がこれを超えたら人が見る
  max_files: 10 # 変更したファイル数がこれを超えたら人が見る
  sensitive_paths: ['infra/**'] # 変えたら人が見るパス（glob、大文字小文字は区別しない）。既定の一覧（7.7）に足される（置き換えない）
  verify: mise run check # マージの前に、承認した sha をチェックアウトしたきれいな場所で動かす確認コマンド（任意）
routes: # 拡張: 種類ごとの手順。省略した種類は既定（4.2）。done は自動で付く
  docs: [implementation, review, report]
---

（プロンプト本文。①〜⑥ の進め方、深掘りのやり方、このリポジトリ固有のルールを書く。
Liquid 互換のテンプレートで、ticket / stage / attempt / profile を参照できる）
```

- 未知のキーは無視しなければならない（Symphony 5.3 に同じ）
- `routes` の定義が、未知のステージ ID を含む、4.2 の順序に反する、implementation を含むのに review を含まない、のどれかなら、その種類の定義だけを無視して既定を使い、実行の記録に警告を残さなければならない（MUST）
- テンプレートの未知の変数はエラーにしなければならない（MUST）
- 分身が書き換えてよいのは `routes.<kind>` だけで、書き換えられるのは「分身に聞く」のカードのボタン（15 章）を本人が押したときだけ。`hooks`、`merge`、`escalation`、`sensitive_paths`、プロンプト本文など、ほかのキーを書く経路は無い（MUST NOT）。書くときは、GitHub のベースブランチの先頭から読み直した WORKFLOW.md の `routes.<kind>` の範囲だけを置き換え、コメント・キーの順・ほかの値・本文は 1 バイトも変えない（YAML の組み直しが要る形、たとえば flow 形式の `routes`、のときだけ、コメントの位置が動くことがある）。書いたあとに、`routes.<kind>` 以外が読み込みの結果で同じかを確かめ、違えば書かずに止める。ファイルが無い repo には、`routes` だけの front matter を持つファイルを作る（ほかの設定は既定のまま）

## 6. チケットのライフサイクル

### 6.1 ラベル

GitHub Issue には open / closed しかないので、ステージはラベルで表す。

| ラベル                | 意味                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| `twin`                | 分身が扱うチケット。これが無い Issue は扱わない                                                        |
| `twin:problem`        | ① 課題の深掘り中                                                                                       |
| `twin:solutions`      | ② 解決策の検討中                                                                                       |
| `twin:selection`      | ③ 選択（AI レビュー）中                                                                                |
| `twin:implementation` | ④ 実装中                                                                                               |
| `twin:review`         | ⑤ レビュー中                                                                                           |
| `twin:report`         | ⑥ 結果共有中                                                                                           |
| `twin:kind/<kind>`    | 種類（definitions.yaml の `id`。既定は `feature` / `bug` / `docs` / `investigation`）。同時に 1 つだけ |
| `twin:done`           | 完了。PR をマージした、または本人が「マージしないで終える」と答えた                                    |
| `twin:needs-human`    | エスカレーション中。他のステージラベルと併用する                                                       |
| `twin:wontdo`         | 「やらない」と結論した（本人の確認後）                                                                 |

- ステージラベルは同時に 1 つだけ付けなければならない（MUST）
- 種類のラベルも同時に 1 つだけ。本人やアプリが付けてよく、付いていれば振り分け（7.2）は行わない。route は、これからだけ決める（一覧は種類のラベルだけで route を求められるので、コメントを読まない）
- ラベルが無ければ、コアは初回に作成する

### 6.2 遷移

```
problem → solutions → selection → implementation → review → report → done
              ▲            │             │             │
              └────────────┘             │             │   レビュアーが選択の見直しを求めた
              ▲                          │             │
              └──────────────────────────┘             │   実装中に前提が崩れた
                                         ▲             │
                                         └─────────────┘   レビューで修正が必要
problem ← （どのステージからでも）本人が「課題がずれている」と指摘した
```

- 上の図は feature の route。ほかの種類は、route に無いステージを飛ばして同じ向きに進む（`nextStage(stage, route)`）。route に無いステージにいるとき（種類を変えたあとなど）は、順序で後ろの最初の route のステージへ移す
- 戻り先（`back_to`、レビュアーの `reselect`・`revise`）が今の route に無いときは、種類を広げる。広げ先は、そのステージを含む、コードを変える種類（`changes` が `none` でないもの）のうち、最小の route の種類（既定では `docs` → `bug` → `feature` の順。`changes: none` の種類からは、いちばん長い route）。例: 記載の修正のレビュアーが `reselect` なら `feature`、課題に戻る必要が出たら `bug`。種類のラベルを入れ替え、広げたことを Issue に 1 行コメントする（印は `twin:route`）
- `back` に `back_to` が無く、既定の戻り先が今のステージと同じになるときは、同じステージを繰り返さない。route に problem が無ければ、problem を含む最小の種類へ広げて戻る（記載の修正 → バグ）。広げても戻れなければ本人に聞く（理由 `no_route`）
- 戻り先を含む種類が（上書きした route に）1 つも無いときは、手順に無いステージへ置いて黙って先へ進めず、本人に聞く（理由 `no_route`）
- 調査が、実装を含む種類へ広がる戻りを求めたときは、黙って広げず本人に聞く（理由 `investigation_widen`。「機能として進める（推奨）」と「報告だけで終える」）。広げてよいのは、アプリで「機能として進める」を選んだ記録があり、その答えのあとに種類を広げたことを示す `twin:route` のコメントがまだ無いときだけ（広げるとコミット、push、PR が許される。Issue に直接書いた返信は、本人の名前で分身も書けるので使わない。1 つの答えで広げるのは 1 回で、広げたあとに種類が調査へ戻されたら、次の戻りはまた聞く）。「報告だけで終える」を選んだときは、種類を調査のまま結果共有へ進み、同じ確認を出し直さない（結果共有のリードが実装に戻りたいと言っても、聞き直さず、報告を完了する。この答えは Issue に直接書いた返信でも読む。広げない側の効果なので）。選択肢ではない返信は、広げず、次の実行で戻りを求められたらまた聞く
- ステージを進めるときは、そのステージの成果を Issue にコメントしてからラベルを変えなければならない（MUST）
- 戻るときは、戻る理由をコメントしなければならない（MUST）

### 6.3 各ステージの成果

| ステージ       | Issue に書くもの                                                                                                                                      |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| problem        | ゴール（本人が望む状態を 1 文）と最小の変更（やらないことを含む）、調べたこと、想定した使う人と場面、課題の仮説（複数）と検証結果、特定した本当の課題 |
| solutions      | 解決策の候補（複数）、それぞれの調査・試作の結果、比較                                                                                                |
| selection      | 選んだ解と理由（判断コメント）、AI レビュアーの判定                                                                                                   |
| implementation | 作業ブランチ、主な変更、試作との差分、詰まった点                                                                                                      |
| review         | AI レビュアーの指摘と対応、テスト結果、動作確認の結果                                                                                                 |
| report         | 何をしたか、課題がどう解けたか、動作の見方、PR、残った課題                                                                                            |

- ① の出力は `goal` と `smallest_change` を必須とする（MUST）。コメントの本文に見出し `#### ゴール` / `#### 最小の変更（やらないことを含む）` / `#### 成果` で書き、再開のときはこのコメントから読み戻す。印の属性には長い文を入れられないため
- ② 以降のすべてのステージのプロンプトと、レビュアーのプロンプトの先頭に、この 2 つを入れる。⑤ の reviewer は、差分が `smallest_change` を超え、理由が成果に無ければ `revise` にする（MUST）
- 作業中に気づいた別件は、成果の「別件として気づいたこと」に 1 行で書く。その場では直さない
- ステージの出力（JSON）の任意の項目 `permission_requests`（最大 1 件、各 `command`＝実行したい Bash コマンドそのもの、`purpose`、`without`）は、本人の確認が要る種類の操作がそのステージの成果に要るとき、試す前に許可を求めるためのもの（9.3.1）。成果がその操作に頼らないときは書かない。読むときは外から来るデータとして扱う（`core/permission-requests.ts` の `parsePermissionRequests`: 形の崩れた項目は捨てる、同じコマンドは 1 件、2 件目以降は読まずに無視し、無視したことをステージのコメントに残して、分身には次の実行で伝える、文章は 1 行にして秘密と記法を無害化する）

## 7. オーケストレーション

### 7.1 実行モード

| モード                                  | 動き                                              | MVP  |
| --------------------------------------- | ------------------------------------------------- | ---- |
| `twin run <ticket>`                     | 指定したチケットを、止まるところまで進める        | ○    |
| `twin new "<課題>" --repo <owner/repo>` | Issue を作って `twin run` する                    | ○    |
| `twin run --all`                        | `twin` ラベルの付いた進行中のチケットを順に進める | ○    |
| `twin daemon`                           | 常駐し、Symphony と同じく定期的にポーリングする   | 後で |

「止まるところ」は次のどれか: `twin:done` に達した / エスカレーションした / 失敗してリトライ上限に達した / 予算の上限に達した。

### 7.2 1 回の実行の流れ

1. チケットを Issue から読み、ステージと種類（route）を求める
   1a. 種類のラベルも `twin:stage` のコメントも無ければ、先に振り分ける（9.1 の triage）。結果は種類のラベル、route の最初のステージのラベル、`twin:triage kind=<kind>` の印のコメント 1 つ（種類、理由、省くステージ、ゴールと最小の変更。見出しは ① と同じ）。route が problem から始まれば ① が動き、ゴールと最小の変更を磨き直してよい（後のコメントが勝つ）。種類のラベルが既にあれば振り分けない。振り分けのコメントが既にあり種類のラベルだけが無いとき（ラベルの書き込みが落ちたあと）は、AI を動かさず、印の種類を付け直して続ける。導入前のチケット（種類なし、ステージのコメントあり）は振り分けず、機能の route で続ける
2. 未回収のフィードバックを回収する（12.3）
3. ワークスペースを用意する（8 章）。`hooks` を実行する（`after_create` は作った直後だけ。ベースより先のコミットが無いときはサンドボックスの外、あるときは中。`before_run` は毎回、サンドボックスの中。verify のチェックアウトの `after_create` も中。8.2）
4. WORKFLOW.md のプロンプトに ticket、stage、profile、関連する過去のフィードバックを埋め込む
5. Agent Runner でステージを進める（9 章）
6. ステージの成果を Issue に書き、AI レビューやエスカレーションの判定をする（10、11 章）
7. 次のステージがあり、止まる条件に当たらなければ 4 に戻る

### 7.3 並行数とリトライ

- MVP の並行数は 1（同時に 1 チケット）
- リトライと照合は Symphony SPEC 8.4、8.5 に従う
- エスカレーション中のチケットは、本人の返答があるまで実行対象から外す。他のチケットは進めてよい（R-15）

### 7.4 任せ方（autonomy）

どこまで本人を待たずに進めるかを `config.yaml` の `autonomy` で決める（[last-blackhole/factory](https://github.com/last-blackhole/factory) の ADR 0033 を参考にした）。

| 任せ方               | 本人を待たずにやること                            | 本人に聞くこと                                         |
| -------------------- | ------------------------------------------------- | ------------------------------------------------------ |
| `assist`             | ブランチの中の作業（PR は出さず、マージもしない） | エージェントが PR を出そうとしたとき（ガードが止める） |
| `supervised`（既定） | PR を出すまで（draft）                            | マージ（毎回）                                         |
| `dark`               | マージまで（7.7 で人は要らないと決まれば）        | 人が見るべきと決まったとき（7.7）、マージできないとき  |

- マージするのは分身の本体（orchestrator）だけでなければならない（MUST）。エージェントの `gh pr merge`、マージの API、`gh pr ready` は、任せ方に関わらず、`escalation.always` の設定にも関わらず止める
- どの任せ方でも、ベースブランチへの直接の push、デプロイ、課金、データの削除、外部への送信は止めてエスカレーションしなければならない（MUST）。ただし、止めるのは、そのリポジトリの WORKFLOW.md の `escalation.always` に載せた種類だけで（外した種類は聞かない）、操作はコマンドの名前と形で見分ける。完全な防御ではなく、たとえば `firebase deploy`、`aws s3 rm --recursive`、`rm -rf ./data`、`python -c "requests.post(...)"` は止めない（`core/guard.ts` の冒頭）。画面（「手順と任せ方」）もそう言う
- `assist` の実行は、PR を作らず、マージの確認も出さず、「完了しました（PR が無いので、マージはしていません）」で終わる。聞かれるのは、エージェントが `gh pr create` などで PR を出そうとしてガードが止めたときだけ。この文は `test/autonomy-behavior.test.ts` が、任せ方ごとの実行で確かめる

#### 7.4.1 PR をプログラムが作る

PR を作ることを、エージェントの道具の成否（サンドボックス、ガードの判定、ネットワーク）に頼らせない。`core/pull-request.ts` の `ensurePullRequest` が、次の手順で PR があることを確かめ、無ければ draft で作る（`assist` では勝手に作らない。本人が「PR を作って続ける」を押したときだけ作る）。

1. 作業ブランチ（`twin/<repo>-<number>`）を head にした PR を、状態を問わず GitHub から探す（`GET pulls?head=<owner>:<branch>&state=all`。head のブランチと repo が一致するものだけ数える。base は問わない）。open の PR があれば何もしない（エージェントが作った PR も、これまでどおり使う）。マージ済みの PR があれば、終わったものなので作らない。マージされずに閉じた PR があれば、本人が断ったものなので、新しい PR は作らず、理由 `pr_closed` の確認（選択肢は「PR を再オープンした」と「方針を書いて指示する」だけ）で止める。「PR を再オープンした」と答えたときは、直前の実装が `advance` で終わっていれば、エージェントを動かさず、PR を確かめる手順だけをやり直して続きから進む（再オープンしていなければ、また聞く）。「方針を書いて指示する」を選んだときだけ、実装をやり直し（実装の最初では、閉じた PR を聞き直さない）、やり直しのあとで、PR がまだ閉じていればまた聞く。「再オープンした」や選択肢ではない返信では、PR の今の状態を見て、閉じたままならすぐ聞き直す（実装は動かさない）作るのは、この作業ブランチの PR が、どの状態でも無いときだけ
2. 無ければ、GitHub にある作業ブランチがベースより先にあるかを確かめる（`GET branches/<branch>`、`GET compare/<base>...<branch>` の `ahead_by`。ローカルの git は見ない）。ブランチが無い、先のコミットが無いときは作らない（今までの「変更なし」の扱いのまま）
3. `POST pulls` で draft の PR を作る。`head` は作業ブランチ（owner を付けない同じ repo のブランチ。fork も別の repo も指さない）、`base` は設定のベースブランチ。どちらも、エージェントの出力からは決めない。`title` は `pull_request.title`（無ければ「種類の type: Issue の題」）、`body` は `pull_request.body`（無ければ短い既定の文）を 9.1.2 の無害化に通したもの、そのあとに本体が書く `Closes #<番号>` を 1 行（エージェントが書いた閉じる語は、無害化で参照から離れて、閉じる語として働かない）と、分身の署名、末尾の見えない印（`<!-- twin:pr hash=… -->`。タイトルと、印より前の本文の SHA-256 の先頭 16 文字。本人が PR を編集した（タイトルか本文を変えた）かを見分けるのに使う）
4. 失敗したら、少し待って 1 回やり直す。作る呼び出しが失敗しても、直後に open の PR ができていれば（同時に別の経路が作った）成功として扱う。2 回とも失敗したら、理由 `pr_failed` の確認（GitHub のエラーを平易な言葉で書き、選択肢は「もう一度試す（推奨）」と「方針を書いて指示する」だけ。本人が PR を手で作る案は出さない）で止める。アプリで「もう一度試す」と答えた記録があり、直前の実装が `advance` で終わっていれば、エージェントを動かさず、PR を作る手順だけをやり直して続きから進む（Issue に直接書いた返信は、本人の名前で分身も書けるので、再試行には使わない）。それ以外の返信（「方針を書いて指示する」を含む）では、実装の最初に PR を作らず、分身が返信を受け取って実装をやり直したあとの PR の確認で作る

**身元。** 分身用の GitHub App（8.2）が設定され、秘密鍵があれば、まずその身元（トークンは Pull requests の書き込みを持つ。PR の作者は `<app>[bot]`）で作る。本人の身元で作った PR は、本人が自分の PR を承認できない設定のリポジトリで、マージの確認に困るため。トークンを作れない、または App に PR を作る権限が無い（401、403、404）ときは、本人の gh の身元で作り、その理由を実行の記録に残す（作るのは draft の PR だけで、マージ、ready、ブランチの更新ではないので、ruleset が守るものには触れない）。内容を断られた（422 など）ときは、身元を変えても同じなので、失敗として扱う。App が無ければ、本人の gh で作る。どの身元で作ったかは、実行の記録に 1 行残す。

**いつ動くか。** (1) 実装のステージが `advance` で終わったあと、AI レビューの前。(2) レビューと結果共有の最初。(3) 実装を前に 1 回動かしたことがあるチケットの、実装の最初（本人の返答や再実行で再開した古い状態のチケット。PR を作れないまま止まったものはここで PR ができて進む）。

**実装の提案の反映。** 再実行では、PR を実装の前に既定の文で作るので、エージェントの `pull_request`（title、body）は、その PR には使われない。実装のステージが `advance` で終わったあと、すでにある PR が、プログラムが書いたまま（印があり、ハッシュがいまのタイトルと本文に合う）のときだけ、題と本文を提案の文（9.1.2 の無害化を通し、`Closes #<番号>` は 1 行のまま、印も書き直す）に `PATCH pulls/<番号>` で更新する。本人が編集した PR、エージェントが自分で作った PR（印が無い）、閉じた PR は、書き換えない（実行の記録に残す）。そのステージで作ったばかりの PR は、最初から提案の文で作っているので更新しない。

**ガードの止めた操作。** エージェントの `gh pr create` を止める判定（`open_pr`、`assist` のみ）は変えない。止めたときは、ブランチが push 済みでも、ほかの止めた操作と同じように本人に聞く（理由 `open_pr`）。止めた操作を相談から外して、アプリが代わりに PR を作ることはしない。

**承認は PR の番号に結びつく。** AI レビュー（⑤）の承認の記録（`state/approvals.jsonl`）には、承認したときの open の PR の番号（`pr`）を残す。着地（7.7）は、記録の `pr` が、いまマージしようとしている PR の番号と同じときだけ、その承認を使う（マージ済みの PR の印を書き直すときも同じ）。閉じた PR の承認が、同じコミットの別の PR に移ることは無い。`pr` が無い記録（承認のときに PR が無かった。`assist` は、承認のあとに PR を出す）は、`assist` でだけ使う。`assist` 以外は承認のときに PR があるので、`pr` が無い記録は使わず、本人に聞く。`assist` で `pr` が無い記録は、番号では絞れない（既知の穴。PR のコミットとの突き合わせだけで守る）。承認のときに PR の番号を読めなかったときは、`pr` が無いまま記録し、実行の記録にエラーを残す。

**「PR を作って続ける」。** 次をすべて満たすときだけ、ダイヤの右の面と、ホームの相談のカードに、ボタン 1 つを出す（`getTicket` の `canOpenPullRequest`）: 実装の段階で本人の返答待ち（本人の Issue、open）、この作業ブランチの PR が（閉じたもの、マージ済みも含めて）無い、GitHub の作業ブランチがベースより先にある、いまの確認の種類が、PR を作ることで答えになりうるもの。確認の種類は、確認の文面ではなく、分身の本体が相談と一緒に残した記録（`state/consultations.jsonl` の `reason`）から決める（`recoverOffer`）。

- `pr_failed`（PR を作れなかった）、`open_pr`（ガードが PR の作成を止めた。相談の記録の `kinds` が `open_pr` だけのとき。外部への送信なども一緒に止めた相談には出さない）: PR を作ることが答えなので、「PR を作って続ける」を出す（`answer`）
- `agent`（分身が自分で書いた確認）: 何を聞いているかは文面でしか分からず、プログラムには読めない。ブランチが先で PR が無いという事実と、種類が `agent` であることを条件に、答えの代わりのボタンとして、控えめな見た目で「この相談には答えず、PR を作って先へ進める」と出す（`replaces`）。押すと、その相談は答えたことになる
- それ以外（マージの確認、作業用のコピーが汚れているという確認、許可の依頼、上限の確認など）は出さない。止めた操作の記録（許可の申し出、`state/denials.jsonl`）か、許可を求めた操作の記録（`requested`）がある確認も、種類によらず出さない（PR を作ると申し出が消えるため）。確認の記録が無い（古い確認、別の Mac で出した確認）ときも出さない

RPC `openPullRequestAndContinue(id)` は、チケットの id だけを受け取り、上の条件と PR の有無をすべて GitHub と記録から確かめ直し、上の手順で PR を作り、作れたら、PR を知らせる返答（`PR #N を作成しました…`）を本人のコメントとして書いて、実行を再開する（`answerTicket` と同じ経路）。実行の枠（同時に 1 つ）は、確かめる前に取り、PR を作る間も持つ（二重に押しても、別の実行と交ざらない）。作れたら枠を空け、そのまま `answerTicket` が枠を取り直す。PR がすでにある（閉じたもの、マージ済みを含む）、ブランチが無い・先でない、状態や段階や相談の種類が違うときは、何も書かずに断る。

### 7.5 再起動と復元

Symphony と同じく、専用のデータベースを持たない。状態は GitHub Issue（ステージ、判断、エスカレーション）、ワークスペース（hop）、TWIN_HOME から復元する。`state/` は消えてもよい。

再実行のとき、済んだステージをやり直さない。lead を動かす前に、Issue のコメント（古い順）が次をすべて満たすなら、lead を動かさずに続きから進める（MUST）。

- 本人（gh のログインユーザー）が書いた分身のステージの印のうち、最後のものが、今のステージのもので `outcome=advance`
- その印より後に、本人の返信、エスカレーション、そのゲートの承認でないレビュー（`verdict` が `approve` 以外）が無い

別のステージの印が後にあれば最後の印が今のステージでなくなるので、レビューで戻された後などは lead をやり直す。当てはまるときの続きは、③ と ⑤ では AI レビュー（その印より後にこのゲートの承認が既にあれば、レビューも飛ばしてラベルを進める）、それ以外ではラベルを進めることである。

AI レビューの上限（`review.max_rounds`、10.3）に達してエスカレーション（`disagreement`）した後は、本人がその確認の選択肢（「方針を指示する（返信に書く）」を含む）を選んだ返信より後のレビューコメントだけを数える。数え直さないと、返信で再開しても同じエスカレーションがすぐ再発する。選択肢を選ばない返信や関係のないコメントでは数え直さない（上限が何度でも使えてしまうため）。人に回したレビュー（`verdict=escalate`）は、その相談が人の判断なので数えない。

### 7.6 ホームに出すチケット

一覧には、`twin` ラベルの付いた open の Issue に加えて、直近 14 日に更新された closed の Issue を出す。closed の Issue は `done` として扱う（PR のマージ（`Closes #N`）で閉じたものが、ホームの「完了」から消えないようにする）。

### 7.7 着地（マージ）

route が implementation を含む種類は、結果共有（report）のあと、done にする前に着地の手順を通る（ステージ ID は増やさない）。PR は、チケットと同じ repo の、作業ブランチを head にした PR（`listPullRequests`）。開いている PR が無ければマージせず done にし（マージ済みならそのこと、無ければ「PR が無いので、マージはしていません」を記録する）、2 件以上あれば本人に聞く。調査と、implementation の無い route は通らない。

**承認を、コミットに固定する。** ⑤ のレビュアーを動かす前に、作業用コピーの HEAD（`git rev-parse HEAD`）を記録し、レビューコメントの印に `head=<sha>` として書く。結果共有は要約だけを書く役なので、delivery を止めて動かす（コミットと push をさせない）。承認は、この sha に対してだけ有効。

**人が見るべきか。** 実装役ではなく、次の 2 つで決める。どちらかが「要る」なら、人が見る。

1. AI レビュアーの判定（10.1）: ⑤ の `approve` は `human_review`（`not_needed` / `needed`）、`human_review_reason`（1 文）、`look_at`（`{file, lines?, why}` の配列。`needed` なら 1 件以上）を必須とする（MUST）。`needed` にするのは、利用者が頼る振る舞いをテストで確かめきれない形で変えるとき、セキュリティ・認証・権限・お金・データの削除・migration に触れるとき、分身自身の決まりを変えるとき、大事なことを確かめられなかったとき。ドキュメント、テスト、テストで十分に確かめられた小さな変更は `not_needed`。形が崩れていれば、レビュアーの失敗として扱う
2. コードの下限 `humanReviewFloor(diffStat, paths, workflow)`: **GitHub が数えた値**から決める。ローカルの git の参照は、エージェントが書き換えられるので使わない。大きさは `GET pulls/{n}` の `additions + deletions`（行数）と `changed_files`（ファイル数）、パスは `GET pulls/{n}/files`（`per_page=100` で最後まで。改名は `previous_filename` も）。行数が `merge.max_lines`（既定 200）、ファイル数が `merge.max_files`（既定 10）を超える、または変えたパスが `merge.sensitive_paths` に当たる。パスは大文字小文字を区別せずに当てる。`max_lines` と `max_files` は有限の正の数だけ（`.nan`、0、負の数は既定に戻す）。レビュアーが `not_needed` でも、これが当たれば人が見る。設定は、ほかの設定と同じくベースブランチの WORKFLOW.md から読む

`merge.sensitive_paths` の既定: `src/core/guard.ts`、`src/core/landing.ts`、`src/core/orchestrator.ts`、`src/core/prompts.ts`、`src/core/workflow.ts`、`src/core/agent.ts`、`src/core/tracker.ts`、`src/core/workspace-checks.ts`、`src/core/workspace.ts`、`src/core/env.ts`、`src/core/home.ts`、`src/core/service.ts`、`src/core/redact.ts`、`src/main.ts`、`src/main/**`、`src/preload.ts`、`CLAUDE.md`、`AGENTS.md`、`**/.claude/**`、`.mcp.json`、`.gitmodules`、`.gitattributes`、`WORKFLOW.md`、`mise.toml`、`.mise.toml`、`**/mise.toml`、`tsconfig*.json`、`vitest.config.*`、`vite*.config.*`、`forge.config.*`、`package.json`、`**/package.json`、`pnpm-lock.yaml`、`package-lock.json`、`yarn.lock`、`bun.lock*`、`**/*.lock`、`pnpm-workspace.yaml`、`.npmrc`、`.env*`、`**/.env*`、`.github/**`、`.husky/**`、`lefthook.yml`、`**/*secret*`、`**/migrations/**`。WORKFLOW.md の `merge.sensitive_paths` は、これに**足す**（置き換えて既定の守りを外すことはできない）。

**承認を、記録と突き合わせる。** コメントの印は本人の gh アカウントで書かれるので、エージェントが偽造できるかもしれない（ガードは Issue・PR へのコメントの書き込みを止めるが、それに頼らない）。分身の本体は、レビューのコメントを書くたびに、`state/approvals.jsonl`（TWIN_HOME、0600）へ `{ticket, commentId, gate, verdict, head, human_review}` を 1 行足す。着地は、承認のコメントの id が記録にあり、印（gate、verdict、head、human_review）が記録と一致するものだけを承認として読む。記録に無い、または食い違う印は無いものとして扱い、ログに残す。記録のファイルが無い（別の端末、状態の消去）ときは、承認を確かめられないので、マージせず本人に聞く（理由 `merge_head`）。

**確認と答えも、記録と突き合わせる。** 確認（`twin:escalation`）の印も、本人の gh アカウントで誰でも書ける。マージの確認を、本人が答えたものとして読む材料にするため、次の 2 つの記録を TWIN_HOME（0600）に残す。記録のファイルが無いときは「記録なし」として扱い、許可には読まない（もう一度聞く）。

- `state/consultations.jsonl`: 分身の本体が確認のコメントを書くたびに `{ticket, commentId, reason, head?, labels}` を 1 行足す（理由を問わず、すべての確認）。`labels` は、書いたコメントを読み戻した選択肢の文面（順番どおり）で、打った文での返答（11.3）が、コメントが書き換えられていないかを確かめるのに使う（古い記録には無い）。着地は、`merge` / `merge_head` / `merge_blocked` の確認のうち、コメントの id が記録にあり、理由と `head` が印と一致するものだけを確認として読む。記録に無い確認の印は無視してログに残し、着地は最初からやり直して、自分で確認を出す
- `state/answers.jsonl`: `TwinService.answerTicket`（アプリからの返答）が足す。コメントの id は投稿のあとでしか分からないので、投稿の**前**に途中の記録 `{ticket, pendingId, text, at, consultationCommentId?}` を書き、投稿の**あと**に `{ticket, commentId, consultationCommentId?, pendingId}` を書く。`text` は、Issue に書かれる文面（秘密を伏せたあと）。マージの確認では、本人の最後の返信の id がこの記録にあり、その確認への返答になっているときだけ「マージする」と読む。投稿の途中で落ちて id の記録が無いときのため、`pendingId` に id の記録が無い途中の記録と、確認の id と文面が同じで、`at` から 10 分以内（時計のずれの分、2 分前まで）に書かれた最後の返信も、アプリの答えと読む。`answerTicket` は、画面が見せていた確認のコメントの id（`consultationId`）を受け取り、それが Issue の最新の確認でなければ、何も書かずに断る
- GitHub に直接書かれた「マージする」は、マージの許可としては読まない。かといって、実装に戻して費用をかけることもしない。エージェントを動かさず、同じコミットのマージの確認（理由 `merge`、見出し「マージするなら、アプリで答え直してください」）を 1 回だけ出す。出したあとは needs-human で待つので、本人が何も書かなければ繰り返さない。マージ以外の返答（直してほしい点、終える）は、GitHub に直接書いたものも読む

**レビュアーを動かす前の確認。** ⑤ のレビュアーは `git diff origin/<base>...HEAD` を見る。動かす前に、(a) `git status --porcelain --untracked-files=all` が空であること（何も無視しない。空でなければ、未コミットのパスを書いて実装に戻す。実装に戻して片付けさせるのは 1 回の実行につき 1 回だけで、2 回目は本人に聞く（理由 `review_blocked`、「分身に片付けさせる（もう一度）」「自分で片付けてから続ける」「方針を書く」）。レビューのステージのリードには、コミットしていないファイルを残さないよう伝える）、(b) 開いている PR があれば、作業用コピーの HEAD が PR の head と同じ（違えば、push していないコミットがあるかもしれないので、実装に戻して 1 回だけ push させ、続けて違えば本人に聞く）、(c) `git rev-parse origin/<base>` が GitHub の `GET branches/<base>` の sha と同じ、を確かめる。(c) が違えば `git fetch origin <base>` を 1 回して確かめ直し、まだ違えば、レビューせず本人に聞く（理由 `review_blocked`）。

**確かめる。** `merge.verify` は PR 自身のコードを動かすので、サンドボックスの中で動かす（8.2 の「hooks と verify のサンドボックス」）。安い確認を先に済ませる。順序は、(1) 前提（base、head、作業用コピーのずれ、未コミットの変更、`mergeable`）、(2) GitHub のチェック（下）、(3) 変更の大きさと触れたパス、(4) マージすると決まったとき（本人が「マージする」と答えた、または `dark` で人が要らないと決まった）だけ、`merge.verify`。`assist` と `supervised` では、本人に聞くあいだは動かさない（確認の背景に「答えたあとに動かします」と書く）。`dark` で人が見るべきと決まったときも同じ。動かすときは、承認した sha を `git worktree add --detach <TWIN_HOME>/state/verify/<ランダム> <sha>` でチェックアウトしたきれいな場所（一時ディレクトリは、サンドボックスのエージェントが書けるので使わない）で動かし（作業用コピーでは動かさない。`hooks.after_create` があれば先にその場所で、`merge.verify` と同じ一時ディレクトリを共有して、同じサンドボックスの中で動かす。失敗したときは、どちらかを出力に書く）、終わったら `git worktree remove` で片付ける。終了コード 0 を要る（出力の終わりをログに残す）。失敗したら、マージせず、出力の終わりを添えて本人に聞く（`merge_blocked`）。通ったコミットは `state/verified.jsonl`（`{ticket, head, verify}`）に残し、3 つとも合うときだけ、依存の入れ直しからやり直さない（確認コマンドが変わった、別のチケット、別のコミットなら動かし直す。失敗は残さない）。このチェックアウトは、ローカルのオブジェクト置き場（エージェントが書ける）から作る。verify が GitHub からコミットを取って専用の置き場で動かすまで、verify と AI レビュアーが見るのは GitHub のものではなく、ローカルのオブジェクトである（既知の穴。「マージまで任せる」を勧められない理由の 1 つ）。チェックは、`gh pr ready` の**あと**に読む（draft の PR は CI が飛ばされがちなので）: check-runs と従来の commit status（`GET commits/{sha}/status`。状態が 1 件も無いときの `pending` は未完了と読まない）をあわせ、失敗が 1 つでもあれば failing、未完了があれば pending。check-runs の `skipped` と `neutral` は確かめた証拠に数えないが、「チェックがあった」ことには数える。ready にする前に、その head の check-runs か commit status が 1 件でもあった（skipped と neutral を含む）か、ready のあとに現れたのに、ready のあとの結果が「無い」なら、ready のあとのチェックがまだ走り出していないかもしれないので pending と同じに待つ（`merge.verify` があっても、それだけではマージしない）。check-runs も commit status も、ready の前にも後にも 1 件も無い repo だけが「無い」。failing ならマージせず本人に聞く（`merge_blocked`）。pending なら、この実行ではマージせず、聞かずに「CI の結果を待っています」と記録して止まる（実行の結果は `waiting_ci`。本人の返答待ち `waiting` とは別）。次の実行が同じ着地を最初から評価する。アプリを開いているあいだは、画面の 60 秒ごとの読み直しが、`waiting_ci` で止まったチケットを 2 分あけて自動で実行し直し、30 分たっても終わらなければ止めて「CI が終わりません。確認してください」と出す（ホームの進行中の行と「ここまでの流れ」には「CI の結果待ち」と出し、判断待ちの印は付けない）。チェックが 1 件も無く `merge.verify` も無いときは確かめる手段が無いので、人が見る。

**前提。** どれかが崩れていれば、マージせず本人に聞く。(a) PR の base（`GET pulls/{n}` の `base.ref`）が設定のベースブランチと同じ（違えば `merge_blocked`: 「マージ先が違う」）。(b) PR の head が承認した sha と同じ（違えば理由 `merge_head`: 「もう一度レビューさせる（推奨）」「そのまま確認する」）。作業用コピーの HEAD も同じで、`git status --porcelain --untracked-files=all` が空。(c) `mergeable` が true。(d) 確認コマンドの成功とチェックの状態。(a)(c)(d) と、作業用コピーのずれ・未コミットの変更、PR が複数のときは理由 `merge_blocked`（「直してほしい点を書く」「マージしないで終える」）。PR は、作業ブランチを head にし、head のリポジトリが同じものだけを数える（`listPullRequests` は応答を head で絞り直す）。

**着地。** `dark` で、レビュアーが `not_needed`、下限も通り、前提が揃い、確かめる手段があるときは、分身の本体が (1) draft なら `gh pr ready <n> --repo <repo>`、(2) `PUT repos/{repo}/pulls/{n}/merge`（`merge_method: squash`、`sha: <承認した sha>`。head が動いていれば GitHub が断る）、(3) `GET pulls/{n}` で `merged=true` を確かめる、(4) 印 `twin:merged pr=<n> sha=<sha>` のコメントに、何をマージしたか・なぜ人が要らなかったかを書く、(5) `done` にする、(6) `hop rm <branch>` で作業用コピーを片付ける（失敗してもマージは済んでいるので、ログに残して続ける）。

マージのあとで実行が落ちても、次の実行の最初に、Issue が閉じている（または report で止まっている）チケットの PR がマージ済みで、`twin:merged` が無ければ、分身のマージだと言えるときだけ印を書き、`done` にし、作業用コピーを片付ける。言えるのは、マージ済みの PR の base が設定のベースブランチで、head のブランチがチケットの作業ブランチで、その head の sha について、承認の記録、またはアプリで「マージする」と答えた確認の記録があるとき。そうでなければ（人が別の場所でマージした PR など）、何も書かず、見たことをログに残し、印を付けずに `done` にする。印があれば何もしない（べき等）。

それ以外（`assist` と `supervised`、人が見るべきとき）は、`assist` 以外なら PR を ready にして、本人に聞く（理由 `merge`）。見出しは「PR #n をマージしてよいか」、背景に人が見るべき理由、見てほしいもの（`look_at` の file・lines・why と下限の理由。リンクは PR の files 画面）、選択肢は「マージする」「直してほしい点を書く」「マージしないで終える」。「マージする」を勧めるのは、レビュアーが `not_needed` で、下限も通り、確かめる手段があるときだけ。確認の印には、見せた head を `head=<sha>` で残す。

**答えを受けたとき。** 読むのは、確認より後の本人の**最後の返答 1 件だけ**（あとから取り消せる）。1 行目が、アプリが送る「`<番号>. <選択肢の名前>`」と完全に同じか、番号だけのときに限り、その選択肢と読む。「1 は不安なので…」「マージするのは来週まで」のように、先頭が合うだけの文は選択肢と読まない。「マージする」は、この読み方に当たり、かつ 1 行目のほかに何も書かれていないときだけ（補足が付いていたら、取り返せないので、補足を持って「直してほしい点を書く」として扱う）。そのうえで、同じ着地の手順をもう一度通し（head と確認を確かめ直し）、確認が見せた sha にマージする。「直してほしい点を書く」は、書かれた文を持って実装に戻る。「マージしないで終える」は、マージせず done にする（PR は開いたまま）。どれにも当たらない文は「直してほしい点」として扱い、ログに残す（安全な読み方）。`merge_head` では「もう一度レビューさせる」は ⑤ に戻り、「そのまま確認する」は、今の head を見せて `merge` の確認を出す。当たらない文は再レビュー。結果共有はやり直さない。

**ガード（8.2）。** マージ、`ready`、PR の base の付け替え（`gh pr edit --base`）、`gh api` の `merge` / `merges`、ブランチの参照の書き込み、GraphQL の `mergePullRequest` / `markPullRequestReadyForReview` / `enablePullRequestAutoMerge` / `updatePullRequest`、`hub` のマージ・PR の作成・書き込みの API は、どの任せ方でも、`escalation.always` を外しても、エージェントには止める。Issue と PR のコメントの書き込み・編集・削除（`gh issue comment`、`gh pr comment`、`gh pr review`、`gh api` の書き込み、GraphQL の mutation）も止める（分身の印の偽造を防ぐ）。`git update-ref`、`git config remote.*`、`git remote add|set-url` も止める（レビュアーの差分の基準を書き換えさせない）。判定の前に、引用符・バックスラッシュと、gh の全体の指定（`-R`、`--repo`、`--hostname`）、git の全体の指定を取り除く。

**何が保証され、何が保証されないか。** 上のガードは、シェルのコマンドの**文字列**を見て、よくある書き方を止めるだけで、完全ではない（書き方を変えれば抜けられるかもしれない）。文字列の規則に頼らずに成り立つ保証は次の 6 つ。

1. マージの許可は、アプリから送って記録された返答だけが持つ（`answers.jsonl`。GitHub に直接書かれた返信は許可に読まない）
2. 確認と承認は、分身の本体が書いて記録したものだけを読む（`consultations.jsonl`、`approvals.jsonl`。記録の無い印は無視する）
3. エージェントのシェルは OS のサンドボックスの中で動き、書けるのは、作業用のコピー、一時ディレクトリ、worktree のコミットに要る git の場所（8.2 の一覧）だけ。TWIN_HOME、共有のパッケージキャッシュ、root clone の `.git/config` と `hooks` などには書けない。TWIN_HOME と本人の資格情報の置き場は、シェルからも、読む道具（Read / Grep / Glob / LS）からも読めない（`filesystem.denyRead` と、ガードの読み取りの拒否）
4. 分身の本体の git は、すべて 8.3 の経路を通る（行き先を、エージェントが書けない情報から決め、設定が動かすプログラムを無効にする）。hooks、routes、`merge.verify` は GitHub のベースブランチから読む
5. マージは、承認した sha を指定して行う（head が動いていれば GitHub が断る）
6. Issue のコメントは、gh のトークンと API キーの値、既知の形の秘密を伏せてから送る

保証**されない**こと:

- エージェントは、本人の gh トークン（`GH_TOKEN`。サンドボックスの中の gh が、キーチェーンを読めないため環境変数で渡す。App の身元のときは App のトークン、8.2）を持つ。twin は許可するホストの一覧を設けないので、本人のアカウントにできることは、ネットワーク越しにすべてできる。文字列の規則が止めるのは、よくある書き方だけ
- `supervised`（既定）が守るのは、エージェントの**間違い**であって、悪意あるエージェントではない
- Write / Edit などのファイルの道具は、サンドボックスの外。ガードが、作業用のコピーの中（リンクをたどった先で判定）に限り、`.git`、`.gitmodules`、`.claude`、`.mcp.json` を拒む。シェルでこれらを書くことは、サンドボックスでは止めない（`.git` ファイルだけは止める）。Claude Code 自身が読むプロジェクトの設定（`.claude/settings.json` のフックなど）は、次の実行でサンドボックスの外で動く
- 作業用のコピーを最初に作った直後の `hooks.after_create` は、ブランチにベースより先のコミットが無いときだけ、サンドボックスの外で動く。ベースブランチから作った直後で、エージェントはまだ何も書いておらず、WORKFLOW.md も GitHub のベースから読むため。ブランチが既にあれば（別の Mac で続きから、前に push 済み）、エージェントが書いたコードが入っているので、サンドボックスの中で動かす。`hooks.before_run`、`merge.verify`、verify のチェックアウトの `hooks.after_create`（承認したコミットが入ったあとに動くので、依存や lifecycle スクリプトはエージェントが書いたもの）は、下の「hooks と verify のサンドボックス」で動かす。サンドボックスのテスト（実際の `sandbox-exec`）は、サンドボックスの中（verify がこのリポジトリのテストを動かすとき）では飛ばされるので、プロファイルを弱める変更は verify では見つからない。macOS の CI を必須チェックにすることは残りの作業
- `merge.verify` と AI レビュアーが見るのは、ローカルのオブジェクト置き場（エージェントが書ける）の承認したコミットで、GitHub にあるものとは限らない。既知の穴（7.7）
- `git push` が成功したあとも、git は refs/remotes を更新できないというエラーを出す（push は通っている）
- ブラウザの確認用のデバッグポートは、既定では閉じる（`TWIN_CDP_PORT` を付けたときだけ開く。9.3）
- `merge.verify` の前の `hooks.after_create`（依存の入れ直し）も、サンドボックスの中（下の「hooks と verify のサンドボックス」）

「マージまで任せる」（`dark`）を勧められる条件（未達）: verify を GitHub のオブジェクトから専用のリポジトリで動かすこと、AI レビュアーが GitHub の PR の差分を読むこと、プロジェクトの `.claude/settings.json` のフックをサンドボックスの外で動かさないこと、hooks と verify のサンドボックスでホームディレクトリの読み取りを既定で拒むこと（環境変数は許可した名前だけにしてある）、サンドボックスのテストを macOS の CI の必須チェックにすること、localhost のサービスへの接続の方針、マージの権限を持たない別の GitHub アカウントをエージェントに使わせること、ブランチの保護（ruleset。必須のレビューとチェック）、アプリには記録した確認だけを出すこと。それができるまで、`dark` は実験的である。`hooks.before_run` と `merge.verify` を、資格情報の置き場に届かないサンドボックスの中で動かすことは入れたが、上の限界があるので、「済んだ」ものには数えない。`sandbox-exec` は Apple が非推奨にしており、保守の危険がある。

PR へのレビューコメントへの対応は、この手順に含まない（次の課題）。

## 8. ワークスペース

### 8.1 作り方

1. `ghq list -p -e github.com/<owner>/<repo>` で root clone の場所を求める。無ければ `ghq get <owner>/<repo>`
2. root clone で `command hop <branch> --create` を実行し、標準出力の絶対パスを `workspace_path` とする。空なら失敗
3. 以後の作業は `workspace_path` で行う。root clone で作業してはならない（MUST NOT）

- 読むだけの問い合わせ（`ticketDiff`）は、何も作らない。root clone は `ghq list` だけで探し（`ghq get` しない）、worktree は `git worktree list --porcelain` から、作業ブランチを持つものを探す。無ければ `no_worktree` を返す
- ブランチ名は `twin/<repo>-<number>`。チケット間で共有してはならない（MUST NOT）
- 削除は `twin:done` のチケットの PR がマージされた後に `hop rm` で行う。dirty なものを `--force` で消してはならない（MUST NOT）

### 8.2 安全

- エージェントのファイル操作とコマンドは `workspace_path` の中に限らなければならない（MUST）。Agent SDK の作業ディレクトリと権限設定で制限する
- 例外として、調査のための読み取りは他の場所を許してよい（MAY）
- エージェントのシェル（Bash）は、すべての実行（振り分け、リード、レビュアー）で、Agent SDK の OS サンドボックス（macOS は seatbelt、Linux は bubblewrap）の中で動かさなければならない（MUST）。設定は `sandboxFor(workspace, twinHome, git?)`（`git` は、本体が決めた `{commonDir, gitDir, branch, baseBranch}`）:
  - `enabled: true`、`failIfUnavailable: true`: 使えなければ、サンドボックスの外では動かさず、実行を失敗させて理由を日本語で出す
  - `allowUnsandboxedCommands: false`: サンドボックスの外で動かす指定（`dangerouslyDisableSandbox`）を無視させる。プロジェクトの設定（エージェントが書き換えられる）が書き込み先を足すのも、SDK が無視する
  - `autoAllowBashIfSandboxed: false`: サンドボックスの中のコマンドも、ガード（9.3）を通す
  - `filesystem.allowWrite`: 作業用のコピー、一時ディレクトリ（`os.tmpdir()`、`/tmp`、`/var/tmp`）、worktree のコミットに要る git の場所だけ（`<common>` は root clone の `.git`）: `<common>/objects`（コミットのオブジェクト）、`<common>/refs/heads/<作業ブランチ>` とその `.lock`（ブランチの参照）、`<common>/logs/refs/heads/<作業ブランチ>`（reflog）、`<common>/worktrees/<名前>`（その worktree の HEAD、index、ORIG_HEAD、reflog）、`<common>/packed-refs.lock`（コミットが一度作って消す。許さないと、コミットのたびに stderr にエラーが出る）。共有のパッケージキャッシュ（`~/.npm`、`~/.cache`、`~/.local/state`、`~/.local/share/pnpm`、`~/Library/Caches`、`~/Library/pnpm`）は許さない。pnpm や npm のキャッシュ、gh の設定は、実行ごとの一時ディレクトリ（`os.tmpdir()/twin-run-*`。実行が終わると消す）に環境変数で向ける（`npm_config_store_dir`、`pnpm_config_store_dir`、`npm_config_cache`、`pnpm_config_cache_dir`、`XDG_CACHE_HOME`、`XDG_STATE_HOME`、`GH_CONFIG_DIR`）。共有のものは読めるが、パッケージは取り直す
  - `filesystem.denyWrite`（許可の中でも書けなくする）: TWIN_HOME（承認・確認・答えの記録。エージェントの環境変数には無いので、パスを明示して止める）、作業用のコピーの `.git` ファイル、`<common>/{config, config.worktree, hooks, info, HEAD, packed-refs, refs/remotes, refs/heads/<ベースブランチ>（と .lock）, objects/info}`、`<common>/worktrees/<名前>/{commondir, gitdir, config.worktree}`。許可に含まれないもの（ほかの worktree、タグ、ほかのブランチの参照、`refs/stash`）は、そもそも書けない。`git push -u` は、upstream の設定を書けず、`refs/remotes/origin/*` を更新できないので、push は通るが stderr にエラーが出る（終了コードは 0）
  - `filesystem.denyRead`: TWIN_HOME（承認・確認・答えの記録）と、本人の資格情報の置き場 `OWNER_CREDENTIAL_PATHS`（`guard.ts`。`~/.ssh`、`~/.gnupg`、`~/.config/gh`、`~/.git-credentials`、`~/.netrc`、`~/.docker`、`~/.aws`、`~/.npmrc`、`~/Library/Keychains`。`~/.gitconfig` は git が読むので入れない）。すべての実行で効く（App の身元かどうかに関わらない）。エージェントに読ませない。同じ一覧を、読む道具のガード（9.3）も使う。実際に読めないことは、実機でしか確かめられない
  - ネットワーク: サンドボックスは、ネットワークのソケットをプロキシ経由に制限し、Unix ソケット（ssh-agent など）は許可しない限り拒む。twin は、許可するホストの一覧を設けない（`gh`、パッケージ、fetch のため）。ガードが `SandboxNetworkAccess`（サンドボックスが出す、未許可のホストへの接続の確認）を通す、という意味でだけ「絞らない」
- ブランチの参照の置き場（`refs/heads/<作業ブランチ>` の親のディレクトリ）は、packed-refs にまとめられると無くなる。許可は参照のファイルだけなので、`Workspaces.gitTrust` が実行のたびに、親のディレクトリ（`refs/heads/…`、`logs/refs/heads/…`）を本体の権限で作っておく
- **hooks と verify のサンドボックス**（`src/core/sandboxed-command.ts`）。`hooks.before_run`、`merge.verify`、verify のチェックアウトの `hooks.after_create` は、エージェントが書いたコードを動かす（テスト、`pnpm install` の依存）ので、`/usr/bin/sandbox-exec -p <プロファイル> /bin/sh -c <コマンド>` で動かす（ログインシェルではない）。`sandbox-exec` は Apple が非推奨にしており、将来の macOS で使えなくなる恐れがある（保守の危険）。プロファイルは twin が呼び出しごとに作る（最後に当たった規則が効く）: 全部書けなくする → コマンドの作業ディレクトリ、呼び出しごとの一時ディレクトリ（`TMPDIR` とパッケージのキャッシュ。終わったら消す）、`/dev/null`、`/dev/dtracehelper`、pnpm のロックの置き場（`/private/tmp` の `pnpm-dir-locks-<uid>`、`pnpm-modules-swaps-<uid>`、`pnpm-store-operation-locks-<uid>`、`pnpm-verify-deps-install-locks-<uid>` の 4 つ。pnpm は `TMPDIR` に関わらずここを使う）だけ書けるようにする → `/dev/ttys*` への書き込みを拒む → アプリの起動（`lsopen`）、Apple Events の送信、設定の書き込み（`user-preference-write`）、クリップボード（`com.apple.pasteboard.1`）を拒み、シグナルは同じサンドボックスの中のプロセスにだけ許す → Unix ソケットへの接続を断つ（ssh-agent、gpg-agent、1Password。DNS の `mDNSResponder` だけ許す。許さないと名前が引けない）→ 資格情報の置き場（`OWNER_CREDENTIAL_PATHS`）と TWIN*HOME を読めなくする → twin 自身の環境に `TWIN_CDP_PORT` が 1 以上の番号であれば、`localhost` のそのポートへの接続を断つ（番号を呼び出し側が読んでプロファイルの組み立てに渡す。0 は番号が分からないので断てない）→ 作業ディレクトリが TWIN_HOME の中（verify のチェックアウト）なら、そこだけ読み書きできるよう戻し、親ディレクトリは存在の確認（stat）だけ許す（pnpm が `--dir` の親を辿るため）→ 作業ディレクトリの `.git`（ファイルでもディレクトリでも）を書けなくする。パスは realpath にし、引用符とバックスラッシュを escape し、改行と NUL を含むものは断る。環境変数は許可した名前だけ渡す（`PATH`、`HOME`、`USER`、`LOGNAME`、`SHELL`、`LANG`、`LC*\_`、`TERM`、`TZ`、`MISE\__`、`COREPACK*\*`、`XDG*_`。資格情報らしい名前（8.2 の規則と同じ）は、許可した名前でも外す。`TWIN\_\_`は渡さない）。そこに、twin が足す`TMPDIR` とキャッシュ（エージェントの実行と同じ変数）、`GIT_TERMINAL_PROMPT=0`、フックの git の設定の変数を足す。GitHub のトークンは渡さない。コマンドは自分のセッション（`detached`）で動かし、終わったとき、15 分の時間切れ、twin の実行の中断のどれでも、プロセスのグループ全体を止める（背景に残したプロセスを残さない）。**ネットワークは絞らない**（依存の取得に要る）。サンドボックスを使えるかは、コマンドの出力を読まずに、最初のコマンドの前に、同じプロファイルで `/usr/bin/sandbox-exec -p <プロファイル> /usr/bin/true`を動かして確かめる（終了コードが 0 でない、または起動できなければ`SandboxUnavailableError`）。使えないときは、日本語の理由を付けて失敗させ、サンドボックスの外では動かさない（`before_run`なら、エージェントを動かす前に実行を`failed`にする。コマンド自体の失敗は、コマンドが`sandbox-exec: …` と出力した場合も含め、実行のログに残して続行する。`merge.verify`と verify のチェックアウトの`after_create` の失敗は、マージせず本人に聞く）。`after_create`と`merge.verify`は、1 つの sh にまとめず、同じ一時ディレクトリで順に動かす（入れた依存を verify が使い、どちらが失敗したかを分けるため）。作業用のコピーを最初に作った直後の`hooks.after_create` は、`git rev-list --count origin/<base_branch>..HEAD` が 0（エージェントが書いたものがまだ無い）のときだけ、サンドボックスの外で動かす。0 でない（ブランチが既にある。別の Mac で続きから、前に push 済み）か、数えられないときは、`before_run` と同じサンドボックスの中で動かす
- サンドボックスが止めるのは、**シェルから起動したプロセスの書き込み**だけ。止めないもの: 読み取り（`denyRead` の一覧にある場所は、シェルから読めない。それ以外の認証情報のファイルは読める。`GH_TOKEN` と、API キーのモードでは `ANTHROPIC_API_KEY` は、環境変数で渡すので読める）、ネットワーク、Write / Edit などのファイルの道具（ガードが、リンクをたどった先で作業用のコピーの中に限り、`.git`、`.gitmodules`、`.claude`、`.mcp.json` を、大文字小文字を区別せずに拒む。文字列と同じ種類の規則）、リポジトリの `.claude/settings.json` のフック（Claude Code 自身が起動するので、次の実行でサンドボックスの外で動く）、作業用のコピーを最初に作った直後の `hooks.after_create`（ベースより先のコミットが無いときだけ、サンドボックスの外で動く）

**分身用の GitHub App（任意）。** `config.yaml` の `agentApp.appId` と、main が保存した秘密鍵（PEM。`AuthCredentials.agentAppKey` として、API キーと同じ経路で main から core に渡る）があるとき、Orchestrator は、エージェントを呼ぶ直前に毎回 installation トークンを作り（`src/core/agent-identity.ts`）、その呼び出しの `ghToken` にする。エージェントを呼ばない実行（着地だけ）では作らない。本体の Tracker、`gh pr ready`、マージは、これまでどおり本人のトークンで動く。

- 作り方: RS256 の JWT（`iat` は 60 秒前、`exp` は 9 分後、`iss` は App ID）で `GET /repos/{repo}/installation`、続けて `POST /app/installations/{id}/access_tokens`（`repositories: [<repo 名>]`、`permissions: {contents: write, pull_requests: write}`）。各呼び出しに 20 秒の期限を付け、実行の中止（`AbortSignal`）も渡す。応答の `token` が空でない文字列で、`expires_at` が日付として読めることを確かめる。404 は「App が入っていない」、401 は「App ID か秘密鍵が違う」と日本語で返す
- トークンの期限は 1 時間。使い回さず、呼び出しごとに作り直す（段階の途中で切れないようにするため）。1 つの呼び出し（ステージ）が 1 時間を超えると、その終わりには push できない
- 作れなければ、その呼び出しを失敗（エージェントは動かさない）にして、理由を出す。本人のトークンへは切り替えない（ruleset が効かない状態で黙って動くのを防ぐ）。`appIdentity` なのにトークンが空なら、`buildAgentEnv` が例外を投げる（本人の `GH_TOKEN` を残さない）
- エージェントの環境（`buildAgentEnv` の `appIdentity`）: `SSH_AUTH_SOCK`、`GIT_ASKPASS`、`SSH_ASKPASS` と、名前が `^(GH|GITHUB)_` で始まるもの、`(TOKEN|PAT|SECRET|PASSWORD|PASSWD|CREDENTIALS?|_KEY)$`（大文字小文字を区別しない）で終わるものを外す。Claude の認証変数は、外したあとに、`auth` のとおりに付け直す。`GH_TOKEN` は、作ったトークンだけにする。`GIT_TERMINAL_PROMPT=0`。origin が SSH でも HTTPS で push するため、既にある `GIT_CONFIG_*` の後ろに、`url.https://github.com/.insteadOf`（`ssh://git@github.com/` と `git@github.com:`）、空の `credential.helper`（システムの osxkeychain を外す）、`credential.https://github.com.helper`（`GH_TOKEN` から答える。github.com にだけ）を足す。`GIT_SSH_COMMAND` は設定しない（SDK のサンドボックスが ssh を包むので、効かない）
- システムプロンプトに、App として動いていること、断られる操作（デフォルトブランチへの push、マージ、Issue のコメント、ラベル、`.github/workflows/` の変更）、ほかの資格情報を探さないこと、できなかったことを最後の出力に書くこと、トークンが約 1 時間であることを書く（App の身元のときだけ）
- 設定しないときは、エージェントは本人のトークンで動く
- 保証されること: シェルと、ファイルを読む道具から、`OWNER_CREDENTIAL_PATHS` と TWIN_HOME に届かない（サンドボックスの `denyRead`、Unix ソケットの拒否、ガードの読み取りの拒否）。ベースブランチに「リポジトリの管理者だけが更新できる」ruleset があれば、App のトークンによるデフォルトブランチへの更新、マージ、Issue へのコメントは、GitHub が断る。環境変数と git の設定（HTTPS への読み替え、credential helper）は、使いやすくするためのもので、エージェントが外せる。守りではない
- 保証されないこと（開いたままの道）: 作業用のコピーを最初に作った直後の `hooks.after_create` は、ベースより先のコミットが無いときだけ、サンドボックスの外で本人の環境変数のまま動く。`hooks.before_run`、`merge.verify`、verify のチェックアウトの `hooks.after_create` はサンドボックスの中だが、本人が読めるほかのファイル（ほかのリポジトリ、`~/.claude*`、ブラウザのプロファイル、一覧に無いクラウド CLI の資格情報、シェルの履歴）は読めて、ネットワークは開いている（読んだものを外へ送れる）。localhost のサービス（デバッグポートを除く）にも繋げる。資格情報の置き場を通した GitHub の資格情報の盗み出しへの壁であって、機密を守る壁ではない。ホームの読み取りを既定で拒む方式は、次の段階で、マシンごとの調整が要る。リポジトリの `.claude/settings.json` のフック。一覧に無い資格情報のファイル。App のトークン自体で、デフォルトブランチ以外のブランチの force push と削除、PR の編集（タイトルと本文が squash マージのメッセージになる）、タグとリリースの作成（公開リポジトリでは公開される）ができる
- PR の作者は `<app-slug>[bot]` になる。コアは PR の作者を使っていない（作業ブランチの名前と、リポジトリ名で PR を見つける。`Tracker.listPullRequests`）ので、変更は要らない

### 8.3 git の経路

分身の本体が git を動かすときは、必ず `gitsFor` を通す（`workspace.ts`）。作業用のコピーの `.git` ファイルと、そこから辿れる設定は、エージェントが書き換えられるので、行き先に使わない。

- 行き先は、ghq の root clone と作業用のコピーのフォルダ名から決める（`<root>/.git/worktrees/<名前>`）。作業用のコピーの `.git` ファイルの中身が `gitdir: <その場所>` と違えば、git もフックも動かさず、理由を日本語で記録して実行を失敗にする（毎回確かめる）
- `GIT_DIR`、`GIT_COMMON_DIR`（worktree の `commondir` ファイルを無視させる）、`GIT_WORK_TREE` を明示し、`-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.pager=cat -c protocol.ext.allow=never -c submodule.recurse=false`、環境変数 `GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0` を付ける。`status` は `--ignore-submodules=all`
- `core.sshCommand` と `credential.helper` は空にしない（本人のネットワークの認証がこわれる。空の `core.sshCommand` は「実行できない」エラーになることを確かめた）。リポジトリ側の `config` は、サンドボックスがエージェントに書かせない（8.2）ので、これらは本人の設定のまま。この変更より前の実行は、より広い書き込みを許していたので、root clone の `.git/config` と `hooks` を一度確かめること
- 作業用のコピーのファイルを読む git（`status`、`HEAD`、差分）は `ticket`、参照とネットワークと worktree の操作（`fetch`、`ls-remote`、`worktree add|remove`、`origin/<base>`）は root clone の `root` で動かす
- フック（`hooks.*`）には、`GIT_CONFIG_COUNT`・`GIT_CONFIG_KEY_n`・`GIT_CONFIG_VALUE_n` を環境変数で渡し、動かす前に `.git` ファイルを確かめる。`GIT_DIR`・`GIT_WORK_TREE`・`GIT_COMMON_DIR` は渡さない（固定すると、フックの中の `git clone` や `git -C` が壊れる）。`diff.external` も空にしない（空だと `git diff` が動かない。設定を書ける場所は、エージェントに書かせない）。`gh` は作業用のコピーを cwd にしない

## 9. エージェント

### 9.1 役割

Claude Agent SDK のサブエージェントとして定義する。

| 役割           | 担当ステージ                                 | 主な道具                                                      |
| -------------- | -------------------------------------------- | ------------------------------------------------------------- |
| lead（実行役） | 全ステージの進行、判断の起案、Issue への記録 | すべて                                                        |
| researcher     | 仮説ごとの調査（並列に起動してよい）         | Web 検索、Web 取得、MCP、コード読み                           |
| prototyper     | 試作と「触ってみる」                         | 編集、Bash、Playwright                                        |
| implementer    | ④ 実装                                       | 編集、Bash、テスト                                            |
| triage         | 種類の振り分け（7.2 の 1a）                  | 読み取りのみ。ターン数の上限は小さく（8）。**書き込みは不可** |
| reviewer       | ③ 選択と ⑤ レビューの判定                    | 読み取り、テスト実行、Playwright。**書き込みは不可**          |

- reviewer は lead とは別のコンテキストで動かさなければならない（MUST）。lead の思考過程は渡さず、Issue に書かれた成果と差分だけを渡す
- researcher と prototyper は軽いモデルを使ってよい（MAY）

### 9.1.1 既定の作業ルールと PR

system prompt に、次の作業ルールを常に入れる。ゴールを言い直し、そのゴールを満たす最小の変更だけを行う（頼まれていない改善は入れず、気づいたことは「別件として気づいたこと」に 1 行）。先に不要なコードと小さくする道を考える。変更後は実物で確かめ、確かめられなかったことは「未確認」と書く。バグは原因の場所で直す。元に戻せる選択は聞かずに決めて理由を書き、試して決められる分岐は試して決める。テストは振る舞いを確かめ、通すために変えない。コメントは最小限にし、経緯は PR に書く。

PR を作るのは、エージェントではなく分身の本体（7.4.1）。実装のステージ（`supervised` と `dark`）では、エージェントはブランチを push し、PR にしたい文を最後の JSON の `pull_request`（`title` は 120 文字まで、`body` は 4000 文字まで）に書く。タイトルは `type: 説明`、本文は次の `##` 見出しをこの順に（各節 40 行まで、空の節は省く）書く: 理由 / 何を変えたか / スコープ（やらなかったこと） / トレードオフ / 確認したこと（実行したコマンドと結果）。`Closes #N` は書かせない（本体が 1 行だけ足す）。自分で PR を作っても構わないが、作れなかったことを理由にエスカレーションしてはならない（MUST NOT）。draft にするのも、ready にするのもマージするのも分身の本体の仕事で、エージェントはしない（7.7）。

### 9.1.2 公開の場に書く分身の文章の無害化

PR のタイトルと本文、Issue のコメント（ステージの成果 `summary_markdown`、`goal` / `smallest_change`、判断、AI レビューの指摘と理由と見てほしい場所、エスカレーションの背景・質問・選択肢・推奨の理由・見てほしいもの、分身の説明、止めた操作の詳細、振り分け、マージの記録に引用するレビュアーの理由）は、分身（エージェント）が書いた文で、リポジトリが公開なら誰にでも読まれる。エージェントは外から来る入力を読むので、その文は信頼しない（`core/public-text.ts` の `sanitizeProse`、1 か所）。

**設計。** 「文のどこを GitHub がコードと見るか」を判定しない。判定が GitHub の Markdown パーサーと食い違うと、コードだと思って残した所が実際には本文で、通知や画像になるため。全体に同じ無害化をかける（MUST）。コードブロックとインラインコードの中も同じで、読みやすさのために残すが、中の文字は一部変わる（`@name` は `＠name`、`&` は `&amp;`、`<` は `&lt;`、他所の URL は `https[:]//…` になる。コードにそのまま貼る用途には向かない）。これは受け入れた欠点である。

**順序（MUST）。** 生の文を上限で切る → 秘密を伏せる → 無害化 → 開いたままのコードを閉じる。無害化のあとに切ってはならない（切り口に新しい仕掛けができる）。呼ぶ側も、出力から文字を除いたり足したりしてはならない（`@*x` から `*` を除くと通知になる）。除く文字と長さの上限は、無害化の前（生の文）にかける。秘密は、切り口で形が崩れて伏せられなくならないよう、切る前にも伏せる（切ったあとにもう一度かける。切る前の 1 回を足したので、「切る → 伏せる」の順も含む）。無害化で文字が増えるので、出力は上限を超えうる（PR のタイトルは、GitHub の上限の 256 文字に収まるまで、元の文を短くして作り直す）。

**無害化の中身（MUST）。**

- 切る: PR のタイトルは 1 行にして 120 文字、本文は 4000 文字（生の文の長さ）。見えない文字・向きを変える文字は `\u{XXXX}` で見える形にする
- 通知: `@` の直後が英数字なら、前に何があっても、全角の `＠` にする（`@octocat`、`-@octocat`、`foo.@octocat`、`@@octocat`、`_@octocat_`、`@org/team`、`owner/repo@sha`、メールアドレスを含む）。描画で、`＠` が通知にもリンクにもならないことを確かめた
- 画像と HTML: `![` の `!` を全角にする。すべての `&` を `&amp;` にして（先に）、文字参照で `@` や `<` を作れなくする。すべての `<` を `&lt;` にする（HTML、コメント、`<details>`、自動リンク、アプリの印をすべて止める）。参照や HTML の形かを見分けないので、コードの中の `&&` や `<` も `&amp;&amp;`、`&lt;` になる（読みやすさより、パーサーとの食い違いが無いことを取る）
- リンクの定義（`]:`）と、リンクの形に戻れる `](` は、間に空白を入れて、定義も参照リンクも成り立たなくする
- リンク: 残すのは `https://github.com/<この repo>/…` だけ。パスに `.` `..` の部分、`//`、`\`、`@`、エンコードした `.` `/` `\` `@` があるものは、正規化して解釈せず、別の repo のものとして扱う。host は `github.com` だけ（ポートやユーザー情報があれば別）。それ以外のリンクと画像は、文字（リンクの文字と、`https[:]//…` の形にした URL）にする。むき出しの URL、`<URL>`、`www.` も同じ。GitHub は、scheme も host も無い `owner/repo/issues/N`（pull、discussions も）と、`github.com/…` の形も参照にするので、前者は `owner/repo／issues/N`（repo と種類のあいだを全角の `／`）、後者は `github[.]com/` にする
- ほかの Issue・PR を閉じる、またはリンクする参照: `close(s|d)`・`fix(es|ed)`・`resolve(s|d)` のあとに、`#N`、`GH-N`、`owner/repo#N`、Issue や PR の URL（`<>` でも、Markdown のリンクでも）が、空白、コロン、改行、`*`、`_`、`` ` `` などをはさんで続く形は、あいだに `→` を入れて、閉じる語として働かなくする（`Closes → #5`）。リンクを組み直したあとにも、もう一度かける。`owner/repo#N` は、`owner/repo＃N`（全角）にする。Issue を閉じる行は、PR の本文の末尾にプログラムが書く `Closes #<番号>` だけ
- アプリが読み戻す形を真似た行を止める: `#### ` の見出し（`#### 背景`、`#### ゴール` など）は 1 段下げる。確認の文では、番号つきの行（`1. `）を `1)` に、「選ぶと:」などの項目の行の `-` を `・` にする
- GitHub が図や地図として描く言語（`mermaid`、`geojson`、`topojson`、`stl`）のフェンスは、情報の文字列を `text` にする
- 閉じる: 開いたままのコードブロックはフェンスを足して閉じ、行をまたがない開いたままのインラインコードは、段落の終わりに閉じる。読みやすさと、あとに続く文を巻き込まないためで、無害化はこれに頼らない

**確かめ方。** `scripts/render-check.test.ts`（開発用。ネットワークと gh が要るので、`RENDER_CHECK=1` のときだけ動く）が、敵対的な入力と、いろいろな長さで切った入力の無害化の出力を、GitHub の Markdown 描画（`gh api markdown`。何も作らない）に通し、通知、画像、この repo の外へのリンクが HTML に出ないことを確かめる。通常のテスト（`test/public-text.test.ts`）は、描画で分かった形を、出力の文字列で確かめる。

**エージェントの文を GitHub に書く経路。** タイトル、本文、コメント、PR の更新、コミットメッセージを書くところは、必ずこの無害化を通す。エージェントが選べない値（種類、段階、設定のブランチ名、番号、`pr.url`）と、プログラムが組む定型文は通さない。分身の本体が書くコミットは、チャットの提案から WORKFLOW.md の `routes` を直すコミットだけで、メッセージは種類と段階の名前（列挙された値）だけから作る。

### 9.2 反復と収束

- ① と ② では、仮説（または候補）を最低 2 つ立てなければならない（MUST）
- 各反復で、仮説ごとに「強まった / 弱まった / 捨てた」と根拠を記録する
- 収束の判断は lead が行う（R-7）。判断の理由を Issue に書く
- `agent.max_turns` に達したら、その時点の最善案と未解決点を書いてエスカレーションする

### 9.3 権限とフック

- `escalation.always` に当たる操作（main へのマージ、デプロイ、課金、データ削除、外部への送信）は、Agent SDK のフックで実行前に止め、エスカレーションに変えなければならない（MUST）
- ブランチへの push と PR の作成は自律で行ってよい（MAY）
- エージェントに渡す環境変数から、認証の変数に加えて `TWIN_E2E` / `TWIN_LIVE`（テストの起動条件）と `TWIN_HOME` / `TWIN_CDP_PORT`（twin 自身のデータとデバッグポート）を外さなければならない（MUST）
- Chromium のデバッグポートは、環境変数 `TWIN_CDP_PORT` を付けて起動したときだけ開く（開けると、エージェントがアプリの画面を外から操作して確認に答えられる）。付けないとき、画面内のブラウザの確認（`browser`）は `skipped` になる
- 調査（noDelivery）の delivery の止め方は 4.2 に従う。結果共有（report）のステージも noDelivery で動かし、断る理由は調査と結果共有で言い分ける
- エージェントのシェルは OS サンドボックスの中で動かす（8.2）
- 読む道具（Read / Grep / Glob / LS / NotebookRead）はサンドボックスの外で動く。対象のパス（`~` を展開し、相対パスは作業用のコピーから解き、リンクをたどった先）が `OWNER_CREDENTIAL_PATHS`（8.2）か TWIN_HOME の中なら、相談せずに断る（「本人の資格情報と分身の記録は読めません」）。Grep / Glob で、その親を再帰して探すことと、Glob の `pattern`・Grep の `glob` が絶対パスや `~` で始まる場合も見る。辿れないリンクも断る
- すべてのツール呼び出しをログに残す（16 章）
- 止めた操作を本人が「許可する」と答えたときの扱いは 9.3.1

### 9.3.1 本人の許可（grant）

**不変条件: 許可（grant）は、本人が全文を見たうえで明示的に出した、道具の呼び出し 1 件だけを 1 回だけ通す承認である。** 一般的な許可でも、時間で区切った許可でも、種類への許可でもない。実装は `core/grants.ts`、ガードの判定は `core/guard.ts` の `createDenialRecorder`。

- 対象の種類は `PERMIT_POLICY`（`guard.ts`。`Record<EscalationKind, boolean>` なので、種類を足すと、許可するかを決めないと型検査が落ちる。`test/guard-grants.test.ts` が一覧と突き合わせる）。許可できるのは `external_send` だけで、かつ道具が Bash の、単純で固定した 1 コマンド（`/usr/bin/curl`。次の「許可の対象になる呼び出し」）だけ。`open_pr` は許可しない（PR を出す操作は `gh` で、`gh` は PATH の mise の shims で解決され、ワークスペースの `mise.toml` と `mise trust` で何が動くか・どんな環境で動くかが変わりうる。固定できないので、許可の対象になる呼び出しが 1 つも無い種類として `PERMIT_POLICY` を false にし、これまでの選択肢で聞く）。MCP の道具と、Bash 以外の道具は、種類が `external_send` でも許可しない（MCP の書き込みには、マージ、削除、課金、Issue へのコメントも含まれ、1 つの確認で見分けられない）。`merge_to_base` は着地（7.7）の記録した承認が決める。`deploy`、`payment`、`data_deletion` は、これまでの選択肢のまま（許可の選択肢を出さない）
- 許可の中身は、止めた時点の記録からだけ作る（MUST）。ガードが止めた操作は、道具の名前と入力そのもの（`BlockedOperation.tool`、`input`）を持つ。相談を出すとき（`escalate`）、止めた操作が全部「許可できる種類で、同じ呼び出しがほかの規則に触れない」ものなら、`state/denials.jsonl` に次を残す: チケット、確認のコメントの id と印の id、ステージ、許可の選択肢の番号（1）、操作ごとの番号・種類・道具の名前・正規化した入力（キーを並べ替えた JSON）・その SHA-256。確認のコメントの文面、GitHub のコメントの書き換え、画面が送った値（チケットの id、確認の id、選択肢の番号のほか）は、許可の元にならない
- 許可の選択肢は、この記録がある確認にだけ出す（MUST）。選択肢は 1「許可する（分身が実行して続ける）」、2「この操作なしで続ける」、3「方針を書いて指示する」。「自分で実行してから続けさせる」は、この種類では出さない。分身におすすめを付けさせない: 許可（1）には、分身の報告に基づく推奨も、プログラムの推奨も付けない（「無しで続ける」だけが推奨になりうる）。止めた操作に許可できないものが 1 件でも混ざるときと、記録を残せない（入力が JSON にできない、5 件を超える、1 件が 4000 文字を超える）ときは、これまでの選択肢のまま。止めた操作が 1 件でもあるステージの相談は、許可できるものだけか、混ざるか、1 件も許可できないかにかかわらず、分身が自分で確認を書いて `escalate` していても、プログラムが組んだ相談（`blockedEscalation`）で聞く（MUST）。分身の確認の見出し・背景・質問は、他の分身の文章と同じ整形（1 行、秘密と記法の無害化）をして、「分身の説明」の中の「分身の文」として添えるだけで、分身が書いた選択肢は使わない（許可に見えても許可を作らず、選ぶと分身がまた止まるため。許可に見える選択肢を出すのが最悪）。分身の確認が止めた操作と無関係でも説明として出し、本人は自由記述の選択肢で答えられる。許可できる操作と許可できない操作が混ざるときは、許可は出さず（閉じる側に倒す）、どの操作が単独なら許可の対象にできた形か、なぜ許可を出さないか（許可は全件をまとめて 1 回ずつ通すもので、許可できない操作が混ざると 1 件も通さない）を、背景に 1 文で書く。分身が書いた選択肢が許可の文面を真似ても、記録が無いので許可にならない
- 画面は、許可の有無と見せる全文を `getTicket` の `permit` から得る（`TicketDetail.permit`。コアの記録から作る。確認のコメントの `<details>` は、200 文字で切った説明用で、許可の根拠にしない）。許可の選択肢があるとき、カードとダイヤの右の面は、操作の全文（Bash はコマンドそのまま、そのほかの指定があれば下に全部。Bash 以外は道具の名前と入力）を、折りたたまず、等幅で折り返して、選択肢のすぐ上に出す。記録の裏付けがない「許可」の文面は選択肢に出さない。許可を選んだときの送るボタンは「許可して続ける」。ホームでまとめてよいのは、道具の名前と入力の SHA-256 が全部同じ許可だけ（`permitSignature`）。送る直前に読み直し、見せた中身と違えばそのチケットには答えない
- 許可を作る経路は `answerTicket(id, text, auth, consultationId, permitOption)` だけ。コアは、いまの確認（本人のコメント、`consultations.jsonl` に記録がある確認）が `consultationId` と同じで、止めた操作の記録が筋の通ったもの（種類が許可できるもの、入力と SHA-256 が合うもの、印の id と種類が合うもの）で、`permitOption` が記録の番号と同じときだけ、許可を作る。記録が無いとき（古い確認、別の Mac で出した確認）は、平易な言葉で断り、何も書かず、実行も始めない。返答の文はコアが決める（`1. 許可する（分身が実行して続ける）`）。補足を付けた許可は断る。返答の投稿に失敗したら、作った許可は失効させる。投稿できたら、許可に返答のコメントの id を付ける（付くまで実行に渡らない）
- 許可の記録は `state/grants.jsonl`（事象の追記。作った `created`、答えの印 `armed`、実行に渡した `handed`、使った `used`、失効 `expired`）。読むときに畳み、許可ごとに `status`（`outstanding`、`used`、`expired`）と、操作ごとの状態を持つ。入力の全文（秘密を含みうる）を持つので、本人だけが読める（0600）。ログには入力を書かず、チケット、道具の名前、番号、入力のハッシュの先頭だけを書く
- ガードの判定（MUST）: 通常の判定（`decide`）を先に行い、拒否が「本人の確認が要る（`escalation`）許可できる種類」のときだけ、許可を探す。ほかの拒否は変えない。さらに、その種類の規則を外してもう一度判定し（`decideIgnoring`）、通る（allow）ときだけ使う。先に当たった規則が許可できる種類でも、同じ呼び出しが後ろの規則（マージ、Issue への書き込み、別の種類）にも触れるなら、許可があっても通さない。許可が合うのは、道具の名前が同じで、正規化した入力が同じ（SHA-256 の一致と全文の一致の両方）、その実行に渡した、まだ使っていない 1 件。使うときは「使った」を `state/grants.jsonl` に書いてから通す（書けなければ通さない）。1 件の許可は 1 回の呼び出しにだけ使える。フックと `canUseTool` は同じ呼び出しを 2 回確かめるので、同じ `tool_use` の id で同じ入力の 2 回目は、消費せずに通す
- 許可で変わらないもの（MUST）: 資格情報と TWIN_HOME を読む道具の拒否、ワークスペースの外と `.git`・`.claude` などへの書き込みの拒否、レビュアー（読み取り専用）の拒否、調査と結果共有の配送の拒否（delivery）、マージと ready にする操作（landing）、履歴と参照の書き換え、Issue への書き込み、読み取りと判断できない MCP の道具、`deploy`・`payment`・`data_deletion`・`merge_to_base` の確認。OS のサンドボックス（書き込み先、TWIN_HOME と資格情報の読み取り）も、許可された呼び出しの中で効いたまま。許可はレビュアーにも、別のチケットにも、別のステージにも渡さない
- 渡し方と失効: 実行のリード（ステージの本体）の開始時に、`GrantSession.open` が、そのチケットとステージの許可のうち、いまの確認への、アプリが書いた返答のままのもの（答えのあとに本人が別の返信を書いていない）だけを、「渡した」を書いてから受け取る。チケットのそれ以外の未使用の許可は失効させる。前の実行が終わらないまま止まっていた（渡したまま）許可も失効させ、復活させない。実行が終わると（どう終わっても）、使わなかった分を失効させる。プロンプトには、プログラムが書いた節「本人が許可した操作」を足す: 許可した操作ごとに、同じ道具の呼び出しを、入力の全項目を 1 文字も変えずに、1 回だけもう一度実行する（「再試行しない」の例外はこの呼び出しだけ）、1 文字でも違えば、また止まる、一般的な許可ではない、不要になったら実行しなくてよい。入力は全文を返す。ステージのコメントには、プログラムが 1 行ずつ書く（操作の番号と道具の名前、使ったか、使っていないか）。許可を使ったあとにリードが失敗・上限・中止で終わり、ステージのコメントを書けないときは、使った許可の記録だけのコメント（印 `grant`）を書く。実行の記録には、許可を作った・使った・失効した（理由つき）を書く
- 先に許可を求める（`permission_requests`、MUST の条件つき）: 分身は、本人の確認が要る種類の操作が成果に要るとき、試さずに先に許可を求める。プロンプトは、成果が頼るなら「最終出力の `outcome` を `escalate` にして、操作ごとに `permission_requests` を 1 件書く」、頼らないなら「頼まず、報告に『やっていない』と書く」と伝え、ボタン 1 つで許可できる外部への送信の形（`/usr/bin/curl` の 1 コマンドで、送るデータをすべて行に文字どおり書く。引数は ASCII だけ、https の URL は 1 つ、旗は決まった一覧だけ、引用符の外の記号は `_ @ % + = : , . / -` だけ）を 2 文で言う。文法そのもの（`self-contained.ts`）は広げない。「再試行しない」「同じ宛先に別の道具でも届かせない」は、許可を求めたあとも同じ
  - 依頼は起きた拒否と同じに扱う（MUST）。オーケストレーターは、依頼ごとに、ステージが動いたのと同じ文脈（`leadGuard`）で、本物のガード（`guard.ts` の `judge`。`createDenialRecorder` と同じ 1 つの実装）に `{tool: 'Bash', input: {command}}` を通す。通らない（本人の確認が要る `escalation` 付きの拒否）ものだけが、止めた操作と同じ形（`BlockedOperation`、`requested: true`）になり、実際に止められた操作と一緒に `blockedEscalation` に渡る。許可できるか（`isGrantableCall`、`PERMIT_POLICY`、ほかの規則に触れないか）、許可できないものが混ざれば許可なし、1 つの確認につき許可は 1 回、記録（`state/denials.jsonl` の操作に `requested: true`）、許可の作り方と使い方は、止められた操作と同じ。依頼のための新しい通す道は無い
  - ガードが通すコマンドの依頼は、許可は要らないので、聞かない。次の実行のプロンプトの「今回特に踏まえること」に、プログラムが「許可は要りません、そのまま実行してください」と書き、`outcome` が `escalate` だったときは同じステージをやり直す（1 回の実行で 1 ステージにつき 1 回まで）。本人の確認が理由ではない拒否（履歴の書き換え、配送の拒否など）の依頼は、実行できない操作で、許可は出さない。止めた操作と同じ相談の中で「分身が頼んだが、決まりで実行できない操作」として理由とともに見せ、相談が無いときもステージのコメントの記録に残す。実際に止められた操作と同じコマンドの依頼は載せない（同じ送信を通す許可が 2 件にならないように）
  - 入力の形（MUST）: 依頼の入力は `{command}` だけ。記録も許可も `{command}` だけで、許可は入力の全文が同じ呼び出しだけを通す（`GrantSession.use`。変更なし）ので、本人が全文を見た呼び出しと分身が出す呼び出しが一致する。実行のプロンプトの許可の節は、先に求めた操作には「入力に `command` だけを持たせる。`description` や `timeout` を付けると、また止まる」と伝える。`command` だけで比べる案は、本人が見ていない `description` と `timeout` を許す側に緩めるので採らなかった
  - 相談の文面と長さ（MUST。意味の無い文を書かない）: 見出しは「<ステージ名>: <操作の種類>の許可（送り先 <宛先>）」（例: 「実装: 外部への送信の許可（送り先 httpbin.org）」。全件が依頼のとき）。1 文は「…したいと考えています」で、「…しようとしました」とは言わない。本文は、この順で、これだけ: (1)「分身の説明」に、目的（したかったこと）と、操作なしで進めると何が起きるか（各 1 行。代わりにしたことは、分身が報告したときだけ）と、「目的と理由は分身が書いた文で、アプリは確かめていません」の 1 行、(2) 実行する操作の全文（アプリだけ。等幅）、(3) 選択肢。背景と質問の節は書かない（見出しが聞いていることそのもの）。規則の説明や安心させる文、「見てほしいもの: 特にありません」、勧める案が無いときの「勧めない理由」、依頼があるときの「分身が自分で書いた確認の文」（依頼の無い、本当に止められた操作の相談にだけ残す）は書かない。選択肢は、許可できるときは 1 許可する（分身が実行して続ける。選ぶと:「この 1 回だけ、上の操作をそのまま分身が実行して続けます」の 1 文）2 この操作なしで続ける 3 方針を書いて指示する。許可は、ほかの方法で外にデータを送ることを防ぐものではない（本書だけに書く）。止められた操作と依頼が混ざるときは、背景で言い分ける。止められた操作の相談も、同じ作り方で短くする（止めたので実行されていない、の 1 行は残す）。確認の印に `requested=1`（全件が依頼のときだけ）を付け、画面は見出し「実行する操作」を出す（印は表示だけに使い、許可の根拠にしない）
  - 公開コメントにコマンドの文字を書かない（MUST）: 公開リポジトリのコメントは、本人が答える前から誰にでも読める。`redact` が伏せるのは秘密らしい形（トークンなど）だけで、`-d pw=…` のような値は伏せられず、分身は全部の値を行に書く決まりなので、正直な分身でも Webhook の URL や .env の値を書く。そこで、止められた操作と依頼の相談の details は、操作ごとに「操作 N: <道具> / 宛先: <ホスト> / 入力 <文字数> 文字 / SHA-256 <64 桁>」の 1 行だけにする（`shared/operations.ts`、`core/operation-summary.ts`）。宛先は 1 文の説明（`describeBlocked`）と同じ規則で決める。文字数と SHA-256 は、正規化した入力（`canonicalJson`）のもの。ステージのコメントの記録（`requests.note`）、実行できない依頼の行、上限の行も、道具・宛先・長さ・SHA-256 の先頭だけで、コマンドは書かない（分身が書いた目的・理由の文は、そのまま出す。プログラムが書く部分にコマンドを入れない）。全文は、相談と一緒に core が `state/consultations.jsonl` の `operations`（入力と SHA-256）に残し、アプリが `getTicket` の `operations`（許可の相談は `permit`）から、長さと SHA-256 の先頭といっしょに出す。本人は公開コメントの控えとアプリの値を見比べて、同じ操作だと確かめられる。記録が無い Mac（別の Mac で出した相談、古い記録）では、アプリは「全文はこの Mac では確認できません」と言い、許可は出さない（許可は記録からだけ作る、の規則のとおり）。古いコメント（details にコマンドの全文がある）は、これまでどおり読んで折りたたんで見せる
  - 聞き直さない・上限（MUST）: 依頼を理由にした確認は `state/consultations.jsonl` に、依頼ごとの入力の SHA-256（`requested`）、「この操作なしで続ける」の選択肢の番号（`declineOption`）を残す。本人の答えは、アプリが答えを書くときに、いまの確認の選択肢の行（「N. 文」）に一致したときの番号を `state/answers.jsonl` の `option` に残す（文の一部を探さない。方針の文の中に同じ言葉があっても、断りにはならない）。同じチケットで、本人が断った（答えの `option` が `declineOption`）同じコマンドを、あとの実行でまた頼んでも、聞き直さない（プログラムが「本人は断りました」と次の実行で伝え、同じステージをやり直す）。許可の扱いは、許可の記録で決める: 許可の入力が実際に使われた（`used`）ときだけ「本人は許可し、その 1 回は実行されました」と伝える。許可したが使われないまま失効した・失敗した・置き換わったときは、実行されていないので、「許可したが、使われないまま失効し、操作は実行されていません。自動では聞き直しません。この操作なしで続けるか、作業そのものの通常の確認で止まってください」と伝える（自動で聞き直さないのは、同じ依頼で本人を何度も呼ばないため。本人が続けたいときは、方針を書いて指示できる）。方針を書いた答えは断りではないので、聞き直せる（上限の範囲で）。1 回の出力の依頼は 1 件（`MAX_PERMISSION_REQUESTS`）。依頼を理由にした確認は、1 つの「チケット」で `MAX_REQUESTED_CONSULTATIONS`（2）回まで（ステージをまたいで数える。以前はステージごとで、1 チケット 12 回まで煩わせられた）。超えた依頼は聞かず、理由 `request_cap` の相談（「許可の確認が上限に達した」。選択肢は、この操作なしで続ける・方針を書いて指示する）を、チケットにつき 1 回だけ出す。聞かなかった依頼の SHA-256 を、その相談の記録（`skipped`）に残し、本人が「この操作なしで続ける」と答えたら、それらは断った扱いにする（もう聞かない）。止められた操作の相談があるときは、上限の相談の代わりにその相談に載せて同じように記録する（伝えたことになる）。伝えたあとの依頼は、本人には聞かず、黙って落とす。分身には、プログラムが「許可を求められる回数の上限に達しているので、この依頼は本人には聞きません。この操作なしで続けるか、作業そのものの通常の確認で止まってください」と次の実行で伝え、同じステージをやり直す（1 ステージにつき 1 回）
  - 許可を出したあとの実行: 渡し方、使い方、失効は止められた操作の許可と同じ。ステージのコメントの記録に、許可した操作を使ったか（`grantNote`）が残る
- ネットワーク: サンドボックスはネットワークの許可ホストの一覧を設けず（8.2、`test/agent-sandbox.test.ts` が `network` を未設定のまま固定している）、ホストへの接続の確認（`SandboxNetworkAccess`）は、ガードが通す。設定とコードから見て、許可された外部への送信を、サンドボックスが止める規則は無い（実機の外部送信では確かめていない）。許可のためにサンドボックスを広げない（変更なし）
- 限界: 入力はキーの順番に依存しない JSON で比べるので、分身は `description` や `timeout` も含めて同じ入力で呼ぶ必要がある（欠けていれば、また止まって聞く）。許可は、呼び出しがガードを通ったことを意味し、コマンドが成功したことは意味しない。許可できる種類のコマンドが、別の許可できる種類にも触れるときは、その呼び出しは許可の対象にならない（これまでの選択肢で聞く）
- 許可の対象になる呼び出し（MUST、`core/self-contained.ts`）: 許可が固定するのは、コマンドの文字列と、そこに書いた実行ファイルの絶対パス（`/usr/bin/curl`）と、決まった一覧の旗だけである。固定しないのは、通信の経路（プロキシ、DNS、途中の機器）、相手のサーバーが何を返し何をするか、コマンドが実行時に読むファイルと環境（`~/.curlrc` など。文字列の外で決まる）。つまり「それだけで完結する」とは言えない。そこで、禁止の一覧ではなく許可の一覧の文法で判定し、知らない形はすべて対象にしない（閉じる側に倒す）。迷うときは許可を出さず、これまでの選択肢で聞く
  - 入力: キーは `command`、`description`、`timeout` だけ（`dangerouslyDisableSandbox` などが付いたものは対象外）。入力のどの文字列も、印字できる ASCII（0x20-0x7E）と改行だけ。双方向制御、ゼロ幅文字、ASCII 以外の文字（日本語を含む）、CR、TAB、そのほかの制御文字が 1 文字でもあれば対象外（`core/self-contained.ts`、`shared/printable.ts`）
  - コマンド: 1 行の単純なコマンド 1 つ。区切りは半角の空白だけ。引用符の外で使える文字は英数字と `_ @ % + = : , . / -` だけ（`; & | < > ( ) { } * ? [ ] ~ $ ` ! # \`、改行、行継続、ヒアドキュメントは構文として使えない）。引用符の中は文字どおりに読み、`$` `\ は使えない。実行ファイルは、引用符なしの `/usr/bin/curl` そのものだけ（`curl` だけ、別のパス、別名、環境変数の前置、`sudo`は不可）。理由:`curl` と書くと PATH で決まり、`env.ts`の PATH は mise の shims が`/opt/homebrew/bin`と`/usr/bin`より前にあるため、ワークスペースの`mise.toml`（と、ガードが止めない `mise trust`）で別の実行ファイルに差し替わりうる。`/usr/bin/curl` は macOS の標準で、ワークスペースから差し替えられない。wget は macOS の標準になく、固定できないので対象外。gh は上の理由で対象外（`gh pr create` は許可できない）
  - curl: 旗は `-s -S -f -i -I -v`（まとめ書き可）、`-X -H -d -F -A -m`、`--silent --show-error --fail --include --head --verbose --request --header --data --data-raw --data-ascii --data-urlencode --json --form --form-string --user-agent --max-time --connect-timeout` だけ（値は次の語。`--name=value` の形は不可）。`-L`/`--location`（リダイレクトで本文とヘッダーを別のホストに送り直す）と `--retry` は一覧に無い。値に `@` があれば対象外（`-d @f`、`--json @f`、`-H @f`、`-F a=@f`、`--data-urlencode a@f`）、`-F` の値に `<` があれば対象外。どの旗の値でも、`://` を含むものと、`=` で始まるもの（zsh の `=cmd` 展開）は対象外。`-H`/`--header` は、名前が `Host`（大文字小文字を問わない）のものも対象外。`-K`、`--config`、`-T`、`--upload-file`、`--data-binary`、`--netrc*`、`-b`、`--cert`、`--key`、`-o`、`-O`、`--output*`、`--next`、`--proxy` と、略記の旗は、一覧にないので対象外。位置引数は `http(s)://` の URL がちょうど 1 つ（`[]{}` を含まない）。旗の値に `://` が無いので、コマンドの中の `://` は、位置引数の 1 つだけになる。1 文の説明の宛先は、この受け入れた 1 つ（`parseSelfContained` が返す `url`）のホストだけ
- 1 つの確認につき、許可は 1 回だけ（MUST）。`answerTicket` は、同じ確認（チケット、確認の印の id、コメントの id）の許可がすでにあれば、その許可の状態（使った、失効した、実行が失敗した）にかかわらず、許可を断る。許可は、いまの確認が最新で、チケットが本人の返答待ち（`needsHuman`）のときだけ出せる。呼び出しの id（`toolUseId`）が空の呼び出しには、許可を使わない（消費もしない）
- 表示: 止めた操作の全文は、カード、ダイヤの右の面、GitHub のコメントの details のどこでも、文字を隠す・並べ替えるものだけを `\u{XXXX}` にして出す（`shared/printable.ts` の `escapeHiddenChars`: 改行以外の制御文字、DEL、双方向制御、ゼロ幅・見えない整形文字、異体字選択子、タグ文字、行・段落の区切り、普通でない空白、対にならないサロゲート。日本語などの普通の文字はそのまま出す）。URL のホストの中の ASCII 以外の文字は、さらに `escapeHostNonAscii` で `\u{XXXX}` にする。この 2 つをまとめた `escapeForDisplay` を、画面・コメント・説明が使う。許可の対象にする条件（入力が印字できる ASCII だけ）は変えない。`textContent` で描く。1 文の説明（`describeBlocked`）は、ホストが ASCII の通常のものでなければ「ASCII 以外の文字を含むホスト」と言い、展開（`$`、バッククォート）、シェルやインタプリタへのパイプ、ファイルへの出力（`>`、`-o`）、別のリポジトリ（`--repo`）、ファイルを送る・読む指定があれば、文の末尾の「（注意: …）」で伝える。コマンドに宛先（URL のホスト）が 2 つ以上あるときは、1 つに決めず「複数の宛先（a、b）」と見つけたものを全部挙げる
- 記録の保持: `state/denials.jsonl` と `state/grants.jsonl` は、`RECORD_RETENTION_DAYS`（30 日）を過ぎた記録を、`GrantSession.open` のときに、一時ファイルに書いて置き換える形で書き直して捨てる。渡していない・使っていない分が残っている許可は、古くても捨てない。止めた操作の記録は、30 日を過ぎると消えるので、それより長く待たせた確認には、許可の選択肢が出なくなる
- **既知の隙（許可が保証しないこと）**: 許可が通すのは、見せた 1 回の呼び出しだけで、分身が外にデータを出す手段を防ぐものではない。レビューで確かめた、いまのガードが止めない（許可なしで通る）手段の例: URL にデータを載せた GET リクエスト、Python や Node のネットワーク機能を使うスクリプト、WebFetch、別の git リモートへの push。許可の文面とこの章は、これらを防ぐとは書かない（「この操作 1 回で何を足すか」の範囲）。直す案（未着手。この変更では直さない）: (1) サンドボックスのネットワークの許可ホストの一覧を設ける、(2) 分身用の GitHub の身元（マージ権限を持たない GitHub App）を使う（8.2、README の「分身用の GitHub App」）

### 9.4 予算

- 実行ごとのトークン数と費用を記録する
- `monthly_budget_usd` に達したら、実行を止めなければならない（MUST）。1 回の実行は `run_budget_usd` までにする
- 「分身に聞く」（15 章）の 1 回の質問も、`runs.jsonl` に費用を残し（`role: chat`、`stage` は無い。`ticket` は `chat`）、今月の使用額に数える。今月の予算に達していれば質問を断り、残りが $0.5 より少なければ残りの額を 1 回の上限にする。実行中に聞くと、その実行の費用（今月の使用額の増え分）にも数える。打った文の振り分け（11.3、`interpretReply`）も同じ扱い（`role: chat`、`ticket: chat`、同じ予算の確認と 1 回の上限）。1 回の質問の上限は実行の予算とは別に決める

## 10. AI レビュー

### 10.1 対象と入力

| ゲート     | 入力                                                | 判定                                                                 |
| ---------- | --------------------------------------------------- | -------------------------------------------------------------------- |
| ③ 選択     | 本当の課題、解決策の候補と比較、推奨する解、profile | `approve` / `revise`（② に戻す）/ `escalate`                         |
| ⑤ レビュー | 差分、テスト結果、動作確認の結果、③ の判断          | `approve` / `revise`（④ に戻す）/ `reselect`（② に戻す）/ `escalate` |

⑤ の `approve` は、あわせて `human_review`（`not_needed` / `needed`）、`human_review_reason`（1 文）、`look_at`（`{file, lines?, why}`、`needed` なら 1 件以上）を返さなければならない（MUST）。マージの前に人が見るべきかの判断で、実装役には任せない（7.7）。コメントには、印に `head=<レビューした sha>` と `human_review=...` を、理由と場所は印の隣の `twin:review-detail` と本文の「人が見るべきか」に書く。

⑤ のレビュアーは、変更が意味のあるまとまりにどう分かれるかを `review_groups`（`{title, summary, files[]}` の配列。「これらのファイルは、この理由で一緒に変わった」）にも書く（任意。承認しない判定でも書く）。`title` は 40 文字まで、`summary` は 1〜2 文（200 文字まで）の、声に出して読める短い日本語、`files` は差分のパスで、変更ファイルはどれもちょうど 1 つのまとまりに入れるよう指示する。エージェントの文なので、本体が境界で確かめる（`parseReviewGroups`）: 配列でなければ空、壊れた要素は落とし、長さと件数（20 グループ、1 グループ 200 ファイル、パス 500 文字）は切り詰める。スキーマは要素の形を説明するだけで、`required` や `additionalProperties: false` で縛らない（縛ると、壊れた 1 要素で構造化出力の再試行が尽きて、ステージごと失敗する）。検証は `parseReviewGroups` だけで、壊れていてもステージは失敗にしない。レビューのたびに `state/review-groups.jsonl`（TWIN_HOME、0600）へ `{ticket, commentId, head, groups}` を書く（空でも書く）。ファイルはチケットごとに最新の 1 行だけを残し、一時ファイルへ書いてから置き換える。読むときは、オブジェクトでない行や形の違う行を捨てる。GitHub のコメントには書かず、読み取り専用の相談（15 章）の文脈にも入れない。画面に返すときは、実際の差分と突き合わせる（14 章 `ticketDiff`）。

### 10.2 検証の証拠

- ⑤ の成果には、実行したテストのコマンドと結果（証拠）を書かなければならない（MUST）
- reviewer は自分でもテストを実行する。証拠が無く確かめられなければ「未検証」と明記する
- テストや確認の基準を、通すために変えてはならない（MUST NOT）。変えていれば reviewer は `revise` にする

### 10.3 手順

1. reviewer が判定と指摘を返す（構造化出力）
2. `revise` なら lead が対応し、再び reviewer に回す
3. `review.max_rounds` 回で合意できなければエスカレーションする
4. 判定と指摘は Issue にコメントする

### 10.4 チケットの要約（ticket_summary）

各ステージのリード（① から ⑥）は、最後の JSON に `ticket_summary` も書く（任意）。「このチケットが何か」を、声に出して読める話し言葉の日本語（です・ます）で 1〜2 文、200 文字まで。何のための件かと、分かっていれば原因か方針を 1 句。Markdown、ID、パス、URL は、無いと伝わらないときだけ。そのステージの差分ではなく、チケット全体を毎回書き直す。いまの状況（進み具合、PR、本人への確認）は書かせない。それは本体が決まった文で付ける（15 章）ので、古くなったり、作り話が混ざったりしない。

エージェントの文なので、本体が境界で確かめる（`parseTicketSummary`）: 文字列でなければ捨て、あらゆる空白（改行、行・段落の区切り、全角や不間断の空白、CR）の連なりを空白 1 つにして 1 段落にし、200 文字で切り、空なら捨てる。スキーマは説明（`description`）だけにして、`type`・`required`・長さの制約は付けない（`type: string` があると、文字列でない値で構造化出力の再試行が尽き、本体の確認に届く前にステージごと失敗する。`review_groups` と同じ）。保存に失敗しても、ステージは続け、失敗はログに残す。チケットごとに最新の 1 行だけを `state/ticket-summaries.jsonl`（TWIN_HOME、0600）へ `{ticket, text, stage, at}`（書いたステージと時刻）で残し、一時ファイルへ書いてから置き換える。読むときは、形の違う行を捨てる。GitHub のコメントには書かず、読み取り専用の相談（15 章）の文脈にも、返答の振り分けの入力にも入れない。画面には `getTicket` の `summary`（`{text, stage, at}`、無ければ省く）で返す。読めなくても、チケットは返す。

## 11. エスカレーション

### 11.1 条件

1. `escalation.always` に当たる操作
2. AI 同士で合意できない（10.2）
3. lead が自分の判断の確信度を `low` とし、かつ元に戻せない（`decision.reversible` が `true` でない）。元に戻せて試せる選択は、確信度が `low` でも聞かずに決め、理由を残す
4. 前提が崩れた。とくに「やらない」と結論する場合
5. 予算の上限、`max_turns` の上限
6. マージの前の確認（7.7）。理由は `merge`（マージしてよいか）、`merge_head`（承認のあとにコミットが増えた、承認の記録が無い）、`merge_blocked`（マージ先が違う、コンフリクト、未コミットの変更、確認コマンドやチェックの失敗、PR が複数など）、`review_blocked`（レビューの前に、作業用コピーが PR や GitHub のベースと違った）。印に、見せた head を `head=<sha>` で付けることがある

好みで決まる分岐は、理由を残したうえで lead が決める（エスカレーションしない）。

### 11.2 形式

Issue に次の形式のコメントを書き、`twin:needs-human` を付ける。アプリは見出しと「N. 選択肢」の行を読み戻して表示する（`prompts.ts` の `escalationComment` と `renderer/escalation-view.ts`）。

```markdown
<!-- twin:escalation id=e-xxx reason=disagreement -->

### 判断をお願いします

**（何を聞かれているかの 1 行。30 文字まで）**

#### 背景

（この判断が要る状況。3 文まで）

#### 質問

（本人に決めてほしいこと）

#### 選択肢

1. 案 A: …（推奨）
   - 選ぶと: （選んだ後に起きること）
   - 入力が必要: （本人に結果を貼ってもらう選択肢だけ。何を貼るか）
2. 案 B: …
   - 選ぶと: …

#### 推奨の理由

（推奨がある場合だけ）

#### 見てほしいもの

- [PR #2](https://github.com/…)

<details><summary>`curl` で raw.githubusercontent.com にアクセスしようとしました</summary>…</details>

返信で番号か方針を書いてください。
```

- 公開リポジトリでは他人も Issue とコメントを書ける。twin は本人（gh でログインしているアカウント）が作った Issue だけを実行・引き受けし（他人の Issue は `failed` にして理由を出す。本文を後から書き換えられるため）、エージェントのプロンプトに入れるコメントは本人のものだけにする。ただしエージェントのシェルは `gh issue view` や `gh pr view` で他人の文章を読めるので、リポジトリの Interaction limits（Settings → Moderation → Interaction limits）を collaborators only にする。最長 6 か月で切れるので、更新が要る
- 印は 1 行目に書く。印を信じるのは gh でログインしている本人のコメントだけで、他人が書いた印つきのコメントは人のコメントとして扱う
- `<details>` は止めた操作。見出し（`<summary>`）は平易な 1 文の説明、中身は生のコマンド。中身の `</details>` などはエスケープして書く。アプリは見出しと中身を読み戻し、相談の画面の「止めた操作」に出す（古い形式の固定の見出しなら、コマンドと印の `reason` から説明を作り直す）
- AI が書く相談の決まり（`ESCALATION_GUIDE` とスキーマ）: `headline`（必須、1 行、30 文字まで。ホームの本人の番の行に出る）、背景は 3 文まで、説明の無い略語や「仮説 A」のような呼び名を使わない（候補を指すなら背景で (A) …、(B) … と先に説明する）、選択肢は単独で意味が通る、本人に手を動かして結果を持ち帰ってもらう選択肢は `needs_input: true` と `input_hint`（何を貼るか）を付ける。`isEscalation` は `headline`（空でなく 1 行）と、`needs_input` のときの `input_hint` を確かめる。30 文字を超える `headline` は、書くときに切る（相談を捨てて代わりの確認にしない）。見出しの無い古いコメントは、質問の最初の 1 文を 30 文字で切って見出しにする
- AI が確認を書かなかったときにアプリが組み立てる確認（`core/escalation-fallbacks.ts`）は、画面（駅の線と記録）と同じ呼び名（課題・解決策・選択・実装・レビュー・共有）を使い、円数字や内部の事情（「説明が返っていない」など）を出さない
- 止めた操作の選択肢は、許可できない種類（`deploy`、`payment`、`data_deletion`、`merge_to_base`）では「この操作なしで続けさせる」「自分で実行してから続けさせる」「方針を書いて指示する」。分身は承認されても止めた操作を実行しない。許可できる種類（`external_send`。ただし、`/usr/bin/curl` の固定した 1 コマンドだけ）では、「許可する（分身が実行して続ける）」「この操作なしで続ける」「方針を書いて指示する」で、許可は本人が全文を見た 1 件を 1 回だけ分身が実行する（9.3.1）。推奨を付けるときは、その理由（`推奨の理由` の節）を書く。推奨が無いときは、理由の節も書かない
- ガードが止めた操作は、分身が何と報告しても必ず本人に聞く。分身の報告（`blocked_actions`）は、本人に見せる説明になるだけで、聞くかどうかには関わらない（`core/blocked-decision.ts` の `attachReports`）。操作は実行されず、承認も記録されず、ガードの規則も変わらない。止められたとき、分身には操作の番号と次を伝える（`denialMessage`、`systemAppend`）: 操作は実行されていない、どんな形でも再試行しない、同じ宛先に届くことや同じデータを送ることを別の道具やコマンドでもしない、その操作が要らない部分の作業は続ける、最後の出力の `blocked_actions` に操作ごとに 1 件（`ref`、`purpose`＝したかったこと、`needed`＝成果が今もその操作に頼っているか、`without`＝無しで進めると何が起きるか）を書く。同じことを別の方法で済ませるよう促す文は書かない。ガードを回り込まないための既存の規則は、そのまま残す
  - `blocked_actions` は任意。`instead`（既にしたこと）と `recommend`（`without` だけ）も書けるが、どちらも説明用。形の崩れた項目は捨てる（説明が無いものとして、今までどおり聞く）。報告は番号（`ref`）で止めた操作に結びつける。同じ番号が 2 回以上ある報告、止めた操作に合わない番号の報告は、読まない（説明なしで聞く）。読む件数には上限がある（`MAX_BLOCKED_REPORTS`）
  - 聞くときは、質問に止めた操作を平易な 1 文（`describeBlocked`）で挙げ、`#### 分身の説明` の節に、操作ごとの「したかったこと」「代わりにしたこと」（要るなら「操作なしで進めると」）を書く。分身の文章は信頼しない: 秘密を伏せ、200 文字で切り、改行をなくし、`<` を全角にする（印、`<details>`、見出し、番号付きの行を作らせない）。さらに `@`（通知）、`[` `]`（画像とリンク）、`://` と `www.`（URL の自動リンク）を全角にする。リポジトリが公開でも、分身の文章で誰かに通知が飛んだり、画像やリンクが出たりしない
  - 勧める案: 分身の報告が勧められるのは「この操作なしで続けさせる」（選択肢 1）だけ。「自分で実行してから続けさせる」は、分身の言い分では勧めない（`recommend` が `without` 以外なら、勧める案なし）。分身の報告に基づく推奨は、コメントでは「（分身のおすすめ）」、画面では「分身のおすすめ」と出し（`recommended_by: 'twin'`）、ステージの出力から決める推奨（「（推奨）」「おすすめ」）と区別する。報告が無いときの推奨は、これまでどおりステージの出力だけで決める
  - 止めた操作の 1 文（`describeBlocked`）: データを送るコマンドを「アクセス」とは言わない。curl / wget が送信の印（`-d`、`--data*`、`-F`、`-T`、`--json`、`--upload-file`、`--post-data`、`--post-file`、`-X POST|PUT|PATCH|DELETE` など）を持つときは、「…に送信しようとしました」と言い、引数がファイルを読む（`@path`、`-T path`）ならそのファイル名を挙げる（「ファイル `.env` の中身を送信しようとしました」）。別のコマンドが機微そうなファイル（`.env`、key、token、secret、credentials など）を読んでいるときは、その名前を挙げて、中身が送られる可能性があると言う。送信の印が無い要求だけ「アクセス」と言う。ファイル名は `[\w./~+-]` の文字だけ書く（通知や記法を持ち込ませない）。文面だけの変更で、ガードが止めるかどうかは変わらない
- 本人の返答を検出したら、`twin:needs-human` を外して実行を再開する
- 返答は Feedback としても記録する（12 章）

### 11.3 打った文での返答（interpretReply）

本人は選択肢を押す代わりに、1 文を打って答えられる。1 つの入力に、いまの相談への答え・分身への質問・手順の変更の依頼が入りうるので、core がモデルを 1 回呼んで、どれかを決める（`core/reply-routing.ts`。道具なし、MCP なし、1 ターン、時間切れ、費用の記録は「分身に聞く」と同じ `core/readonly-model.ts`）。決めるだけで、何も送らない。

- 入力は、チケットの id、本人が見ていた確認のコメントの id、打った文（20000 文字まで。出力を貼る返答があるため。モデルには先頭 1000 文字だけを、省略した文字数を囲んだデータの中に書いて渡し、送る返答は全文）、任意の `direction`（true なら、モデルを呼ばず、選択肢を選ばない方針として渡す）。型と大きさは core の入口で確かめる（MUST）。GitHub から読み直して、いまの確認が違う、または返答待ちでなければ、モデルを呼ばずに `{kind: 'stale'}` を返す
- 結果は次のどれか: `answer`（`interpretationId`、`option`、`optionLabel`、`understood`。送る文は返さない）、`direction`（`interpretationId`、`understood`。選択肢を選ばず、打った文を方針として渡す。下の「方針として渡す返答」）、`changed`（`notice`。確認のコメントの選択肢が、core が出したときの記録と違う）、`needs_button`（`option`、`understood`、`notice`。返答は返さない）、`later`、`question`、`procedure`（どれも `understood` だけ）、`unclear`（分身の聞き返しとして見せる、プログラムが決めた `question`）、`stale`。`question` と `procedure` は、画面が打った文をそのまま「分身に聞く」（15 章）に送る（手順の変更の提案は、そちらが検証して出す）。`later` はこの相談を答えずに残す
- 打った文が番号だけ（前後の空白を除き、半角か全角の数字、末尾に `.`・`。`・`番` を付けてよい）なら、モデルを呼ばずにプログラムがその番号の選択肢として扱う（費用もかからない）。そのあとの確かめ（選択肢があるか、言葉で選べるか、入力が要るか）はモデルの出力と同じ。また、打った文が番号で始まり（番号のあとが `番`・`.`・`。`・`)`・`、`・`で`。「3 時間後に」のような文は番号とみなさない）、モデルが別の番号を選んだときは、取り違えて実行しないよう、選択肢を決めずに `unclear`（`which_option`）にする
- 番号のあとに文が続く入力（「3 道具を使わずに書き直して」）で、その番号が書いて答える選択肢（入力が要る、「方針を書いて指示する」「…を書く」）で、言葉で選べるなら、モデルを呼ばずにプログラムが決め、番号のあとの文を入力として渡す（数や量を言う「3 時間後に」は番号としない）。選択肢が読み取れない相談（古い形式、手書き）は、番号だけの文を除き、モデルを呼ばずにどの文も方針になる
- **方針として渡す返答（`direction`）**: 本人の文が、どの選択肢も選ばず、この相談について分身に方針を伝えるもののとき（モデルが `{"kind":"direction"}` を返す、または本人が「この文をそのまま方針として渡す」を選ぶ）。以前のパネルの「方針を自分の言葉で書く」にあたる。返答の文は、1 行目にプログラムが書く固定の文（`選択肢は選ばず、この文を方針として渡します`）、空行、そのあとに打った文そのまま（`composeDirection`）。返答を読むどの処理も、1 行目か全文しか見ない（着地の `parseLandingReply` は 1 行目が「番号」か「番号. 選択肢の名前」のときだけ選択肢と読み、そうでなければ「直す」または「再レビュー」に倒れる。PR の作り直しの合図はアプリが記録した「もう一度試す」の答え、許可は返答の全文が「番号. 許可する…」と一致すること、答えの記録の選択肢の番号は 1 行目の「番号. 文」）ので、打った文が `1. マージする`、`1`、`許可する`、`もう一度試す`、コードの囲み、複数行のどれでも、選択肢の選びとは読まれない（`test/reply-direction.test.ts`）。`understood` は固定の文。`answer` と同じ、預かった id・5 秒の取り消し・`sendTypedReply` の経路で送る（送る前に、いまの記録でも方針を渡せる確認かを確かめる。違えば `no_direction`）
  reason ごとの扱い（`directionRoute`。表は `shared/reply-policy.ts` の `DIRECTION_POLICY`。`REASON_POLICY` の reason をすべて決め、1 つずつ理由を持つ。根拠は、返答のあとの次の実行が、返答の中身を読むのか、返答があることだけで動くのか）。「方針として渡す」は、分身が返答の全文を読むだけで、プログラムが返答から決めることが無い reason だけ。
  - 渡さず、書く選択肢の形で渡す: `merge`・`merge_blocked`（着地は 1 行目が選択肢でなければ「直す」に倒れ、書いた文を修正の依頼にするので、「直してほしい点を書く」に入力として渡す）、`pr_failed`・`pr_closed`（「もう一度試す」と「再オープンした」以外の返答では、分身が返答を受け取って動くまで PR を作らない。「方針を書いて指示する」を選んだ返答だけが、方針を持った実装のやり直しとして読まれるので、そこに入力として渡す）、`disagreement`（指摘の回数が数え直しになるのは、選択肢を選んだ返答のあとだけなので、「方針を指示する（返信に書く）」に入力として渡す）。どれも `answer` で、`understood` は「2（方針を書いて指示する）として受け取りました」の形。その選択肢が出ていなければ固定の聞き返し
  - 渡さず、固定の聞き返し: `merge_head`（選択肢でない返答は文を読まず再レビューに倒れるだけ）、`investigation_widen`（選択肢を選ばない返答は、広げず、読まれずにまた聞かれる。「機能として進める」はボタン、「報告だけで終える」は、そう打つか番号で、と選択肢を挙げて聞き返す）、`review_gap`（選択肢を選ばない返答は、読まれずにまた聞かれる。2 つの選択肢を挙げて聞き返す）。表に無い reason も渡さない（プログラムが何を読むか分からないため）
  - 方針として渡す: 許可の確認（`open_pr`、`merge_to_base`、`deploy`、`payment`、`data_deletion`、`external_send`）と `request_cap`（許可は、アプリが記録した「許可する」の返答からだけ作られ、方針の返答は分身に伝わるだけ）、`agent`・`low_confidence`・`wontdo`・`no_route`（分身が全文を読む）、`review_blocked`（次の実行が PR と作業用のコピーの実際の状態を読み直す）、`reviewer`（レビューをやり直す。承認は返答では作られない）、`max_turns`（返答は上限を変えず、同じステージを返答を伝えてやり直す）。記録が無い確認（reason が分からない）も、選択肢が読み取れない相談と同じく方針として渡す
  - 返答の存在だけでは何も決めない。返答のあとにプログラムが選択肢で動くのは、次の「選んだ選択肢の読み方」で読めたときだけで、読めなければ何もせず、また聞く（`test/reply-option-decides.test.ts` が、本物の orchestrator で確かめる。`test/reply-direction-downstream.test.ts` は、方針を渡す reason が、ゲートの先に進まず分身が文を受け取ることを確かめる）
  - **選んだ選択肢の読み方**（`core/chosen-option.ts` の `chosenOption`）: その reason の最後の確認について、core の記録（`state/consultations.jsonl`）に、同じチケット・コメント id・reason の記録があり、`labels` を持つこと。確認とは、記録があるものだけで、記録の無い印のコメント（分身も本人の名前で書ける）は、確認の途中に挟まっていても数えない。`labels` が無い古い記録（`labels` を残す前に出した確認）は、選んだことにならないので、本人の返答待ちの古い確認は、この reason ではもう一度聞かれる（移行はしない。安全な側に倒れるだけ）。本人の返答は、その確認より後で次の確認より前の、本人の返信のうち、次の順で読む。(a) アプリの答えの記録（`state/answers.jsonl` の `option`、同じ確認と同じ返信のもの）があり、返信の 1 行目が「番号. 記録した文面」のままのもの（あとで書き換えられていれば使わない）。複数あれば最後のもの。あとから本人の補足のコメントや、分身が書いた返信が続いても、(a) があれば (a) を使う。(b) (a) が無いときだけ、最後の返信の 1 行目が「番号. 記録した文面」に一致するとき（末尾の「（推奨）」は外す）。(b) は `recorded: false` で、Issue に直接書かれた返信は、分身も本人の名前で書けるので、決まりを緩める効果は (a) だけを認める（下の表）。本文の自由な文、分身が書いた文面、本人以外の返信は、選んだことにならない。アプリが答えを送る処理（ボタンの `answerTicket`、打った文の `sendTypedReply`、「PR を作って続ける」）は、いまの確認の選択肢の行に答えが一致したときだけ `option` を記録する。投稿の途中で落ちて、途中の記録だけが残った返信は (b) として読む（`recorded: false`。決まりを緩める効果は働かず、また聞く）。「PR を作って続ける」の返答は選択肢の行ではないので `option` は付かず、どの効果にも使われない（PR は作り済み）
  - **効果ごとの、記録の要否**（`orchestrator.ts` の `recordedChoice` と `chosenFor`）。決まりを緩める効果（確認を飛ばす、閉じた PR を通す、操作を再試行する、数を数え直す、調査を広げる）はアプリの記録（`recorded`）を要る。狭める効果だけ、1 行目の一致（記録なし）でも認める:

| 効果                                                                  | アプリの記録を要るか    | 1 行目の一致だけ（記録なし）を認めるか | 理由                                                                                          |
| --------------------------------------------------------------------- | ----------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------- |
| `investigation_widen`「機能として進める」: 調査を機能に広げる         | 要る（広げるのは 1 回） | 認めない                               | 広げるとコミット、push、PR が許される                                                         |
| `investigation_widen`「報告だけで終える」: 結果共有へ進む、戻りを断る | 要らない                | 認める                                 | 広げない側で、何も緩めない                                                                    |
| `review_gap`「変更を捨てて調査として報告する」: レビューを飛ばす      | 要る                    | 認めない                               | レビューを通さずに次へ進む                                                                    |
| `pr_closed`「方針を書いて指示する」: 閉じた PR を聞かずに通す         | 要る                    | 認めない                               | 閉じた PR（本人の判断かもしれない）を受け入れる                                               |
| `pr_failed`「もう一度試す」、`pr_closed`「再オープンした」: 再試行    | 要る                    | 認めない                               | PR を作る操作の再試行と、リードの実行の省略（`prRetryRequested`。以前は文面の照合だけだった） |
| `disagreement`: 指摘の回数を数え直す                                  | 要る                    | 認めない                               | 回数の上限（`review.max_rounds`）が外れる（毎回書かれると、上限が効かなくなる）               |

- 返答のあとの、reason ごとのプログラムの動き（`REASON_POLICY` の全部）:

| reason                                                                            | 返答のあとにプログラムがすること                                                                                                                                                                                                             | 何に依るか                               |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `merge`、`merge_head`、`merge_blocked`                                            | 着地（7.7）が返答の 1 行目を読み、マージ、直す、再レビュー、終えるを決める                                                                                                                                                                   | 1 行目の選択肢（マージはアプリの記録も） |
| `open_pr`、`merge_to_base`、`deploy`、`payment`、`data_deletion`、`external_send` | 許可は、アプリが「許可する」を送ったときの記録（9.3.1）からだけ作る。「この操作なしで続ける」は、記録した番号の答えだけが断った扱いになる（9.3.1）。ほかは同じステージを返答を伝えてやり直す                                                 | 答えの記録の `option`                    |
| `request_cap`                                                                     | 同上（断った扱いは記録した番号だけ。ほかは返答を伝えてやり直す）                                                                                                                                                                             | 答えの記録の `option`                    |
| `agent`、`low_confidence`、`wontdo`、`no_route`                                   | 同じステージを返答を伝えてやり直す。プログラムは返答の中身を読まない                                                                                                                                                                         | なし（分身が読む）                       |
| `review_blocked`                                                                  | 同じステージを返答を伝えてやり直し、PR と作業用のコピーの実際の状態を読み直す                                                                                                                                                                | なし（実際の状態）                       |
| `reviewer`                                                                        | レビューをやり直す。承認は返答では作られない                                                                                                                                                                                                 | なし                                     |
| `disagreement`                                                                    | アプリで選択肢を選んだ記録があるときだけ、指摘の回数を数え直し、レビューを続ける。ほかは数え直さず、上限の確認をまた出す                                                                                                                     | 答えの記録（上の読み方）                 |
| `max_turns`                                                                       | 同じステージを返答を伝えてやり直す。「同じ段階をもう一度進める」は上限を変えない（上限は設定 `max_turns` で、本人が変える）。再実行は 1 回の実行の費用の上限（`run_budget_usd`）まで使うので、ボタンだけにしてある                           | なし                                     |
| `review_gap`                                                                      | アプリで「変更を捨てて調査として報告する」を選んだ記録があるときだけ、レビューなしで次のステージへ進む。ほかはまた聞く                                                                                                                       | 答えの記録                               |
| `investigation_widen`                                                             | 「機能として進める」（アプリの記録。1 回だけ）を選んだときだけ、調査を機能に広げる。「報告だけで終える」を選んだときは、結果共有へ進み、結果共有のリードが実装に戻りたいと言っても聞き直さない。ほかは、次の実行で戻りを求められたらまた聞く | 選んだ選択肢                             |
| `pr_failed`                                                                       | アプリで「もう一度試す」と答えた記録があるときだけ、実装をやり直さず PR を作る。ほかは、実装の最初に PR を作らず、実装のあとで作る                                                                                                           | 答えの記録                               |
| `pr_closed`                                                                       | アプリで「方針を書いて指示する」を選んだ記録があるときだけ、閉じた PR を聞かずに実装をやり直す（そのあとでまた聞く）。「再オープンした」（アプリの記録）は PR の今の状態を確かめる。ほかは閉じたままならすぐまた聞く                         | 答えの記録と、GitHub の PR の状態        |

- モデルが返せるのは種類と選択肢の番号だけで、`<<<TWIN_REPLY` と `TWIN_REPLY>>>` の間の 1 行の JSON（`answer` は `kind`・`option`・`input`（入力の先頭 200 文字まで）、`unclear` は `kind`・`why`、`direction`・`later`・`question`・`procedure` は `kind` だけ）に限る。`why` は `which_option`・`need_input`・`not_understood` のどれかで、本人に見せる聞き返しの文は、その種類に対してプログラムが決めた文を使う（モデルが書いた文は見せない。相談の文字に仕込まれた指示が、分身の言葉として届かないため）。前後の文、決まっていないキー、複数のブロック、1000 文字を超える出力、JSON でないもの、相談に無い番号は、例外にせず `unclear`（プログラムの聞き返し）にする。選択肢の番号が整数でない出力（`"1"` など）は、`not_understood`。モデルの呼び出し自体の失敗、時間切れ（返答の振り分け用の文）、今月の予算切れは、「分身に聞く」と同じく例外（分かる文で断る）
- 読むだけのモデル呼び出し（「分身に聞く」と返答の振り分け）は、同時に 1 つだけ（`core/readonly-model.ts` の `ModelLock`）。動いている間に始めようとしたものは、予算の確認もモデルの呼び出しもせずに、`busy` の例外（画面に出せる文）で断る。予算の確認は鍵の中で行うので、並んだ 2 つが同じ残りを見て両方通ることはない
- 送る返答の文は、プログラムが組む。画面には返さず、core のメモリに、推測できない id（UUID）つきで預かる（10 分で切れ、1 回だけ使え、同じチケットで新しく振り分ければ前のものは捨てる。数の上限あり）。1 行目は「番号. 選択肢の文」（answerTicket が選んだ番号を記録するのと同じ形）で、本人が打った文をそのまま添える（入力が必要な選択肢は、貼った文字と同じコードの囲みで。番号だけの文には添えない）。モデルが抜き出した `input` は、入力が要る選択肢に入力があることと、打った文の一部であること（空白の違いは無視）の確認にだけ使い、送らない。入力が要るのに空は `unclear`（`need_input`）、打った文に無い入力は `unclear`（`not_understood`）
- 書く選択肢は、記録が無い確認でも、プログラムが知っている文面（方針を書いて指示する、方針を指示する（返信に書く）、方針を書く、直してほしい点を書く）と完全に一致するときは言葉で選べる（実行を伴わず、書く欄がボタンでは選べないため）。文面が表に無い書く選択肢を、記録が無い確認で選ぼうとしたときは、選びとしては読まず、方針として渡す（固定の文で言う）。確定のボタンが無い選択肢（許可の記録が無い確認に書かれた許可の文面を含む）に `needs_button` は返さない（固定の聞き返し）。`needs_button` は、ボタンがある選択肢にだけ返す
- `understood` は、プログラムが選んだ選択肢の番号と文から作る 1 文（「2（マージしないで終える）として受け取りました」）。モデルの文は使わない。画面は、これと `optionLabel` を本人に見せ、短い取り消しの間を置いてから `sendTypedReply(id, interpretationId)` を呼ぶ（取り消すなら `cancelTypedReply`）。**打った文の返答は、`sendTypedReply` だけで送る**（MUST）。`answerTicket` は、ボタンなどで本人が明示して選んだ答えの経路で、打った文を渡す経路ではない。`sendTypedReply` は、送る前に GitHub と core の記録を読み直し、同じ確認がまだ返答待ちか（違えば `stale`）、選択肢の文面が変わっていないか（`changed`）、その選択肢がいまの記録でも言葉で選べるか（`button_only`）を確かめ、許可の番号を付けずに `answerTicket` と同じ内部の処理で書く。知らない、期限切れ、使用済み、別のチケットの id は `unavailable`。これらは型のある例外（`TypedReplyError` の `code`）で、画面は文を出し分けられる。これで、「言葉では選べない選択肢」は、画面の振る舞いに頼らず core が守る（画面が文を書き換えて送る経路に、打った文の返答が乗らない）
- 画面の流れ（`renderer/reply-flow.ts`。ホーム、ダイヤの右の面、「PR を見る」で 1 つ。DOM に依存しない。状態の欄は `conversation-view.ts` の `statusSlot`、渡してよい場所の判定は `place-shown.ts`）: 打った文を `interpretReply` で振り分け、結果ごとに — `answer`・`direction`: 分身が `understood` を言い、「5 秒後に分身に渡します」と数える。文を打つ場所は 3 つ（ホーム、ダイヤの右の面、「PR を見る」。`Place`）で、`submit` は打った場所を持つ。数えている間の動き（分身が受け取った内容 `understood`、「N 秒後に分身に渡します」、「取り消す」、読み取り中・渡している最中の文）は、打った場所の入力の真上の 1 か所（状態の欄）にだけ出す。スクロールする会話、相談の本文、指摘の一覧の中には置かない（長い文や一覧が、数える行と「取り消す」を画面の外へ押し出さない）。数えている返答を渡せるのは、打った場所で、その画面が出ていて、ウィンドウが見えていて、その入力と状態の欄が画面の中に全部収まっているあいだだけ（`isShown(key, place)`。ホームなら先頭の相談、面ならその面の相談、「PR を見る」ならその画面の相談。15 章）。同じ相談がほかの場所に出ていても、そちらでは渡さず、数えを引き継がない。その場所を離れる（「PR を見る」を閉じる、画面を移る、別のチケットを選ぶ、設定の画面を開く、ウィンドウが見えなくなる）、「あとで」を押す、出ている相談が変わるときは、`cancelTypedReply` を呼んで捨て（何も送らない）、打った文を元の所に戻し（入力の下書き。「PR を見る」の指摘は、一覧にそのまま残る）、そう言う（会話に残るので、戻ったときに読める）。数えているあいだ、ホームの列は、その相談を先頭に固定する。数は 1 秒ごとに減る。「取り消す」を押すか、「取り消して」「やめて」と打つと、`cancelTypedReply` を呼んで送らない。数えているあいだは、1 秒ごとに、読み取りを待ったあとと 0 になったときにも、見えているかを確かめ、見えなくなっていたらその場で捨てる。本人が打った長い文は、会話では先頭の 3 行（240 文字まで）と「全文」の切り替えにする。0 になったら、相談がまだ同じなのを確かめて `sendTypedReply` を呼び、成功したら相談を 1 行に畳んで次を出す。送れなければ、断りの文（`TypedReplyError` の文）を分身の一言として言い、相談は残して読み直す。`needs_button`: `notice` を言い、その選択肢の確定のボタンが相談に出る。`later`: 相談の列の後ろへ。`question`・`procedure`: 打った文を `askTwin` に送り、答え（手順の変更のカードを含む）を会話に載せる。`unclear`: `question` を分身の言葉として出し、打った文は入力に戻す（まとめた相談で選択肢を選ぶ文を受けないときも、入力に戻す）。`stale`・`changed`: そう言って相談を読み直す（`changed` は全選択肢にボタンを出す）。モデルが使えない・予算切れ・時間切れ・読み取り中（`ModelBusyError`）: その文を分身の一言として出し、打った文は入力に戻し、一言に「この文をそのまま方針として渡す」を 1 つ付ける（押すと `interpretReply(…, direction: true)`、モデルを呼ばない）。同じ文が 2 回続けて `unclear` のときも、2 回目の聞き返しに同じものを付ける。送れなかった（`sendTypedReply` の失敗、取り下げ）ときも、打った文は入力に戻す。入力の打ちかけは、相談ごと（確認のチケットとコメントの id）に flow が持ち、ホームと面で同じ相談なら同じ文。答えている最中（まとめた相談を送っている最中）は、入力はどの相談にも向けず、文は「分身に聞く」に行く。打った文の返答を `answerTicket` に渡すことは無い。数えている途中や読み取り中に、同じ相談を別の画面から答える・相談が変わるときは取り下げる。まとめた相談では選択肢を選ぶ文を受けない（15 章）
- 言葉で選べない選択肢（`shared/reply-policy.ts` の `REPLY_POLICY`。`REASON_POLICY` の reason をすべて決める。足したら型とテストが落ちる）: 実行を伴う選択肢は、モデルが選んでも `needs_button` にして、ボタンだけで確定させる（MUST）。見分けは、core の相談の記録（`state/consultations.jsonl`）の reason と、その reason の確認をプログラムが組んだときの文面だけで行う。コメントの印の reason は誰でも書けるので使わず、記録が無い（別の Mac、古い確認）か、印と記録の reason が違えば、すべてボタンだけ。表に無い文面もボタンだけ（既定は拒否）。記録に `labels` があり、いまのコメントから読み戻した選択肢の文面と違うとき（コメントが書き換えられた）は、モデルを呼ばず `{kind: 'changed', notice}` を返し、何も文では選ばせない（番号だけの文も同じ）

| reason                                                                            | 言葉で選べる                                                                                                               | ボタンだけ                                                        |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `merge`                                                                           | 直してほしい点を書く、マージしないで終える                                                                                 | マージする                                                        |
| `merge_head`                                                                      | もう一度レビューさせる、そのまま確認する                                                                                   | なし                                                              |
| `merge_blocked`                                                                   | 直してほしい点を書く、マージしないで終える                                                                                 | なし                                                              |
| `open_pr`、`merge_to_base`、`deploy`、`payment`、`data_deletion`、`external_send` | この操作なしで続ける、この操作なしで続けさせる、自分で実行してから続けさせる、方針を書いて指示する                         | 許可する（分身が実行して続ける）                                  |
| `request_cap`                                                                     | この操作なしで続ける、方針を書いて指示する                                                                                 | なし                                                              |
| `agent`、`low_confidence`、`wontdo`（分身が文面を書く）                           | すべて（ボタンだけの文面を除く）                                                                                           | なし                                                              |
| `review_gap`                                                                      | 種類を元に戻してレビューする、変更を捨てて調査として報告する                                                               | なし                                                              |
| `review_blocked`                                                                  | 分身に片付けさせる（もう一度）、自分で片付けてから続ける、方針を書く、確かめたので、もう一度実行する、直してほしい点を書く | なし                                                              |
| `reviewer`                                                                        | このまま進める、方針を指示する（返信に書く）                                                                               | なし                                                              |
| `disagreement`                                                                    | 実装役の案で進める、レビュアーの指摘に従う、方針を指示する（返信に書く）                                                   | なし                                                              |
| `no_route`                                                                        | 方針を書いて指示する、種類を変えてからやり直す                                                                             | なし                                                              |
| `max_turns`                                                                       | ここまでの内容で次に進める、方針を指示する（返信に書く）                                                                   | 同じ段階をもう一度進める                                          |
| `investigation_widen`                                                             | 報告だけで終える                                                                                                           | 機能として進める                                                  |
| `pr_failed`、`pr_closed`                                                          | 方針を書いて指示する                                                                                                       | もう一度試す、PR を再オープンした（アプリが PR を作る、確かめる） |

- 表の文面は、読み戻した文面（`escalationComment` で書いて `parseEscalation` で読んだもの。おすすめの印「（推奨）」「（分身のおすすめ）」は、`recommended` を付けたときに `escalationComment` が 1 つだけ足し、読み戻しが外す）と完全に一致するものだけ。選択肢の文面に印を書き込まない（二重に付くと、読み戻しが 1 つしか外さず、表と食い違う）。`test/reply-policy-roundtrip.test.ts` が、プログラムが書くすべての確認（着地、ガードの許可、`blockedEscalation` の各形を含む）を書いて読み戻し、表と突き合わせる。文面や reason を足して表を決めないと落ちる
- どの reason でも、ボタンだけの文面（マージする、許可する、もう一度試す、PR を再オープンした、同じ段階をもう一度進める、機能として進める）は、分身が文面を書く reason でも言葉では選べない。許可の選択肢は、止めた操作の記録がある番号でも言葉では選べない
- 分類器の入力と出力は、会話（`chat.jsonl`）にも GitHub のコメントにも書かない。費用だけを `runs.jsonl` に残す（9.4）

## 12. 判断基準とフィードバック

### 12.1 判断コメント

判断コメントは、選択肢の中から本当に選んだ判断だけに書く。出力に `decision` があり、他の候補が 1 つ以上あり、かつ ③ 選択のステージであるか、lead が `decision.notable: true` とした場合に、Issue に次の形式のコメントを書かなければならない（MUST）。それ以外のステージでは、判断コメントを書かない。

```markdown
<!-- twin:decision id=d-xxx stage=selection confidence=medium -->

### 判断: 案 B を採用

- 理由: …（profile の「まず簡単に作る」に基づく）
- 他の候補: 案 A（…のため見送り）、案 C（…のため見送り）

👍 / 👎 や返信でフィードバックをください。
```

### 12.2 profile.md

- 初期値は要件ヒアリングから作った下書き（コードのリポジトリには入れない）を、初回起動時に TWIN_HOME の `profile.md` へ写して使う
- 各項目に根拠（本人の発言、フィードバックの URL）を付けなければならない（MUST）。根拠のない推測を書いてはならない（MUST NOT）
- 毎回のプロンプトに全文を入れる

### 12.3 回収と反映

1. **回収**: 実行の開始時に、対象リポジトリの Issue から、判断コメントへの返信とリアクション（👍 / 👎）、エスカレーションへの返答を集める。`feedback.jsonl` に無いものを追記する
2. **反映**: 未反映のフィードバックがあれば、profile の更新案を作る。更新案の要約と元のフィードバックを、`feedback.jsonl` の該当行に記録してから `profile.md` を更新する
3. **参照**: プロンプトを作るとき、profile の全文に加えて、似た状況の過去のフィードバックを数件入れる

- profile を書き換えたら、変更点をログに残す。TWIN_HOME が git リポジトリならコミットする
- 👎 のフィードバックに理由が無い場合、次の関連する判断コメントで理由を尋ねてよい（MAY）

## 13. プレビュー

- チケットごとに、`preview.command` を `workspace_path` で起動する。`$PORT` には `preview.port_range` から空いている番号を割り当てる
- `ready_path` に応答が返ったら `running` とする
- 分身の「触ってみる」（Playwright）と画面のプレビューは、同じ開発サーバーを使う
- MVP では同時に動かすプレビューは 1 つ。チケットを切り替えたら、前のものを止めて新しいものを起動する
- `preview` の設定が無いリポジトリは、プレビューを出さない

## 14. ローカル API

> MVP（Electron）では、HTTP の代わりに main プロセス経由の IPC で同じ操作を提供する（`src/core/service.ts` の `CoreRpc`）。CLI を作るときに、同じ操作を HTTP か CLI のコマンドとして出す。

コアは `127.0.0.1:<api.port>` で次の API を提供する。CLI、Web 画面、Mac アプリはすべてこれを使う。

| メソッド | パス                       | 内容                                                        |
| -------- | -------------------------- | ----------------------------------------------------------- |
| GET      | `/api/tickets`             | チケット一覧（ステージ、要判断かどうか）                    |
| GET      | `/api/tickets/:id`         | チケットの詳細（ステージの成果、判断、エスカレーション）    |
| POST     | `/api/tickets`             | 課題から Issue を作る（`twin new`）                         |
| POST     | `/api/tickets/:id/run`     | 実行を始める                                                |
| POST     | `/api/tickets/:id/stop`    | 実行を止める                                                |
| GET      | `/api/tickets/:id/preview` | プレビューの状態と URL                                      |
| POST     | `/api/tickets/:id/preview` | プレビューを起動する（他は止める）                          |
| GET      | `/api/escalations`         | 本人の判断待ちの一覧                                        |
| GET      | `/api/profile`             | profile.md                                                  |
| GET      | `/api/runs`                | 実行の履歴、トークン数、費用                                |
| GET      | `/api/events`              | SSE。実行の進み具合、ステージの変化、エスカレーションを流す |

- 外部からの接続を受け付けてはならない（MUST NOT）
- 本人は返答をアプリで入力し、アプリがそれを本人のコメントとして Issue に書いて、実行を再開する（`answerTicket`）。Issue に直接返信しても同じに扱う。記録は Issue に一本化する（MVP）
- 実装の段階で本人の返答待ちで、ブランチは GitHub にあるのに PR が（閉じたものも含めて）無く、いまの相談の種類が PR の作成で答えになりうるチケットには、「PR を作って続ける」を出す（ダイヤの右の面と、ホームの相談のカード）。分身が書いた確認では、答えの代わりのボタンとして、そう分かる名前で出す。RPC `openPullRequestAndContinue` は、チケットの id だけを受け取る（7.4.1）
- `getTicket(id)` の `summary` は、10.4 の保存した要約（`{text, stage, at}`）。まだ書かれていないチケットには付けない。分身が書いた文なので、画面はテキストとして描画する
- `askTwin(question, history)` は「分身に聞く」（15 章）の質問を受け、答えを返す。`question` は 1000 文字まで、`history` は直前のやり取りの `{role, text}` を 10 件まで、1 件 4000 文字まで。型と大きさは core の入口で検証し、違えば断る（MUST）。`chatHistory()` は保存した会話の新しい 100 件を返す。どちらも GitHub に書かず、実行も承認もマージも起こさない
- `ticketDiff(id)` は「PR を見る」のための、チケットの作業ブランチの変更。チケットの id だけを受け取り（形式と repos は他の RPC と同じに検証する）、ブランチ名とベースは設定とチケットの番号から決める（エージェントが書いた値は git の引数にしない）。ベースブランチとの merge base から作業ブランチの先頭まで（PR が見せる三点の差分: `refs/remotes/origin/<base>...refs/heads/<branch>`）を、作業用のコピーの git（8.3）で、引数の配列（シェルを通さない）、30 秒の時間切れ、`--no-ext-diff --no-textconv --no-color -M --src-prefix=a/ --dst-prefix=b/ -c core.quotePath=false`、末尾の `--` で動かす（本人の `diff.external` などの設定が、unified diff でない出力を作らないように）。`--attr-source=<空の木>`（`4b825dc…`）も渡し、作業用のコピーの `.gitattributes`（未コミットも、コミット済みも。エージェントが書ける）が `-diff` でファイルをバイナリ扱いにして差分を隠さないようにする。これには git 2.40 以上が要り、古ければ旗なしで動かさず `git_too_old` を返す。作業ブランチは先に先頭のコミットへ解決し（`head`）、差分もそのコミットに対して取る。git の stdout は流しながら読み、16MB に達したら git を止めて、読めた分（途中の行は落とす）を `truncated` つきで返す（上限を超えても `git_failed` にしない。時間切れとエラーでも子プロセスを止め、stderr は末尾 64KB だけ持つ）。コミットしていない変更は含まない（レビューもコミットしたものを見る）。結果は `{ok: true, diff}` か `{ok: false, error: {kind, message}}`（`kind`: `no_worktree` / `no_changes` / `invalid_ref` / `git_failed` / `git_too_old`）で、失敗を例外にしない。`diff` は `{base, branch, head, files, groups, truncated}`。ファイルが別の種類（シンボリックリンクなど）に変わったときは、git が出す削除と追加の 2 つを、1 つの `modified` にまとめる（パスは 1 つ）。`files` は `{oldPath, newPath, path, status: added|deleted|renamed|modified, binary, added, removed, hunks, truncated}`、hunk は行（`kind`: added / removed / context、`oldLine`、`newLine`、`text`、`noNewlineAtEnd?`、`clipped?`）を持つ。大きさには上限があり（500 ファイル、1 ファイル 2000 行、全体で行の文字数の合計 200 万と行数 2 万、1 行 2000 文字）、超えた分は黙って捨てず `truncated`（ファイルと全体）を立てる。2000 文字で後ろを切った行には、その行に `clipped: true` を付ける（ファイルの `truncated` も立つ。切った位置より後ろは、差分のどこにも無い）。`added` / `removed` は、省いた行も含めた実数。`groups` は ⑤ のレビュアーの `review_groups`（10.1）を差分に突き合わせたもので、差分にないファイルは落とし、複数に書かれたファイルは最初のグループだけに残し、どこにも入らない変更ファイルは最後の「そのほか」に入れる。保存したグループは、その `head` が今の作業ブランチの先頭と同じときだけ使う（差し戻しのあとに新しいコミットが入ったら、前のラウンドのグループは使わない。`head` の無い記録も使わない）。使えるグループが無ければ（レビュー前、書かれていない、先頭が違う、記録が読めない）、全ファイルが「そのほか」の 1 グループになる（`groups` を空にはしない。画面の形を 1 つにする）。中身（パス、行）はエージェントが書いたコードそのままの信用できない文字列なので、画面はテキストとして描画しなければならない（MUST。HTML やマークダウンとして解釈しない）。何も書き込まず、GitHub を呼ばない
- `interpretReply(id, consultationId, text)` は、本人が打った 1 文を、いまの確認への答え・あとで・分身への質問・手順の変更の依頼・決められない、のどれかに振り分ける（11.3）。読むだけで、何も送らず、実行も承認もマージもしない。`id`（形式と repos は他の RPC と同じ）、確認のコメントの id（正の整数）、`text`（20000 文字まで）、`direction`（真偽値、省略できる）は core の入口で検証し、違えば断る（MUST）。`answer`・`direction` は、送る文ではなく預かった返答の id を返す。`sendTypedReply(id, interpretationId)` は、預かった返答を 1 回だけ送り（本人が `understood` を確かめたあとに呼ぶ。実行中は、預かった返答を使い切らずに断る）、`cancelTypedReply(id, interpretationId)` は捨てる（無い id でも失敗にしない）。型と大きさは core の入口で検証し、3 つとも RPC の許可リストにある
- `repoRoutes()` は、設定の repo それぞれの、種類ごとの手順を返す（「手順と任せ方」の画面用）。実行が読むのと同じ読み方（5.3: GitHub のベースブランチの WORKFLOW.md。無ければ既定）で、本体が読む。各 repo に、その repo の `escalation.always`（ガードが止めて本人に聞く種類。`orchestrator` が `escalateOn` に渡すのと同じ値）と、決まりを守っていないので使わなかった `routes` の上書き（種類と理由）も付ける。読めなかった repo は、手順の代わりに秘密を伏せた 1 行の理由を持つ（1 つ読めなくても、ほかは返す）。引数は無く、GitHub にも設定にも書かない。チケットの `route` も同じ手順から作る（下の `listTickets`、`getTicket`）が、チケットの無い repo にも行を出すため、この画面は `repoRoutes` で読む
- `applyRouteProposal(id)` は、会話に保存した手順の変更のカード（15 章）の「この手順に変える」。受け取るのはカードの id（UUID の形）だけで、repo・種類・手順は保存したカードから決める（自由な値は受け取らない。MUST）。待っている（pending）カードだけを動かし、適用済み・やめた・失敗したカードは断る。書き込みは、ベースブランチの WORKFLOW.md への Contents API の PUT 1 回だけ（5.3）。`cancelRouteProposal(id)` は、カードをやめたものにするだけで、何も書かない

## 15. 画面（MVP: Electron）

```
上の帯: twin   ホーム ■N   ダイヤ   手順と任せ方          [GitHub から読み直す] [新しい課題を渡す]

ダイヤ（全チケットの路線図と、選んだ 1 件）
┌────────────────────────────────────┬──────────────────────────┐
│          課題 解決策 選択 実装 …     │ twin#42  機能  Issue 閉じる │
│ 機能                                │ 題                       │
│ twin#42 題  ●──●──■──○──○           │ ● 課題   成果の 1 行      │
│   あなたの返事待ち ・ 聞かれていること │ ● 解決策 成果の 1 行      │
│ twin#44 題  ●──●──●──◎──○           │ ■ 選択（開いている）      │
│   いま何をしているか                 │ 相談（答える欄）          │
└────────────────────────────────────┴──────────────────────────┘
```

- ダイヤの左は路線図だけ。急ぎ・大事は、チケットの面の題の下にある「急ぎ」「大事」の切り替えと、だれが付けたかと理由の 1 行で付ける。優先度で並べて見るときは、路線図の上の「種類 / 優先度」の切り替えで「優先度」を選ぶ（下の路線図の列の項）。優先度専用の画面や、新しいサイドバー項目は置かない
- 表示は core の操作（IPC、`CoreRpc`）と実行イベントだけを使う
- 確認が来たチケットでは、ホームと同じ相談の表示（`src/renderer/consult-view.ts`）を面の本文に出し、面の下に 1 つの入力欄を置く（打った文の流れはホームと同じ。下のホームの章と 11.3 章）。どちらで答えても、両方の表示が変わる（会話と「いま何をしているか」は 1 つの状態 `reply-flow.ts` を共有する）。Issue へのリンクは面の上にある
  - 相談の表示は上から: 印、種類を言葉で、`repo#n`（押すとダイヤでそのチケットを選ぶ）、種類と駅、題（聞かれていることの全文）、位置の理由（ホームだけ）、「決めるのに要ること」、「背景」。「決めるのに要ること」は、選択肢を言える形（`1 …` `2 …`、「選ぶと: …」、おすすめは「（おすすめ）」「（分身のおすすめ）」と言葉で）で並べる。ラジオもボタンも付けない。「背景」は、分身の説明（したかったこと、操作なしで進めると、「目的と理由は分身が書いた文で、アプリは確かめていません」）、背景の文、おすすめの理由、見てほしいもの（説明が選択肢の一部に見えないよう、選択肢のあとに置く）。関所（マージ、許可）は、背景のあとに、決める材料（PR すべて、操作の全文）と確定のボタンの枠を最後に置く。操作の記録がある相談は、種類によらず操作の全文を出す（`request_cap` を含む）。題は、聞かれていることの全文だが、「どうしますか？」だけのときは見出しを使う。構造の無い確認は、本文をそのまま出す
  - 関所（マージ、許可）は、「背景」のあとの最後に、左右が朱の二本線の枠を置く。枠の中に、マージなら PR のカード（説明は先頭 12 行ほどを開いて）、許可なら操作の全文（入力の長さと SHA-256 の行付き。等幅）を出し、確定のボタンは枠の中に置く。PR を作って続けるボタンも同じ枠の中。分身の判断（関所でない相談）で言葉では選べない選択肢（「もう一度試す」など）のボタンは、選択肢の下に並べる。路線図の印と同じ分け方（`askGroupOf`）で、印は関所が二本線、それ以外が四角
  - ボタンが付くのは、書いて答える選択肢（入力が要る、「方針を書いて指示する」「…を書く」。文で答える）を除く、言葉では選べない選択肢だけ（`needsButton`: `textChoosable` が false、許可の選択肢、`needs_button`・`changed` が返ったもの。`needs_button` は、ボタンのある選択肢にだけ返る）: 「マージする」、「許可して続ける」、「もう一度試す」、「PR を再オープンした」、「同じ段階をもう一度進める」、「機能として進める」と、「PR を作って続ける」。1 つのボタンが 1 つの選択肢で、`answerTicket`（許可は `permitOption` 付き）か `openPullRequestAndContinue` を、これまでどおりの確かめ（`checkSend`、許可する操作の照合）を通して呼ぶ。言葉で選べる選択肢にボタンは無い。打った文の返答が動いているあいだ、ボタンは押せない
- ダイヤの右の面の上（題と駅の線のあいだ）に、「ここまでの流れ」を 3〜6 行（見出しは付けない）で出す。Issue のコメントの印と PR から作る（分身がしたことを言葉で: 「調査として受けた（コードは変えず、報告だけする）」、「実装: PR #5（下書き、+1 −0）を作成」、「AI レビュー: 承認」、「<段階>で止まっています: <見出し>（0:43 から待っています）」。内部のステージ名や省いた段階は並べない）
- 「実行の記録」は `$TWIN_HOME/logs/` から読み戻す。画面にイベントが無いとき（アプリを起動し直したあと）、`CoreRpc.runLog` が直近 7 日のログからそのチケットの最後の 500 件を返す。エージェントの発言と道具の使用もログに書く
- 右の面の「Issue のコメント N 件」（畳んでいる。N が 0 なら出さない）に、Issue のコメントを古い順に並べる。見出しは「分身 · 課題」のように、種類（ステージ、判断、AI レビュー、相談、振り分け、経路の変更）を日本語で添え、時刻は「12/7 0:16」の形にする
- 見た目の約束（`src/renderer/style.css` の先頭に同じ内容）: 字は 12（補足・件数・路線図）/ 14（本文）/ 16（題）/ 18（チケットの題）、太さは 400 / 500 / 700 で、700 はチケットの題と組の見出しだけ。間隔は 4px の格子。角は 4px（入力・ボタン・面）と 0（行）だけ。朱は「あなたの番」の印（四角、二本線）とその言葉だけに使い、面の色や縁の太線にはしない。動きは色と背景の変化を 120ms の 1 つの曲線で行う
- 上の帯（どの画面からでも見える）に、行き先を 3 つ置く: 「ホーム」「ダイヤ」「手順と任せ方」。いま出している画面だけに選んだ印（`aria-current`）が付く。「ホーム」の横に、朱の四角と、返事を待っている相談の数（まとめた相談は 1 つ。`queueNow` の長さ。0 のときは何も出さない）。帯の右に、「GitHub から読み直す」、「新しい課題を渡す」（開くと帯の下に欄が重なる。Issue を作る、既存の Issue を任せる）、読み込みの状態の文（リポジトリが未設定、読めなかった、など）、`@ログイン名 ・ 今月の費用` を置く。ホームとダイヤは、最後に見た方を覚え（localStorage の `twin.view`。前の版が覚えた `board` はダイヤとして開く）、次に開いたときはそちらを出す。「手順と任せ方」は、下の「手順と任せ方の画面」を開く。ダイヤにいるときにもう一度「ダイヤ」を押すと、選んだチケットを外す（狭い窓で一覧に戻る道）
- ダイヤ（全チケットを 1 つの路線図で見る画面。`src/renderer/diagram.ts`、`diagram-view.ts`、`ticket-pane.ts`、`record.ts`、`record-view.ts`）: 左に路線図、右に選んだチケット 1 件の面。ホームの相談の `repo#n`、行、会話の `#番号`、新しい課題を作ったあとなど、チケットを開く操作はすべて、ダイヤでそのチケットを選んだ状態を開く（チケット単独の画面は無い）。選んだチケットは URL のハッシュ（`#ticket=<owner/repo#n を URL エンコードしたもの>`）に持ち、開き直しても同じチケットが選ばれる。一覧に無いチケットがハッシュに残っていれば、選びを外す
  - チケットの `route`: `listTickets` が、そのチケットの repo の WORKFLOW.md の `routes.<種類>`（実行が読むのと同じ、GitHub のベースブランチ。無い、または読めなければ既定の手順）から詰める。一覧のたびにベースブランチの先頭 sha だけを読み、同じ sha の手順は読み直さない（手順の変更を適用しても、GitHub で直接編集しても、sha が変わるので次の一覧に出る）。`getTicket` の `ticket.route` にも同じ手順を詰める（一覧と、選んだあとの駅の線、記録、レビューの入口、相談が食い違わないため。sha は repo ごとに最新の 1 つだけ覚える）。この読み取りは表示を待たせるだけなので、待つのは 3 秒まで（tracker の読み取りは一時的な失敗を 40 秒かけてやり直すため）。超えたら、その repo で前に読めた手順（無ければ、チケットが持つ既定の手順）で描き、読みは裏で続けて、次から使う（同じ repo の読みは同時に 1 つ）。読めなかった原因は logs に 1 回残す。WORKFLOW.md が読めたのに解釈できなかったときは、同じ sha では読み直さない（通信の失敗は、次に読み直す）。種類が未判定のチケットは、実行（`routeFor(undefined, routes)`）と同じく、その repo の機能の手順で描く
  - 路線図の列: 駅の名前は、いちばん上の見出し行 1 本にだけ出す（幅 700px 未満では消す）。駅は、出すチケットの `route` の和を、段階の順（課題・解決策・選択・実装・レビュー・共有・完了）に並べたもの。終わっていないチケットのいまの段階が自分の手順に無いとき（待っているあいだに種類を変えた、記載の修正が課題にいる、など）も、その段階の列を足す。行は組に分ける。組の軸は、路線図の上の「種類」「優先度」の切り替えで選ぶ（最後に選んだ方を覚える。localStorage の `twin.route.order`）。種類なら、種類ごとの組（機能、バグ、記載の修正、調査。種類がまだ無いチケットは「振り分け前」）。優先度なら、種類を見ずに、急ぎ・大事、大事、急ぎ、どちらでもない、未設定の順の組（空の組は出さない）。組の見出しは、畳む向きの山形、種類の印（種類の組だけ。行には出さない）、名前、件数。見出しを押すとその組の行を畳み、畳んだ組を覚える（`twin.route.collapsed`）。組の中は、終わっていないものが先で、あとは repo と番号の順（更新の新しさでは並べない。読み直しのたびに行が跳ばないため）
  - 行は 40px。左から `repo#n`（owner を除いた repo 名。狭いときは題の前）、題と 2 行目、駅ごとの印と線。印は形で分ける: 塗りの丸は通った駅、輪（太い縁の丸）は分身がいま動いている駅、朱の四角は本人の判断待ち、朱の二本線は関所（マージ、許可）で待っている駅、中空の丸はまだ着いていない駅、灰の塗りの丸は止まっている駅（動いてもいないし本人を待ってもいない。止まった、失敗した、CI の結果待ち、まだ始めていない）。手順に無い駅は、手順の途中なら線だけ通し、そうでなければ何も描かない。ただし、いまの段階が手順に無いときは、その駅にもいまの印を付ける（手順の駅として扱い、それより前を通った駅、後をこれからの駅にする）。右の面の駅の線も同じ。通った分の線は墨、これからの線は薄い灰。終わった行（完了、閉じた）は全体を灰にする。完了前に閉じたチケットは、いまの段階までを通った駅にする
  - 判断待ちが四角か二本線かは、`askGroupOf`（`src/shared/ask-group.ts`）で決める: マージの確認と許可の確認は二本線、それ以外（相談がまだ読めていないものを含む）は四角。実行中のチケットは、要判断のラベルが残っていても判断待ちにしない（`isWaiting`）
  - 2 行目: 判断待ちは「あなたの返事待ち」（朱の文字、太さ 500）に、聞かれていること（相談の見出し。無ければ相談の種類の名前。相談の中身をまだ読めていないあいだは何も添えない）を添える。実行中は、いま何をしているか（エージェントの最新の発言、無ければ操作の短い言い方。実行の記録が届くたびに文だけ差し替える）。止まっているものは「<段階>で止まっています・更新からの時間」（CI の結果待ちなら「CI の結果待ち」）。終わったものは「完了」か「Issue を閉じました」と、更新からの時間
  - 右の面を選ぶと、上は固定（スクロールしない）で、記録だけが自分でスクロールする。上: `repo#n`、種類の選択（確認してから変える。実行中は変えられない。種類の無いチケットには出さない）、Issue と PR へのリンク（ブラウザで開く）、「閉じる」、題、何の件かといまの状況の段落（下）、ここまでの流れ、そのチケットの手順の駅の線（通った駅は塗り、いまの駅は上の印）、実行の操作（「始める」「続きを進める」、実行中は「中止」。押せない理由の一言）。下（スクロールする）: Issue の本文（長いときは畳む）、駅ごとの記録、PR（マージの相談に答えるとき以外）、「Issue のコメント N 件」、返事待ちなら相談の表示（`consult-view.ts`）。入力欄は面の下に固定する
  - 題の下の 2 つの段落（`summary-view.ts`、`ticket-status.ts`）: 分身が書いた「何の件か」（10.4。あれば）と、本体が組んだ「いまの状況」。上の固定の中に置く（記録をスクロールしても動かない）。口で読み上げても通じる文にする。分身の文は信用できず、状況の文を装えるので、出どころを色だけでなく言葉と構造で分ける: 分身の文は「分身の説明: 」で始まる自分の段落（薄い色と左の線。3 行までで、切れた分は title で読める。固定の頭が面の本体を押しつぶさないため）、状況の文は必ず最後の別の段落（本文の色）。文面を状況の文の型と照らして弾くことはしない（網羅できない）。分身の文は `textContent` で入れ、隠す文字・並べ替える文字は先に `escapeHiddenChars` で見える形にし、そのあとで 200 文字に切る（切ったら「…」。ゼロ幅の文字が見える形に広がっても、枠に収まる）。要約がまだ無い（古いチケット、最初のステージの前）ときは状況の段落だけを出す（置き場の文や「要約はまだありません」は出さない）。状況の文は、本体が知っている事実（駅、動いているか、答えを渡したか、PR、いまの相談の種類）だけから、次の決まった言い回しで作る。駅の名前は文の中では名詞で言う（調査の駅は「調査」「報告」。見出しや一覧は「調べる」「報告する」のまま）: 実行中は「いまは<駅>の駅で、分身が進めています。」（振り分け前は「いま分身が、種類を振り分けています。」）、返答待ちは「いまは<駅>の駅で、あなたの返事を待っています。」、答えを渡したあと実行が始まるまでは「いまは<駅>の駅で、返事を受け取りました。分身が続きを始めます。」（相談は面に出ていないので、聞いているとは言わない）、CI 待ちは「いまは<駅>の駅で、CI の結果を待っています。」、途中で止まっているときは「いまは<駅>の駅で止まっていて、分身は動いていません。」（振り分け前は「まだ振り分け前で、分身は動いていません。」）、PR は 1 つだけ、開いている（下書きを含む）ものを先に、無ければマージ済み、無ければ閉じたものを言う: 「PR #n は下書きです。」「PR #n は開いています。」（CI の結果が分かれば「PR #n は下書きで、CI は通っています。」「PR #n は開いていて、CI は通っています。」の形。「失敗しています」「まだ動いています」）、「PR #n はマージ済みです。」「PR #n は閉じています。」（開いている PR を「レビュー待ち」とは言わない。マージを聞いている間も、分身が実装している間も開いている）、本人に聞いていることは、マージの確認なら「あなたに聞いているのは、マージしてよいかです。」、許可の確認なら「あなたに聞いているのは、操作を許可してよいかです。」、それ以外なら「あなたに聞いているのは、分身が進められない点の判断です。」、聞くことが無いときは「あなたに聞くことは今はありません。」（返答待ちでも相談がまだ読めていないときは種類を言わない）、完了は「完了しています。」、閉じたものは「この Issue は閉じています。」（完了と閉じたものには、PR の文だけを続ける）。題の下の箇条書き（「ここまでの流れ」）は、段落が言わないことだけを残す（AI レビューの判定の移り、PR の増減と +/−、待ち始めた時刻、マージした PR）。「マージ待ち」「CI の結果を待っている」「完了」は段落が言うので並べない
  - 駅ごとの記録（`stationRecords`）: 通った駅といまの駅を古い順に並べる（手順に無い駅にいるときも、いまの駅は出す。記録が残っているこれからの駅も落とさない。駅の無い記録と、段階が完了の実行の記録（「完了しました」など）は、最後の「その他」）。通った駅は「駅名＋成果の 1 行」に畳み、押すと、その駅の分身のコメント（記録コメント、AI レビュー）と実行の記録（考えたこと、道具の使用）が開く。成果の 1 行は、その駅の最後の記録コメントの、見出しを除いた最初の文（「成果」の見出しがあればその下）。記録コメントが無く AI レビューがあれば「AI レビュー: 承認」など、どちらも無ければ空にする（無いものは作らない）。いまの駅は最初から開いていて、実行中なら「いま考えていること」も出す。駅の並びと成果は Issue のコメントから作り、実行の記録は付け足し（実行の記録は、実行し直すと画面から消え、保存は直近 7 日・500 件まで。上の「実行の記録」の読み戻し）。調査のチケットだけ、駅の名前の課題を「調べる」、共有を「報告する」と言う（id は変えない）
  - 開いたとき、相談があれば相談の頭、無ければ記録の最後が見える位置まで送る（開き直しと、実行の記録が増えたときは、読んでいる位置を保つ）。見ていた位置が最後なら、記録が増えたら最後に付いていく
  - 面を描き直しても、本人が触っているものは保つ: 相談の表示と入力欄は、同じ相談のあいだは作り直さずに使い回す（打ちかけの文）。開いた駅、畳んだ記録（道具の使用）、「全文を読む」、「Issue のコメント」の開閉と、読んでいる位置、キーボードのフォーカスも変えない。「手順と任せ方」からダイヤへ戻ったときは、同じチケットを選んだままなら面を作り直さない。何も選んでいないときの面も、60 秒ごとの読み直しで読んでいる位置を失わない。種類を変えたら、右の面と路線図の組を読み直す。「中止」は、実行の状態（`runState`）が実行中のときに出す（Issue を閉じたあとも動いていることがある）
  - 何も選んでいないとき、右の面は「いま分身が進めているもの」（番号、題、いま何をしているか、「止める」）と、最近動いたチケット（更新が新しい順に 6 件。時間、番号、2 行目と同じ文）を出す。どちらも無ければ何も出さない。最近のものは、実行の記録（アプリを開き直すと空になる）ではなく、チケットの一覧が持つ更新の時刻から出す。相談の一覧は出さない（相談はホームで 1 つずつ答える）
  - 境目のつまみ（`pane-resize.ts`、`split-handle.ts`）: 押している間だけ幅が変わる（ボタンが押されていない動きを見たら、離したのを取りこぼしたと見て終える）。左右の矢印キーで 24px ずつ、ダブルクリックで元の幅。幅は localStorage（`twin.diagramWidth`）に覚える。初めの幅はウィンドウ幅の 36%（360〜720px）。広げても、左の路線図に 420px を残す
  - 幅 1040px 未満では、チケットを選ぶと右の面が全面になる（路線図は隠す）。「閉じる」か帯の「ダイヤ」で路線図へ戻る。何も選んでいないときは、路線図の下に右の面（実行中と最近のもの）を続ける
  - 分身が書いた文章（相談、コメント、実行の記録、2 行目）は、必ず `textContent`（`dom.ts` の `el`）で入れる。HTML としては解釈しない
  - 右の面の頭の要約は、モデルを画面から呼んで作らない（分身が各ステージで書いた文を読むだけ。10.4）
- 「PR を見る」（ダイヤの中の画面。`src/renderer/review-view.ts`、`review-diff.ts`、`review-band.ts`、`review-host.ts`、`review.css`。画面の部品は `review-head.ts`、`review-nav.ts`、`review-main.ts`、`review-foot.ts`。純粋な部分は `review-state.ts`、`review-store.ts`、`review-send.ts`、`review-chunks.ts`、`review-entry.ts`、`review-labels.ts`、`review-omitted.ts`、`review-load.ts`、`review-comments.ts`。一覧とのつなぎは `review-wiring.ts`）: チケットの変更を、レビュアーが分けた意味のまとまり（10.1 の `review_groups`、14 章の `ticketDiff`）ごとに 1 つずつ読み、分身に指摘する。承認の操作は置かない（分身は持ち主のトークンで PR を作るので、GitHub の決まりで自分の PR は承認できない。マージの確認の「マージする」が、承認にあたる）
  - 入口: チケットの面の「レビュー」の駅に、開いている PR（下書きを含む）があれば「PR #n を見る」、PR がまだ無く、チケットが開いていて（調査を除き、手順にレビューがあり）レビューの駅まで進んでいれば「変更を見る」（マージ済み・閉じた PR だけのときは出さない。変更が本当にあるかは、開いたときの `ticketDiff` が言う）。マージの確認の PR の隣にも同じボタンを出す。開くと、上の帯の下の全面がこの画面になり（帯と、押された「ダイヤ」の印はそのまま。ダイヤの路線図と面は隠すだけで残す）、左上の「← repo#n に戻る」か帯の「ダイヤ」で、見ていた通りの面に戻る。ホームに移ると閉じる。URL のハッシュは `#ticket=<id>&review`（読み戻すときは、チケットが一覧にあるときだけ開く。一覧から消えたら閉じる）
  - 3 段: 見出し（PR の番号と題、repo、+足した −消した、ファイル数、先頭のコミットの短い sha、「読み直す」。固定。差分が `truncated` のときは、+/−とファイル数を「以上」にする。題などの GitHub と分身が書いた文字列は、差分の行と同じに `escapeHiddenChars` を通す）、本体（左にまとまりの一覧、右にいまのまとまりの要約とファイルの差分。幅 900px 未満では一覧が上）、一番下の指摘の入力（固定）。まとまりは 1 度に 1 つだけ出す。一覧には見た印、名前、+/−、「見た n / m」。「見た」を付けると、まだ見ていない次のまとまりへ進む。「次: 名前 →」は印を付けずに進む。全部見ると、承認の操作が無い理由と、マージは分身が出すマージの確認で決めることを 1 行で言い、その確認が出ていれば「マージの確認へ」を添える。バイナリ、途中までのファイル、切った行、全体の上限で省いた分があるときは、「全部見ました」とは言わず、出せなかった数（バイナリ n ファイル、途中までのファイル n 個、切った行 n 行。一覧に入れなかったファイルは数えられないので「ほかにも省いたもの」）と、全体は PR で見られることを言い、PR があれば、GitHub を開くリンク（`openGitHub`）を添える。まとまりの名前と要約は分身（レビューのエージェント）が書いた文なので、要約には「分身のレビューの要約」の出どころを付け、プログラムが作る受け皿（最後のまとまりで、題「そのほか」と要約が core の固定の文と同じもの）だけが、固定の文を出す。分身が「そのほか」と題を付けたものには「（分身が付けた題）」を添える（core は受け皿に印を付けないので、文面と位置で見分ける。受け皿が要らないときに、分身が最後のまとまりに同じ題と要約を書くと、見分けられない）
  - 差分: ファイルごとの枠（最初から開き、見出しで畳める。本人が畳んだものは覚える）。旧・新の行番号、`+` `−` の列（色だけに頼らない。足した行は墨の薄い地、消した行は灰の地。朱は選んだ行と本人の指摘だけ）、hunk の区切り行、長い行はファイルの枠の中だけで横に送る（行番号と記号は左に残る）。名前の変更・追加・削除は見出しに、バイナリは「バイナリのため表示できません」、省いた分は「ここから先は長いので省いています」と言う。2000 文字で切った行（`clipped`）のすぐ後ろには「この行は 2000 字で切っています」の行を出す。差分の文字列（コード、パス）は `textContent` だけで入れ、隠す・並べ替える文字は `\u{XXXX}` にする（`escapeHiddenChars`。タブは字下げなので残し、行末の CR は出さない）。大きな差分で固まらないよう、いまのまとまりだけを描き、ファイルの枠は画面の近く（上下 800px）に来てから、1 フレーム 100 行ずつ作る。作る前の枠も、できあがりの高さを取っておく
  - 見た印は、チケットと先頭のコミットごとに localStorage に覚える（読み戻すときに形と範囲を確かめる）。コミットが変わったら（分身が直して push した）印は付け直しになり、「前に見たときから、変更が更新されています」と 1 行で言う。同じコミットでも、まとまりの分け方が変わったとき（レビューの前は「そのほか」だけ、レビューのあとは本来のまとまり）は、印が番号で覚えたものなので、同じに付け直し、そう言う（`groupsKey`）。差分を読み直すのは、開いたとき、「読み直す」、実行が止まったとき（先頭のコミットが同じなら何も描き直さない）だけ。60 秒ごとの読み直しと実行の知らせは、この画面を作り直さない（選んだ行、書きかけの指摘、スクロール、畳んだファイルを保つ）
  - 指摘: 行（行番号でも本文でも）を押すと選び、入力の上に `path:line`（削除された行は `path:line（削除前）`）を出して入力へ移る。もう一度押すか「PR 全体への指摘にする」で外す。文字を選んでいる途中は、行を選んだことにしない。「resume.ts の 42 行目、…」と書くと、ファイル名が差分のファイル 1 つにだけ当たり、その行（変更後の行番号）が差分にあるときに限って、その行に付く（取り違えるより PR 全体への指摘にする）。入力が「見た」「次」だけなら、指摘ではなく操作として受ける。指摘は、差分のその行の下にも出す
  - 指摘の渡し方（新しい書き込みの道は作らない）: いまの相談が `merge` か `merge_blocked` で、入力が要り言葉で選べる「直してほしい点を書く」があるときだけ、「分身に渡す」で、集めた指摘すべてを 1 つの返答（「N. 」に、指摘を `path:line` の行つきで空行で区切って続けた文。20000 字まで）にして、打った文の流れ（11.3）の `submit` に渡す。番号に文が続き、その選択肢が入力の要る書く選択肢なので、core はモデルを呼ばずに決め（`test/review-send.test.ts` が本物の `interpretReply` で確かめる）、「N（直してほしい点を書く）として受け取りました」→ 5 秒の数え → 「取り消す」→ `sendTypedReply` の順で、この画面の下に出る。送ると、チケットは実装に戻る。それ以外（分身がまだ作業中、相談がまだ出ていない、相談はあるが渡せる選択肢が無い（`merge_head`、許可、`review_blocked` など。`review_blocked` にも同じ文面があるが、作業用のコピーの状態を聞く確認なので使わない））では、指摘は一覧に残る（チケットごとに localStorage。先頭のコミットが変わっても残り、前の版に付けたものは、そう表示する）。「分身がマージの確認を出したら、この指摘を渡せます」と言い、その相談を初めて見たときに、返答の下書きに入れる（相談ごとに 1 度で、そのとき一覧にあった指摘だけ。書きかけの下書きは上書きしない。あとから足した指摘は、この画面から渡す）。渡している途中（読み取り中、5 秒の数え、送信中）は、もう 1 つ渡さない。数える行と「取り消す」は、この画面の入力の真上（状態の欄）に出て、この画面を閉じる・離れると、その場で取り消す（ホームや面へ引き継がない。指摘は一覧に残る）。渡し終えて一覧から外すのは、`sendTypedReply` が成功したあと、送った文にそのまま入っていた指摘だけ（`sentComments`: 選択肢の番号が指摘を渡す選択肢で、指摘の文が、空行で区切られた 1 つのかたまりとして入っているもの。画面の外（ホームや面の返答欄）で、下書きに入れた指摘を本人が足して送ったときも同じ。host が決める）。入っていない指摘（渡している間に足した、別の返答だった、書き直されて見つからない）は残し、何も外さなかったときは「分身に渡しました」と言わない。渡せなかった（取り消した、相談が変わった、書き込みに失敗した）ときは、指摘は一覧に残り、入力の下書きには戻さない（戻すと、同じ指摘が 2 か所に出る）。前の版（先頭のコミットが違う）に付けた指摘は、「path:line（前の版の行番号）」と印を付けて送る。渡し終えたら、実行が止まったときに差分を新しい版に読み直す
- ホームは、分身との 1 本の会話（`src/renderer/home-view.ts`、`conversation-view.ts`、`consult-view.ts`、`reply-box.ts`、`reply-flow.ts`）。幅 760px の 1 列を中央に置き、列も枠も面も作らず、細い線で区切る。上から:
  1. 会話の履歴: 「分身に聞く」の保存した会話（`chatHistory`）と、この画面を開いてから答えた相談。答えた相談は、あった場所で 1 行（印、題、何と答えたか）に畳む。この 1 行はアプリを閉じると消える（GitHub の Issue のコメントには残っている）
  2. いまの相談 1 つ（`consultationView`。ダイヤの右の面と同じ表示）。見出しも件数も置かない（件数は上の帯の「ホーム」の横にある）。順番、まとめ方、「あとで」を覚える範囲は、これまでどおり `consultation-queue.ts` が決める（モデルは呼ばない。`bundleKey`、`comesBefore`）。新しい相談が来たら、相談の頭が見える所まで送る
  3. 相談に対する発言（本人の文、分身の一言）は、相談のすぐ後ろに並ぶ。いま分身がしていること（「読み取っています…」「考え中…」、受け取った内容と「N 秒後に分身に渡します ［取り消す］」）は、会話の末尾ではなく、入力欄の真上の 1 か所（状態の欄。ダイヤの右の面の入力でも、「PR を見る」の入力でも同じ）に出す。数は 1 秒ごとにその文字だけを直す
  4. 相談が無いときは、「分身がいま進めているもの」（番号、駅、いま何をしているか。1 行が、ダイヤでそのチケットを開くボタン）。何も動いていなければ「いま動いているものはありません」
  5. 一番下に入力欄 1 つ（例の文のチップ、「送る」）。相談が出ているときは「返事を書く、分身に聞く・頼む」、無いときは「分身に聞く・頼む」。Enter で送り、変換の確定の Enter では送らない。「あとで」は、ほかの相談があるときだけ、入力欄の下に静かな文字のボタンで置く（文での「あとで」は言葉の読み取りにモデルを使うので、予算が尽きたときなどに先送りできなくなる。モデルを使わずに先送りできる道を残すため）
  - 判断待ちの一覧、動いているもの・止まっているもの・完了の一覧は、ホームには置かない（全チケットはダイヤで見る）
  - 描き直しで失わないもの: 入力欄と会話の外枠は 1 度だけ作り、60 秒ごとの読み直しや実行の知らせで作り直すのは会話の中身だけ。入力の文字、フォーカス、スクロールの位置、数えている 5 秒、読み取りや送信の途中の状態（`reply-flow.ts` が持つ）は保つ。数えている途中で、その相談が見えなくなったら（答え済み、新しい確認、返答待ちでなくなった、画面を離れた、別のチケットを選んだ、「あとで」）、`cancelTypedReply` を呼んで取り下げ、打った文を入力に戻す。答えを渡した相談は、一覧を読み直すまでのあいだも出さない。進み具合と結果は、答えているチケットの面にだけ出す。同時に 2 つの文は処理しない（送るボタンは読み取りと送信の間は押せない）
  - まとめた相談: 文では答えを選べない（まとめた相談の選択肢は、チケットごとの確かめ（`checkSend`）を通して 1 件ずつ送るため、1 つの預かった返答では足りない）。打った文は先頭のチケットの確認で振り分け、「あとで」「質問」「手順の変更」「言葉では実行しない」だけを受け、選択肢を選ぶ文なら、預かった返答を捨ててボタンか「1 件ずつ答える」（まとめを解いて単独の相談にする）を案内する。ボタンは選択肢ごとに 1 つで、チェックを入れたチケットに 1 件ずつ、これまでどおり順に送る
  - 相談の中身（背景、選択肢、確認のコメント）は、判断待ちのチケットだけ `getTicket` で 1 件ずつ（並べず、更新日時が同じあいだは読み直さない）読む。読めなかったものは中身なしで単独の相談として出し、まとめない。まだ読めていない相談に文を送ると、「読み込めたら、もう一度送ってください」と言う（確認のコメントの id が分からず、振り分けられないため）
  - 相談の見出し、おすすめ、`reason` は、一覧のあとに判断待ちのチケットだけ `ticketAsk` で読む（更新日時が同じあいだは読み直さない）
- ホームの会話は「分身に聞く」を兼ねる（別の列は無い）。相談が出ていないときの入力と、相談への返事と判断された質問・手順の変更の依頼は、「分身に聞く」に送る。全チケットを横断した質問（「#12 はなぜ止まった？」「いま何をしてる？」「今日は何をした？」）に、根拠のチケット番号を添えて答える。モデルは答えるだけで、何も実行できない（実行・承認・マージはここからできない）。できる変更は 1 つだけで、種類ごとの手順（`routes`）を、モデルの提案を本体が検証して出したカードのボタンを本人が押したときに変える（下の「手順の変更」）
  - 作り: 本体が材料を集め、モデルを 1 回だけ呼ぶ。モデルには道具を 1 つも渡さず（Agent SDK の `tools: []`、MCP は `strictMcpConfig`、ユーザー・プロジェクトの設定は読まない）、`canUseTool` とフックも、呼ばれたら必ず断る。さらに、セッション開始のメッセージ（`system` の `init`）の `tools` か `mcp_servers` が空でなければ、中止して答えを使わずエラーにする。モデルの呼び出しは 120 秒で中止し（費用は記録する）、「答えが返ってきませんでした。もう一度聞いてください」と返して、次の質問を受け付けられる状態に戻す。システムプロンプトは、日本語で短く、Markdown を使わない文章（短い段落と、行頭「・」の箇条書き。バッククォート・見出し・太字は使わない。画面は文字のまま表示する）で、材料だけを根拠にし、無いときは無いと言い、番号を添え、実行したと言わず、決めることはチケットのボタンで答えるよう伝える。ストリーミングはしない
  - 材料（本体が作る。モデルが GitHub を読むことはない）: 全チケットについて、repo・番号・題・種類・段階・状態（実行中、あなたの判断待ち、止まっている、完了）・更新日時、直近の実行の記録（最新 3 行。入れるのは、文を本体が確かな値だけで組む段階の移り変わり `stage`・完了 `done`・確認を求めた `escalated` の行だけで、`escalated` は見出しを含めず固定の文「本人に確認を求めました」にする。エージェントの発言 `agent`、コマンドの出力 `error`、`info`、道具の呼び出し `tool`、止めた操作 `denied` の行は入れない）、判断待ちなら相談の見出し・おすすめ・相談の種類（`reason`）。質問や、これまでの本人の発言が `#12` / `owner/repo#12` で触れたチケット（3 件まで）には、さらに Issue の本文、いまの相談の背景・質問・選択肢・推奨の理由・止めた操作の説明の 1 文（`blockedSentence` で作る。古い形式のコメントも 1 文にし、生のコマンドは渡さない）、本人のアカウントのコメント（分身の成果と本人の返答）の直近 6 件、実行の記録の最新 20 行（上と同じ種類だけ）。一覧は新しい 40 件、全体は 24000 文字までで、超えたら後ろを省く。触れたチケットが新しい 40 件より古いときは、実行の記録を読み込んでいないと材料に書く。実行の記録は logs を 1 度だけ読んでチケットごとに分ける
  - 信じる範囲: 材料に入れるのは、アプリがすでに信じている文字だけ（本人が作った Issue の題と本文、本人（gh のログインユーザー）が書いたコメント、TWIN_HOME の分身自身の記録）。他人が作った Issue は番号・段階・状態だけで、題も本文も渡さない。他人のコメントは捨てる。GitHub の文字を読む新しい経路は作らない（`Tracker.getComments` は全員分のコメントを返すまま。本人のものだけへの絞り込みは、材料を作る側（`chat-context.ts`）が行う）
  - 答えはモデルの出力として扱う: コマンドとして読まず、実行・承認・マージ・RPC のきっかけにしない。画面には文字（textContent）としてだけ入れる。答えの中の `#12` は、アプリが知っているチケットに 1 つだけ当たるときだけ、そのチケットを開くボタンにする（同じ番号が複数の repo にあれば、文字のまま。`owner/repo#12` は当てる）
  - 画面: 会話の一覧、入力欄（Enter で送る、Shift+Enter で改行、日本語の変換中の Enter は送らない。操作の説明は画面に書かない）、見出しの下に 1 行だけ「操作はできません。手順の変更はカードのボタンで」、送るボタン（答えを待つあいだは押せず、「考え中…」を出す）。会話が空のときは、例の質問を 3 つ、押すと入力欄に入るボタンで出す。失敗（予算、ログインしていない、モデルのエラー、GitHub を読めない）は、その言葉で列に出す。答えが来なかった質問は会話に残さず、入力欄に戻す
  - 手順の変更（「記載の修正は…」「バグのときは実装の前に調査を入れて」「機能の手順を見せて」「さっきの変更を戻して」）: モデルは手順を文章で答えるほか、手順を変えてほしいと頼まれたときだけ、答えの最後に提案を 1 つ付けてよい。モデルの出力は文字のままで、道具も、構造化出力（JSON スキーマ）も使わない（構造化出力は内部の道具として動き、「道具が 1 つでもあれば止める」`init` の確認と両立しないため。両立の確認は実際のモデル呼び出しが要る）。形は次の 3 行だけで、記号の行と、1 行の JSON（キーは `repo`、`kind`、`stages` の 3 つ）以外は読まない（MUST）。提案として読むのは、答えの最後（閉じの記号で終わる）の、記号の組がちょうど 1 つのブロックだけ。答えが閉じの記号で終わっていなければ、途中の記号は提案ではなく、文はそのまま残す（チケットの文を引用した記号で、後ろの文が消えないように）。最後が閉じの記号でも、記号の組が 2 つ以上ある（または開きが無い）ときは、どれが提案か決められないので、提案にせず、文はそのまま残して「提案の形が決まりと違います」を足す。記号の組が 1 つで、JSON が壊れている、キーが違う、`stages` が文字の配列でない・空、のときも提案にせず、壊れたブロックだけを文から除いて同じ一文を足す。あわせて、材料・履歴・質問の文字から `TWIN_PROPOSAL` を `TWIN-PROPOSAL` にして（`neutralizeProposalMarks`）、チケットの本文のような他人の文字が、モデルの引用で生きた記号にならないようにする
    ```
    <<<TWIN_PROPOSAL
    {"repo":"owner/repo","kind":"bug","stages":["problem","implementation","review","report","done"]}
    TWIN_PROPOSAL>>>
    ```
  - 材料に加えるもの: 設定の repos それぞれの、いまの種類ごとの手順（種類の日本語名と id、ステージの並び）。実行が読むのと同じ読み方（GitHub のベースブランチの WORKFLOW.md。無ければ既定。5.3）で本体が読み、読めない repo は「<repo> の手順は読めませんでした: <原因>」と書く（原因は秘密を伏せ、1 行・200 字に切ったもの。元の原因は、ほかのエラーと同じ `logs/` に残す）。あわせて、存在するステージと、手順の決まり（4.2。`validateRoute` と同じ文）、この会話で本人が適用した変更の before と after（「戻して」のため）を渡す。手順として材料に入るのは、検証済みのステージ id だけで、リポジトリの自由な文は増えない
  - 検証（core、純粋な関数 `validateProposal`。MUST）: repo が設定の repos にあり手順を読めている、種類が 4 つのどれか、`done` を補って（WORKFLOW.md の `routes` と同じ）`validateRoute` を通る（未知のステージ、4.2 の順序、implementation を含むのに review が無い、のどれでもない）、本体が実際に動かせる手順である（`done` のほかにステージが 1 つはある。調査（investigation）に implementation を入れない: 調査は `noDelivery` で動き、コミット・push・PR が止まる〔orchestrator の `ticket.kind === 'investigation'`、guard の `delivery`〕ので、実装のステージが成り立たない）、いまの手順と違う。`done` だけの手順は、チャットからの提案でだけ断る（`validateRoute` と WORKFLOW.md の `routes` の読み込みは変えない）。通らなければカードを出さず、答えの文に「（手順の変更の提案は使えませんでした: <理由>）」を足す。決まりは WORKFLOW.md の `routes` を読むときと同じなので、たとえば記載の修正（docs）から review だけを外す提案は通らない（implementation も外すなら通る）
  - カード: 検証を通った値（repo、種類、いまの手順 before、新しい手順 after、カードを出したときの設定のベースブランチと任せ方）だけから描き、モデルの文は使わない。「<repo> の「<種類>」の手順」の下に、いまと新しいの 2 行（外れるステージは取り消し線、増えるステージは＋と色）、本体が before・after・任せ方から計算した起きること、「<repo> の <ベースブランチ> に直接コミットします。次に動かすチケットから効きます」（手順は実行の始まりに読むため）、「この手順に変える」と「やめる」。起きることの文は、次のコードの動きに結びつけてあり（`test/route-consequence-code.test.ts` が、実際の `runTicket` で確かめる）、コードの動きを変えたら文も直す:
    - PR のマージの判断は、結果共有の終わりに、手順に実装があるときだけ動く（orchestrator の `stage === 'report' && next === 'done' && route.includes('implementation')`）。実装が外れる（元から結果共有があったとき）と「PR のマージの判断（結果共有の終わりに行う）も動きません」、結果共有だけが外れて実装が残ると「PR をマージせず、確認も出しません（PR は開いたままです）」と出す
    - 実装と結果共有がそろっていなかった手順がそろうと、「PR のマージの判断が動くようになります」と、いまの任せ方に基づく一文を足す。landing の `confirmed || (autonomy === 'dark' && !humanNeeded)` のとおり、supervised と assist は「必ずマージの前に確認が出ます」、dark は「AI レビュアーが人の確認は不要と判断し、変更の大きさと触れたパスが merge の基準内で、確かめる手段があるときは、分身が自分でマージする。そうでなければ確認が出る」（AI レビュアーの判断と変更の大きさは PR ができるまで分からないため、断定しない）
    - review を外せるのは実装も外すときだけ。そのとき、進行中のチケットは、いる場所で変わる（orchestrator の「手順に無いステージ」の分岐）: 実装・レビューにいるチケットは `review_gap` の確認が出る。結果共有にいるチケットは、結果共有が手順に残るなら、分岐を通らず、確認なしで結果共有を終えて完了し、PR はマージされず開いたまま。結果共有も外れるなら、実装済みの記録（`twin:stage` の implementation）があるときだけ確認が出て、無ければ完了へ進む
    - カードの状態（待っている、適用済み＋コミットへのリンク、やめた、失敗＋理由）は会話（`chat.jsonl`）と一緒に保存し、開き直しても残る。待っているカードは、会話が上限を超えて古い側を削られても削らない。ボタンがあるのは待っているカードだけ
  - 適用（`applyRouteProposal`。MUST）: カードの id から、保存したカードを取り、(1) GitHub のベースブランチの先頭と、その sha の WORKFLOW.md（と blob sha）を読み直す、(2) いまの手順がカードの before と違えば、書かずにカードを失敗にする、(3) いまのファイルに対して検証をやり直す、(4) `routes.<kind>` だけを置き換えた全文を作り（5.3）、(4a) 書き換えを作れなかった（書き換え後の確認が止めた、など）ときは、「GitHub には何も書いていません」と言って失敗にする（GitHub の失敗と言い分ける）、(4b) カードを出したときのベースブランチ・任せ方が、いまの設定と違えば、カードが言ったことが嘘になるので、書かずに失敗にする、(5) Contents API の `PUT repos/{repo}/contents/WORKFLOW.md`（`branch` はベースブランチ、`sha` は読んだ blob sha。ファイルを作るときは付けない）で、本人の gh の認証でコミットする。作業用のコピーも git のコマンドも、分身の GitHub App も使わない。コミットメッセージは `chore: change the <kind> route from chat`、本文に before と after。ファイルが読んだあとに変わっていれば GitHub が断り、上書きしない。ベースブランチが保護されていて API が断ったときは、そのとおり「保護されているため、API から直接コミットできませんでした」とカードに出し、ほかの経路（PR、ブランチ）には切り替えない。失敗したカードはそのまま残り、やり直すときは頼み直す。コミットのあとにカードの記録を更新できなかったときは、エラーにせず、コミットの結果（適用済み、コミットの URL）に「コミットは済んでいます」という注意を添えて返す。適用ややめる（`cancelRouteProposal`）は、同じ 1 本の列で順に動かし、適用の途中のカードをやめたことにしたり、適用の結果を上書きしたりしない
  - 会話は `chat.jsonl` に残す（秘密の形は伏せ、1 件 4000 文字まで）。画面を開いたときに新しい 100 件を読み戻し、質問のたびに直前の 10 件を履歴として送る
- 手順と任せ方の画面（上の帯の「手順と任せ方」。戻るリンクもタイトルも置かない。帯が行き先）: 左寄せの 1 列で、フォームは 880px まで、手順の線は 1040px まで使う（駅の列が 44px を下回る幅では、枠の中で横に送り、ページごとはみ出させない）。上から次の順に並べる:
  - 手順: 設定の repo ごとに、種類（機能、バグ、記載の修正、調査）の行を、ダイヤと同じ駅と線で描く（`repoRoutes` で読む。チケットの無い repo にも出すため）。駅の名前は上の 1 行だけで、読めた repo の手順の和を段階の順に並べた列を、すべての行が共有する。塗りの丸は手順にある駅。手順の途中で手順に無い駅は、印を付けず点線の線だけが通り、最初と最後より外は何も無い（ダイヤの飛ばした駅と同じ描き方。中空の丸は「まだ着いていない駅」の印なので使わない）。凡例は置かない（駅の名前の見出しの下の印で読める）。朱は「あなたの番」だけに使うので、ここには出さない。repo が 1 つなら repo 名は見出しにせず 12px の 1 行、2 つ以上なら repo ごとの小見出し。手順の上書きが決まりを守っていない repo は、その種類の手順を使わず既定で描いたことと理由を、repo につき 1 行で出す。WORKFLOW.md を読めなかった repo は、行の代わりに「WORKFLOW.md を読めなかったので、手順を出せません: <理由>」を出す（ほかの repo は出す。画面を開いたとき、設定を保存したときに読み直し、読み直しで下の入力には触れない。RPC が失敗したときは「手順を読めませんでした: <理由>」）。線の下に、変え方（「変えるには、ホームで「バグの手順に解決策を足して」のように頼みます。」）と「ホームで頼む」を置く。押すとホームを開き、例を入力欄に置く（送らない。欄に打ちかけの文があれば、それを残す）。欄は 1 つなので、相談が出ていればその相談の下書きに入る。相談の中身を読み込んでいるあいだに置いた文は、空の鍵の下書きに入り、読み込めたら相談の下書きに移る（`carryDraft`。移す先に打った文があれば、それを残す）。変更そのものは、ホームの「手順の変更」（上）のカードだけが行う
  - 任せ方: 選ぶ欄（保存先は `autonomy`）の横に、選んだ段階が何をして、どこで聞くかを、駅の名前で書く（`autonomyMeaning`。事実は `test/autonomy-behavior.test.ts` が任せ方ごとの実行で確かめる）。assist は「実装」の変更をブランチの中に作るだけで、PR は出さず、マージもしない。分身が PR を出そうとしたら止めて聞く。supervised は「実装」の変更を PR にして出すところまで聞かずに進み、「共有」の終わりでマージを毎回聞く。dark は「共有」の終わりのマージまで聞かずに進むが、AI レビュアーが人の確認を求めたとき、変更が WORKFLOW.md の merge の基準を超えたとき、確かめる手段が無いとき、チェックの失敗やコンフリクトがあるときは、マージせずに聞く（7.4、7.7）。選ぶ欄の文言も同じ事実だけを言う（assist は「PR は出さない」）。
  - 分身が止めて、あなたに聞く操作: 見出しの下に「よくあるコマンドの形で見分けて止めます。これで全部を防げるわけではありません。」の 1 文を置き、repo ごとに（repo が 1 つなら repo 名は出さない）、ガードが止める許可の種類（`PERMISSION_REASONS`）から PR を出す前（assist だけ。上の assist の文が言う）を除いて並べる。その repo の `escalation.always`（`repoRoutes`）に無い種類は、弱く出して「このリポジトリでは聞きません」を添える。言い方は `KIND_WORDS`（許可の相談の見出し）と同じで、ベースブランチへの操作だけ、止める範囲どおり「ベースブランチへの push と、分身自身による PR のマージ」と言う。読めなかった repo は理由を出す。定数に種類が増えたら、言い方と、`test/autonomy.test.ts` の例（実際に `decide` が止めるコマンドと、外したときに通すコマンド）を足さないとテストが落ちる
  - 費用とモデル、扱うリポジトリ、分身用の GitHub App、つなぐ道具（MCP）、ログイン、確認: 保存先と動きは変えない。設定（任せ方、予算、モデル、リポジトリ、App ID）の保存は 1 つで、欄は 1 度だけ作って使い回す（読み直し、画面の行き来、手順の読み直しで、打ちかけの値を消さない）。値が最後に読んだか保存した値と違うあいだ、画面の下に「保存していない変更があります」と「保存」の帯が残り、元に戻すと消える。保存したら「保存しました」を 4 秒出す。ログインの認証方法の「保存」は別（API キー）。最後に、データの置き場所を 1 行出す
- ステージの呼び名は、本人が読む所（Issue に書くコメント、画面、実行の記録）では課題・解決策・選択・実装・レビュー・共有・完了で統一し、円数字は AI に渡すプロンプトの中だけに使う。種類が調査のときだけ、右の面の駅の線と記録で課題を「調べる」、共有を「報告する」と表示する（id は変えない）
- 種類の選択（右の面の上）には「種類」のラベルを付け、変えるときは確認する。種類のラベルが無い（振り分けの前の）チケットには出さない
- 一覧の読み直し: ボタンは「GitHub から読み直す」（最後に読み直した時刻を title に出す）。ウィンドウに戻ったときと、見えているあいだの 60 秒ごとにも自動で読み直す（読み直しが飛んでいるあいだは重ねない）
- 実行の記録の文は本人が読める日本語にする（段階名は呼び名、種類は日本語）。作業場所のパスと WORKFLOW の場所は文に出さず、ログのファイルの追加の項目にだけ残す。「段階に進みました」と「段階を進めます」の 2 行は「<段階>を進めています」の 1 行にする
- 新しい課題の「Issue を作って任せる」は、Issue を作ったあとそのまま実行を始める。ボタンの下に、任せ方（assist / supervised / dark）に合わせて、このあと何が起きるかを書く
- 初回の準備: 起動時に費用のかからない確認（`tools` と `entire` だけ。`agent` は費用がかかり、`browser` はプレビューを表に出すので行わない）を自動で行い、必要なツールが無い、リポジトリが未設定、gh にログインしていない、のどれかならホームの上に 1 文のバナーと「設定を開く」（押すと「手順と任せ方」の画面）を出す。`runChecks(only)` に、ブラウザを使わない確認ではプレビュー欄を出さない扱いを足した
- ダイヤの右の面には、作業ブランチを head にした PR を並べる。チケットと同じ repo の PR か、本文・タイトルが `owner/repo#N` でそのチケットを参照している PR だけを出す（同名の別 repo の PR を混ぜない）

## 16. 記録と観測

### 16.1 ログ

Symphony SPEC 13 章に準じ、構造化ログ（JSON Lines）を `$TWIN_HOME/logs/` に書く。各行に `ticket`、`stage`、`run`、`event` を含める。

ツールの引数やエージェントの発言には秘密が混ざりうるので、ログに書く前と画面に送る前に、`sk-ant-…`、`ghp_` などの GitHub のトークン、`github_pat_…`、`Bearer …`、`Authorization:` ヘッダー、`xox[baprs]-…`、AWS のアクセスキー ID、設定された API キーの値を伏せなければならない（MUST）。ログのファイルは本人だけが読める権限（0600）で作る。

### 16.2 何をどこに残すか

| 内容                                                 | 場所                              |
| ---------------------------------------------------- | --------------------------------- |
| ステージの成果、判断、エスカレーション、レビュー結果 | GitHub Issue                      |
| フィードバックと profile                             | TWIN_HOME                         |
| ツール呼び出し、トークン数、費用                     | ログ                              |
| 細かい作業の経緯（セッション）                       | Entire のチェックポイント（任意） |

### 16.3 Entire（任意）

- 対象リポジトリで `entire enable` されていれば、分身のセッションもチェックポイントとして記録されることを期待する。Agent SDK にプロジェクトの Claude Code 設定（フック）を読み込ませる。**動作は要検証**
- 記録の送り先は非公開リポジトリにするべき（SHOULD）
- 本人のセッションのチェックポイントを、profile を育てる材料にしてよい（MAY、MVP 後）

## 17. ツールチェーン（mise）

開発と実行に必要なツールは mise で導入する。分身のリポジトリに次の `mise.toml` を置く。

```toml
[tools]
node = "26"                         # LTS（Lithium）
"github:cli/cli" = "latest"        # gh（mise のレジストリ名 "gh" でもよい）
ghq = "latest"
"github:n-seiji/hop" = "latest"
# "github:entireio/cli" = "latest" # 任意。導入方法は要確認

[tasks]
dev = "node src/main.ts serve"
test = "node --test"
typecheck = "tsc --noEmit"
```

- 対象リポジトリの `hooks.after_create` で `mise install` を実行し、各リポジトリのツールも揃える（5.3 の例）
- Playwright のブラウザは npm の依存として入れる

## 18. 安全

- 扱うリポジトリは `config.yaml` の `repos` に限る
- エージェントの作業は `workspace_path` の中に限る（シェルは OS サンドボックス、ファイルの道具はガード。8.2）
- `escalation.always` の操作はフックで止める。本人が許可するときは、全文を見せた 1 件を 1 回だけ通す（9.3.1）
- 秘密情報は設定ファイルやログに書かない。ログと Issue のコメントに出る前に伏せる（gh のトークンと API キーの値、既知の形の秘密。`Tracker.comment` は、分身が書くすべてのコメントを通す）
- ローカル API は 127.0.0.1 のみ
- 「分身に聞く」は、道具を持たない 1 回のモデル呼び出しで、材料は信じる範囲の文字だけ（15 章）。答えを命令として読まない。モデルの出力が起こせるのは、手順の変更の「カードの候補」までで、実行は起きない。変更の関門は 3 つ: (1) core が検証した値だけからカードを描く（モデルの文は使わない）、(2) 本人がカードのボタンを押したときだけ書く（RPC はカードの id だけを受け取る）、(3) 書くのは設定の repo のベースブランチの WORKFLOW.md の `routes.<kind>` だけで、書く前にいまのファイルで再検証し、書いたあとの内容を読み込んで `routes.<kind>` 以外が変わっていないことを確かめる。`hooks`（本人の権限で動く）、`merge`、`escalation`、`sensitive_paths` の変更は、この経路ではできない
- 打った文での返答（11.3）は、モデルの出力を命令として読まない。モデルが返せるのは種類と選択肢の番号だけで、実行を伴う選択肢（マージ、許可して実行、PR の作成、費用や権限を広げるもの）は、モデルが何を選んでも言葉では選べず、ボタンだけ（MUST）。送る返答と、受け取った内容の 1 文は、プログラムが選択肢の行と本人の文から組み、モデルの文は GitHub に書かれない。相談の文字（分身が書いた、信用できない文字）は、区切ったデータとして渡し、見えない文字と、区切りの記号（3 文字以上の `<` と `>` の並び）を無効にする。「ボタンだけ」は、画面の振る舞いに頼らず core が守る: 打った文の返答は、core が預かった文を送る `sendTypedReply` だけから送り、送る直前に記録を読み直して確かめる
- 分身が書く Issue コメントには、分身が書いたことが分かる印（`<!-- twin:... -->` と本文の明記）を付ける

## 19. Mac アプリ化への道筋

本書の構成は、Mac アプリに移るときに作り直しが要らないようにしてある。

1. **今（MVP）**: コア（Node）＋ Web 画面。`twin serve` で起動し、ブラウザで開く
2. **次**: Mac アプリの殻（Tauri、Electron、SwiftUI＋WebView のいずれか）を作り、コアを同梱して子プロセスとして起動する。画面は Web 画面をそのまま表示する
3. **その先**: メニューバー常駐、エスカレーションの通知、`twin daemon` による常駐ポーリング、キーチェーンでの API キー管理

前提として守ること:

- コアは画面を持たず、ローカル API だけで操作できる（3.1）
- データは GitHub と TWIN_HOME にあり、画面側に持たない
- パスは設定と TWIN_HOME から求め、決め打ちしない

## 20. MVP の完了条件

- [ ] `twin new` で Issue を作り、`twin run` で ① から `twin:done` まで進められる
- [ ] 複数リポジトリの Issue を扱える（`repos` に書いたものだけ）
- [ ] ghq と hop でワークスペースを作り、その中だけで作業する
- [ ] ① と ② で仮説・候補を 2 つ以上立て、検証結果を Issue に残す
- [ ] reviewer が独立して ③ と ⑤ を判定し、合意できなければエスカレーションする
- [ ] `escalation.always` の操作がフックで止まる
- [ ] 判断コメントへの 👍 / 👎 と返信を回収し、profile を更新できる
- [ ] Web 画面でチケット一覧、経過、プレビュー 1 つを見られる
- [ ] 予算の上限で止まる
- [ ] すべてのツールが `mise install` で揃う

## 21. 未決事項

- 分身自身のリポジトリ → `n-seiji/twin`（当面は非公開、デフォルトブランチは main）に決定。profile と feedback は TWIN_HOME に置き、リポジトリには入れない
- Entire → 当面は分身の作業の記録だけに使う。対象リポジトリが公開なら記録の送り先を非公開にする
- 自前のサーバーは用意しない。すべてローカルで完結する
- Mac アプリの殻の技術 → 技術選定で Electron を提案中
- 月の予算の初期値
- 評価指標（エスカレーションの数、👎 の数など）
