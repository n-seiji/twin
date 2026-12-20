---
hooks:
  after_create: pnpm install
merge:
  verify: pnpm typecheck && pnpm lint && pnpm test
routes:
  docs: [problem, implementation, review, report, done]
---

このリポジトリ（twin 自身）で分身が作業するときの決まり。

- 変更したら `mise run check` を通す。
- 仕様（docs/spec.md）に関わる変更は、仕様書も合わせて直す。
