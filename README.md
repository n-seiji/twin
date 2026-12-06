# twin

本人の代わりにプロジェクトを前に進める「分身」の Mac アプリ。
GitHub Issue を受け取り、課題の深掘り → 解決策の比較 → 実装 → AI レビュー → 結果共有までを進め、AI では判断できないときだけ本人に聞く。すべて本人のマシン上で動く（自前のサーバーは持たない）。

- 要件: [docs/requirements.md](docs/requirements.md)
- 仕様: [docs/spec.md](docs/spec.md)（[Symphony SPEC](https://github.com/openai/symphony/blob/main/SPEC.md) に準拠して拡張）
- 技術選定: [docs/tech-selection.md](docs/tech-selection.md)

> 現在は**試作**の段階。技術選定で決めた構成（Electron ＋ Claude Agent SDK ＋ Playwright）が動くかを確かめている。

## 必要なもの

- macOS
- [mise](https://mise.jdx.dev/)（Node、pnpm、gh、ghq、hop をまとめて入れる）
- Claude のサブスクリプション（この Mac の Claude Code にログイン済み）か、Claude Console の API キー

## 動かす

```sh
mise install          # ツールを揃える
pnpm install
mise run dev          # アプリを開発モードで起動（= pnpm start）
```

起動したら、左の「Claude の認証」でサブスクリプションか API キーを選び、「確認を実行」を押す。

| 認証 | 動き |
|---|---|
| サブスクリプション | この Mac の Claude Code のログインを使う。別のトークンを使うときは `claude setup-token` の出力を貼る |
| API キー | 入力した API キーを使う（従量課金） |

トークンや API キーは macOS のキーチェーンで暗号化して保存する。サブスクリプションを選んだときは、シェルに `ANTHROPIC_API_KEY` が残っていても分身には渡さない（API キーが優先されて従量課金になるのを防ぐ）。

## 試作で確かめること

| # | 確かめること | コンテナ（Linux）での結果 | Mac で確かめる |
|---|---|---|---|
| 1 | Electron の utility プロセスで Agent SDK が動くか | **OK**（サブスクリプションの認証で返事が返った） | 同じく確認 |
| 2 | 画面内のブラウザ（WebContentsView）を Playwright が CDP で操作できるか | **OK**（ボタンを押した結果と入力した文字がプレビュー欄に反映された） | 同じく確認 |
| 3 | Agent SDK から動かした分身の作業が Entire に記録されるか | 未確認（コンテナに Entire CLI が無い） | 下の手順 |
| 4 | Finder から起動したアプリが、mise で入れたツールを見つけられるか | gh は見つかった。ghq・hop はコンテナに無く未確認 | Finder から起動して「確認を実行」 |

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
mise run check        # 型チェックとテスト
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
  main/secrets.ts     認証設定の保存（キーチェーンで暗号化）
  preload.ts          renderer に公開する API
  renderer/           画面（左: 設定と確認結果）
  core/               分身の本体（utility プロセス）。Electron に依存させない
    entry.ts          utility プロセスの入口
    env.ts            Agent SDK に渡す環境変数（認証、PATH）
    checks/           試作の確認 4 点
  shared/types.ts     main・core・renderer で共有する型
```
