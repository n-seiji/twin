# twin 技術選定

> ステータス: 決定（Electron）。試作で確かめた結果は README を参照
> 前提: 最初から Mac アプリとして作る。自前のサーバーは用意せず、すべて本人のマシン上で完結して動く。

## 1. 前提条件

| 条件 | 出どころ |
|---|---|
| Claude Agent SDK で動かす（TypeScript） | 要件 8 章 |
| すべてローカルで動く。自前のサーバーは持たない。外に出るのは Claude API と GitHub（`gh`）と調査先だけ | 本人の指示 |
| 最初から Mac アプリにする | 本人の指示 |
| チケットごとに Web のプレビューを画面内に出し、すぐ切り替えられる | R-19, R-20 |
| 分身がブラウザを操作して「触ってみる」 | 3.1 |
| ツールは mise で導入する | R-26 |
| 分身のリポジトリは `n-seiji/twin`（当面は非公開） | 本人の指示 |

## 2. アプリの殻（いちばん大きな選択）

| 案 | 長所 | 短所 |
|---|---|---|
| **A. Electron** | Node が組み込まれているので、Agent SDK をそのまま動かせる。画面内の Chromium を Playwright から操作でき、**分身が触っている様子をそのままプレビュー欄で見られる**。実績が多い | アプリが大きい（150MB 前後）、メモリを多く使う |
| B. Tauri | 軽い。macOS 標準の WebView を使う | Node を別プロセス（サイドカー）として同梱する必要がある。標準の WebView（WKWebView）は Playwright から操作できないので、分身の操作と本人が見るプレビューが別のブラウザになる |
| C. SwiftUI ＋ Node のサイドカー | いちばん Mac らしい見た目と軽さ | Swift と TypeScript の 2 言語になる。B と同じくプレビューを分身と共有しにくい。作る量が多い |
| D. Electrobun などの新しい殻 | 軽く、Bun で書ける | 新しく、実績と情報が少ない |

**推奨: A. Electron。**
決め手は 2 つ。Agent SDK（Node）がそのまま動くこと。そして、画面内のブラウザを分身と本人が共有できること（分身が Playwright で操作している画面を、本人がプレビュー欄でそのまま見られる）。重さは、個人のマシンで使う道具なので許容できる。

## 3. 構成

```
Electron アプリ
├─ main プロセス        ウィンドウ、メニュー、IPC の窓口
├─ core（utility プロセス）  分身の本体。画面を持たない
│    Orchestrator / Agent Runner (Agent SDK) / Tracker (gh) / Workspace (ghq + hop) / Preview / Profile
├─ renderer             チケット一覧、経過、判断ログ（React）
└─ preview view         チケットの開発サーバーを表示（WebContentsView）
                         ↑ 分身も CDP 経由で同じものを Playwright で操作する
```

- core は Electron に依存しない TypeScript のモジュールとして書く。Electron からは utility プロセスとして起動する
- renderer と core のやり取りは IPC（仕様書 14 章の API と同じ操作を、IPC のメッセージとして定義する）
- 同じ core を CLI（`twin run` など）からも呼べるようにする。CLI は MVP 後
- HTTP サーバーは立てない。開発サーバー（プレビュー対象）は各リポジトリのものを localhost で起動するだけ

## 4. 技術一覧

| 領域 | 選択 | 理由 |
|---|---|---|
| 言語 | TypeScript | Agent SDK、Electron、画面を 1 言語でそろえる |
| 実行環境 | Node.js 26（LTS「Lithium」、mise で導入） | Agent SDK の実行環境 |
| パッケージ管理 | pnpm 12.26.0（mise で導入）。`allowBuilds` でビルドスクリプトを許可制にし、`minimumReleaseAge` で公開 3 日未満のパッケージを入れない | team と同じ。pnpm には 2026 年に複数の脆弱性が報告されているため、修正版に固定する |
| アプリの殻 | Electron | 2 章 |
| ビルド・配布 | Electron Forge（Vite プラグイン） | 公式の推奨。署名なしのローカルビルドで始め、配布するときに署名と公証を足す |
| 画面 | React ＋ Vite | 情報が多く、エージェントも書き慣れている |
| エージェント | `@anthropic-ai/claude-agent-sdk` | 決定済み |
| ブラウザ操作 | Playwright（`connectOverCDP` で画面内の Chromium に接続） | 分身とプレビューの共有 |
| GitHub | `gh` CLI | 決定済み |
| リポジトリ / worktree | ghq / hop | 決定済み |
| テンプレート | LiquidJS | Symphony の WORKFLOW.md のテンプレートに合わせる |
| 設定の形式 | YAML（`yaml` パッケージ） | Symphony に合わせる |
| テスト | Vitest（core）、Playwright（画面） | |
| 認証 | Claude のサブスクリプション（アプリの「Claude でログイン」ボタンからブラウザでログイン。中身は同梱の Claude Code の `claude auth login` で、ログインはこの Mac の Claude Code と共有）と API キーの両方に対応し、設定画面で切り替える | 本人の指示。どちらも需要がある |
| 秘密情報 | macOS キーチェーン（Electron の `safeStorage` の非同期 API） | トークンや API キーを平文で書かない |
| データの置き場所 | `~/Library/Application Support/twin`（TWIN_HOME） | Mac アプリの標準。profile と feedback はここに置き、コードのリポジトリには入れない |

## 5. 公開するときの注意（当面は非公開）

- `profile.md` と `feedback.jsonl` は本人の判断の記録なので、**コードのリポジトリには入れない**。TWIN_HOME（ローカル）に置く。バックアップしたい場合は別の非公開リポジトリにする
- 分身が作業する各リポジトリで Entire を使う場合、セッションの記録は push される。対象リポジトリが公開なら、記録の送り先を非公開リポジトリにする
- テスト用のデータやスクリーンショットに個人情報を入れない

## 6. Entire の扱い

- 当面は**分身の作業の記録だけ**に使う（本人は普段の開発で Entire を使っていない）
- 本人のセッションから判断基準を学ぶ使い方はしない
- Agent SDK から動かしたセッションが記録されるかは、最初の試作で確かめる

## 7. 確かめておくこと（最初の試作で）

1. Electron の utility プロセスで Agent SDK が動くか（SDK が内部で起動する Claude Code のプロセスを含めて）
2. 画面内の WebContentsView に、Playwright が CDP で接続して操作できるか
3. Agent SDK のセッションが Entire に記録されるか
4. mise で入れた `gh`、`ghq`、`hop` を、Finder から起動したアプリが見つけられるか（GUI アプリは シェルの PATH を引き継がないため、mise の shims の場所を明示する必要がある）
