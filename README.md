# twin

本人の代わりにプロジェクトを前に進める「分身」の Mac アプリ。
GitHub Issue を受け取り、課題の深掘り → 解決策の比較 → 実装 → AI レビュー → 結果共有までを進め、AI では判断できないときだけ本人に聞く。すべて本人のマシン上で動く（自前のサーバーは持たない）。

- 要件: [docs/requirements.md](docs/requirements.md)
- 仕様: [docs/spec.md](docs/spec.md)（[Symphony SPEC](https://github.com/openai/symphony/blob/main/SPEC.md) に準拠して拡張）
- 技術選定: [docs/tech-selection.md](docs/tech-selection.md)

> 現在は **MVP を作っている**段階。チケット（Issue）を ① から完了まで進める本体はできた。フィードバックの回収とプレビューはこれから。

## 必要なもの

- macOS
- [mise](https://mise.jdx.dev/)（Node、pnpm、gh、ghq、hop をまとめて入れる）
- Claude のサブスクリプション（この Mac の Claude Code にログイン済み）か、Claude Console の API キー

## 動かす

```sh
mise install          # ツールを揃える
pnpm install
pnpm dev              # アプリを開発モードで起動（mise run dev でも同じ）
```

起動したら次の順に設定する。

1. 右上の「設定」: 扱うリポジトリ（`owner/repo`）、任せ方、予算を保存する。Claude の認証（サブスクリプションでログインするか API キー）を選ぶ
2. 同じ「設定」の下の「確認」: 「確認を実行」で、gh・ghq・hop と Agent SDK が使えるかを見る。起動時に、ツール（`tools`）と Entire だけは自動で確かめ、足りないものがあればボードの上に知らせる（費用のかかる Agent SDK の確認は押したときだけ）
3. 左の列: 「新しい課題を渡す」の「Issue を作って任せる」で、Issue を作ってそのまま分身を始める。既存の Issue を任せるか、チケットを選んで「始める」もできる

分身は Issue に経緯（各ステージの成果、判断、AI レビュー、本人への質問）を書きながら進め、次のどれかで止まる。

- 完了（`twin:done`）。マージは本人（任せ方が Dark なら分身）
- 本人の判断が要る（`twin:needs-human`）。チケットの画面に、これまでの流れと相談（背景、止めた操作、選択肢、おすすめ）が出るので、選択肢を選んで 1 つのボタンで答える（補足は任意。結果を貼ってほしい選択肢には貼る欄が出る）。ボードのカードには、何を聞かれているかの 1 行が出る。答えは Issue にコメントとして残り、続きから進む。実行の記録はアプリを開き直しても直近 7 日分が読み戻される
- 予算の上限、失敗、中止

### 種類とステージ

チケットは種類で通るステージが変わる。種類が決まっていない新しいチケットは、分身がまず読み取りだけで振り分ける（Issue のラベル `twin:kind/<kind>` を付け、理由とゴールを 1 件コメントする）。本人が Issue にラベルを付けておくか、チケットの画面の種類の選択で変えると、その種類の手順になる。

| 種類                  | 通るステージ                                                 |
| --------------------- | ------------------------------------------------------------ |
| 機能（feature）       | 課題 → 解決策 → 選択 → 実装 → レビュー → 共有 → 完了         |
| バグ（bug）           | 課題 → 実装 → レビュー → 共有 → 完了                         |
| 記載の修正（docs）    | 実装 → レビュー → 共有 → 完了                                |
| 調査（investigation） | 課題 → 共有 → 完了（ファイルは変更せず、所見を報告するだけ） |

実装があれば、どの種類でも独立した AI レビューを通る。途中で省いたステージが要ると分かったら、種類を広げて戻る。リポジトリの `WORKFLOW.md` の `routes` で手順を変えられる（詳しくは `docs/spec.md` 4.2）。

### MCP

「設定」の MCP から、MCP サーバーを追加・削除し、ブラウザでログインできる。中身は同梱の Claude Code の `claude mcp add / list / remove / login` で、設定は Claude Code のユーザー設定（`~/.claude.json`）に入る。

- 普段の Claude Code でつないだ MCP（claude.ai のコネクタを含む）も、そのまま分身が使える。分身のエージェントは Claude Code の設定（ユーザー・プロジェクト）を読み込んで動くため
- ヘッダーや環境変数に入れた API キーは Claude Code の設定に渡すだけで、twin は保存しない。リモートの MCP は、なるべく「ブラウザでログイン」（OAuth）を使う

### 任せ方

| 任せ方             | 本人を待たずにやること | 本人に聞くこと    |
| ------------------ | ---------------------- | ----------------- |
| Assist             | ブランチの中の作業     | PR を出す、マージ |
| Supervised（既定） | draft の PR を出すまで | マージ            |
| Dark               | マージまで             | —                 |

どの任せ方でも、ベースブランチへの直接の push、デプロイ、課金、データの削除、外部への送信は止めて本人に聞く（`src/core/guard.ts`）。

| 認証               | 動き                                                                                                                                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| サブスクリプション | 「Claude でログイン」を押すとブラウザが開き、ログインすると自動で戻る。ログインは同梱の Claude Code（`claude auth login`）が保存し、この Mac の Claude Code と共有される。ブラウザから戻れないときは、表示されたコードを画面に貼る |
| API キー           | 入力した API キーを使う（従量課金）                                                                                                                                                                                                |

API キーは macOS のキーチェーンで暗号化して保存する。twin 自身はサブスクリプションのトークンを持たない。サブスクリプションを選んだときは、シェルに `ANTHROPIC_API_KEY` が残っていても分身には渡さない（API キーが優先されて従量課金になるのを防ぐ）。

## 試作で確かめること

| #   | 確かめること                                                           | コンテナ（Linux）での結果                                            | Mac（開発モード）での結果                                                |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1   | Electron の utility プロセスで Agent SDK が動くか                      | **OK**（サブスクリプションの認証で返事が返った）                     | **OK**（API キーで返事が返った）                                         |
| 2   | 画面内のブラウザ（WebContentsView）を Playwright が CDP で操作できるか | **OK**（ボタンを押した結果と入力した文字がプレビュー欄に反映された） | **OK**                                                                   |
| 3   | Agent SDK から動かした分身の作業が Entire に記録されるか               | 未確認（コンテナに Entire CLI が無い）                               | Entire CLI は見つかった。記録は MVP のコミット機能ができてから下の手順で |
| 4   | Finder から起動したアプリが、mise で入れたツールを見つけられるか       | gh は見つかった。ghq・hop はコンテナに無く未確認                     | ターミナルから起動して OK。Finder からの起動は .app にできてから         |

画面を出さずに確認だけ実行して結果を JSON で出すこともできる。

```sh
mise run spike        # = pnpm spike。結果は標準出力と userData の spike-report.json
```

### Entire の確認手順（3）

1. Entire CLI を入れ、試しに使うリポジトリで `entire enable` する
2. 分身にそのリポジトリでコミットさせる（MVP で実装する。試作では未対応）
3. `entire checkpoint list` にチェックポイントが出るかを見る

## 開発

```sh
mise run check        # 型チェック、lint（oxlint と oxfmt の整形チェック）、テスト
TWIN_LIVE=1 pnpm vitest run test/live   # 本物の Agent SDK で ① を 1 回動かす（費用がかかる）
```

### 依存パッケージの安全

`pnpm-workspace.yaml` で次を設定している。

- `allowBuilds`: ビルドスクリプト（postinstall など）は許可した依存しか実行しない。今は許可が必要な依存がない
- `minimumReleaseAge`: 公開から 3 日経っていないパッケージは入れない
- `enableGlobalVirtualStore: false`: CVE-2026-145650 が影響する機能を使わない
- pnpm は 12.26.0 に固定（2026 年に報告された脆弱性の修正版）

## 構成

```
src/
  main.ts             main プロセス: ウィンドウ、プレビュー欄、IPC、本体の起動
  main/secrets.ts     認証設定と API キーの保存（キーチェーンで暗号化）
  preload.ts          renderer に公開する API
  renderer/           画面（ボード、リポジトリ一覧、チケットの画面とプルリク、設定）
  core/               分身の本体（utility プロセス）。Electron に依存させない
    entry.ts          utility プロセスの入口（main とのメッセージ）
    service.ts        画面から呼ぶ操作（チケット一覧、作成、実行、実行の記録、設定）
    run-log.ts        logs/ から実行の記録をチケットごとに読み戻す
    orchestrator.ts   1 つのチケットを止まるところまで進める（仕様書 7、10、11 章）
    prompts.ts        各ステージの進め方、出力の形、Issue に書くコメント
    agent.ts          Agent SDK で 1 回分のエージェントを動かす
    guard.ts          道具の使い方の制限（書き込みはワークスペースだけ、危ない操作は本人へ）
    tracker.ts        GitHub Issue の読み書き（gh api）
    workspace.ts      ghq の clone と hop の worktree
    workflow.ts       リポジトリごとの WORKFLOW.md
    home.ts           TWIN_HOME（config.yaml、profile.md、記録）
    domain.ts         ステージ、ラベル、ID、コメントの印
    claude-auth.ts    サブスクリプションのログイン（同梱の `claude auth`）
    mcp.ts            MCP の追加・削除・ログイン（同梱の `claude mcp`）
    env.ts            Agent SDK に渡す環境変数（認証、PATH）
    checks/           試作の確認 4 点
  shared/types.ts     main・core・renderer で共有する型
```
