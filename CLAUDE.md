# twin

本人の代わりにプロジェクトを前に進める「分身」の Electron 製 Mac アプリ。詳細は README.md と docs/。

- 仕様は docs/spec.md（Symphony SPEC 準拠）。変更するときは仕様書も合わせて直す。
- ツールは mise で入れる（`mise install`）。パッケージ管理は pnpm 12.26.0。`pnpm-workspace.yaml` の `allowBuilds` と `minimumReleaseAge` を緩めない。依存を足すときは公開から 3 日以上経った版を選ぶ。
- `src/core/` は Electron に依存させない（`entry.ts` だけが utility プロセスの API を使う）。将来 CLI からも呼ぶため。
- 秘密の値（API キー）は main プロセスの `src/main/secrets.ts` だけが扱う。サブスクリプションのログイン情報と MCP の設定は Claude Code に保存させ、twin では持たない（`src/core/claude-auth.ts`、`src/core/mcp.ts`）。renderer に戻さない。ログに出さない。
- 変更したら `mise run check`（= `pnpm typecheck && pnpm lint && pnpm test`）。
- 本人の判断基準（profile.md）やフィードバックの記録は、このリポジトリに入れない（コードとは分けてローカルの TWIN_HOME に置く。将来公開しても漏れないように）。
