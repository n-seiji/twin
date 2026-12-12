# リリース

`package.json` の `version` を上げる変更を `main` にマージすると、`.github/workflows/release.yml` が動く。流れは 4 つのジョブ。

1. `check`: 出すかどうかを決める（下の「いつリリースが始まるか」）。出すときは、`release` と `signing` の environment が文書どおりであることも確かめ、違えば失敗する（必須レビュワーは n-seiji だけ、管理者のバイパス無し、デプロイできるブランチは `main` だけ）
2. `build`: 署名しない `twin.app` を作って artifact に置く。第三者のコード（`pnpm install`、Forge）が動くので、secret は渡さず、トークンは読み取りだけにする
3. `sign`: `signing` environment の secret で `scripts/sign-app.sh` が署名し、`scripts/notarize.sh` が公証し、staple して zip にする。そのあと、チェックサムを計算し、タグと release の確認をして、draft の release に直接アップロードする。リポジトリのうち `scripts/` と `build/` の shell と plist だけを使い、依存のコードは動かさない。署名済みの zip は Actions の artifact にしない（公開リポジトリの artifact は、ログインしていれば誰でもダウンロードできるため）。最後に、署名しない app の artifact を消す
4. `publish`: あなたが `release` environment を承認すると、draft の中身が `sign` のチェックサムと一致し、余計なファイルが無いことを確かめ、attestation を付けて release を公開する。`vX.Y.Z` タグは公開の時点で GitHub がマージ済みのコミットに作る。手でタグは打たない

リリースは必ず Developer ID で署名して公証する。下の 5 つの secret（`signing` environment）が揃っていなければ、`sign` ジョブは署名の前に失敗する（署名なしで出すフォールバックは無い）。署名は Electron Forge ではなく codesign を直接使い、内側（dylib、framework、Helper）から外側（`twin.app`）の順に、hardened runtime と `build/entitlements.mac.plist` で行う。

### いつリリースが始まるか

`package.json` が変わる push で `check` が動く。`vX.Y.Z` の release・draft・git タグがすでにあれば何もしない。無ければ次のとおり。

- 手動実行（`workflow_dispatch`）: 始まる（最初のリリースはこれ）
- push: 前の版（`github.event.before`）から `version` が変わっていれば始まる。変わっていなくても、このリポジトリに公開済みの release が 1 つでもあれば始まる。公開済みの release が 1 つも無いときに `version` が変わらない push（依存の更新）は、何もしない。前の版を `X.Y.Z` として読めないときは「変わっていない」とみなし、ログに残す

公開済みの release があるとき、現在の版が未リリースなら、`package.json` を変える次の push が必ずそれを始める。承認待ちの run は、あとから来た run に押しのけられて取り消されることがある（下の「却下・再実行・期限切れ」）が、取り消された版の bump は、次の `package.json` の push（依存の更新でもよい）が拾う。

## 初回の準備

Apple Developer Program への加入が要る。

### 1. Developer ID Application 証明書

1. キーチェーンアクセス > 証明書アシスタント > 認証局に証明書を要求。CSR をディスクに保存する。
2. developer.apple.com > Certificates, IDs & Profiles > Certificates > + > Developer ID Application。G2 Sub-CA を選び、CSR をアップロードし、`.cer` をダウンロードして開き、ログインキーチェーンに入れる。
3. キーチェーンアクセス > 自分の証明書で「Developer ID Application: ...」を、パスワード付きの `cert.p12` として書き出す。

証明書にはあなたの本名が入り、Gatekeeper のダイアログと `codesign -dvv` に出る。

### 2. App Store Connect API キー

1. appstoreconnect.apple.com > ユーザとアクセス > 統合 > App Store Connect API > チームキー > +。ロールは Developer。
2. `AuthKey_<KEYID>.p8` をダウンロードする（ダウンロードは 1 回だけ）。
3. そのページに出る Key ID と Issuer ID を控える。

### 3. environment を作る

```sh
scripts/setup-release-env.sh
```

最初に実行する。`main` ブランチだけがデプロイできる environment を 2 つ作る（ほかのブランチのポリシーは消す）。

- `signing`: `sign` ジョブ用。署名・公証の secret を置く。レビュワーは無し
- `release`: `publish` ジョブの承認ゲート。あなたが必須レビュワー

何度実行しても安全。レビュワーはログイン名を引数か `REVIEWER` で、リポジトリは `REPO` で変えられる。実行しないと、GitHub は初回の使用時にレビュワーもブランチ制限も無い environment を作る。ただし `check` が environment の設定を確かめ、文書どおりでなければリリースを始めずに失敗するので、`publish` が承認なしで動くことは無い。確認:

```sh
gh api repos/n-seiji/twin/environments/signing -q '.protection_rules'
gh api repos/n-seiji/twin/environments/release -q '.protection_rules'
gh api repos/n-seiji/twin/environments/signing/deployment-branch-policies -q '.branch_policies'
gh api repos/n-seiji/twin/environments/release/deployment-branch-policies -q '.branch_policies'
```

### 4. environment の secret

リポジトリの中で、実ファイルと実際の値を使って実行する。何も echo されない。secret は `main` 上のジョブだけが使える `signing` environment に置くので、ほかのブランチの workflow は読めない。

```sh
base64 -i cert.p12 | gh secret set DEVELOPER_ID_P12_BASE64 --env signing
gh secret set DEVELOPER_ID_P12_PASSWORD --env signing   # 入力が出る（表示されない）
base64 -i AuthKey_ABC123DEFG.p8 | gh secret set ASC_KEY_P8_BASE64 --env signing
gh secret set ASC_KEY_ID --env signing                  # Key ID を入力
gh secret set ASC_ISSUER_ID --env signing               # Issuer ID を入力
```

終わったら `cert.p12` と `.p8` を消すか、パスワードマネージャーに移す。5 つが揃っていなければ、`sign` ジョブが署名の前に失敗する。API キーは、このリポジトリ専用の Developer ロールのものを使う（ほかのリポジトリと共用しない）。

同じ 5 つをリポジトリ全体の secret にも置かない。environment で動くジョブはリポジトリ全体の secret も読めるので、`main` だけという制限をすり抜ける。`gh secret list` に出る全体の secret に、この 5 つが無いことを確かめる。

`RELEASE_ENABLED` を `true` にするのは、5 つの secret を置いたあと（下の「リリースを有効にする」）。

## リリースを有効にする

リリースには署名の secret が要るので、secret が揃うまでは `main` への push で何も起こさない。リポジトリ変数 `RELEASE_ENABLED` が `true` でなければ、`check` ジョブは「release disabled」とログに出して終わる（失敗にはしない）。上の「初回の準備」をすべて終えてから有効にする。

```sh
gh variable set RELEASE_ENABLED --body true
```

止めるときは `gh variable delete RELEASE_ENABLED`。

## リリースの手順

1. PR で `package.json` の `version` を新しい版（`X.Y.Z`）にして `main` にマージする。
2. `check` が、上の「いつリリースが始まるか」のとおり判断する。始まらないときは `check` だけが動き、残りは飛ばす。
3. `build` と `sign` が進み、draft の release ができる。Releases で draft（ファイルとノート）を確認する。必要ならダウンロードして下の確認を行う。
4. Actions の run で「Review deployments」を開き、`release` を承認する。`publish` がチェックサムを確かめ、attestation を付け、release を公開する。

最初のリリース（公開済みの release がまだ無い）は、`version` を上げたマージではなく手動で始めてもよい: Actions > release > Run workflow を `main` で実行する。手動実行は、版が変わったかを見ずに「この版の release もタグも無い」ことだけを見る。`RELEASE_ENABLED` が `true` のとき、`main` 以外から実行すると `check` で失敗する（`true` でなければ、どこから実行しても何もしない）。

### 成果物

macOS の runner（`macos-latest`）は arm64 なので、作るのは Apple Silicon 向けの 1 つだけ。Intel Mac 向けは出さない。

- `twin-X.Y.Z-arm64.app.zip`（中身は `twin.app`）
- `twin-X.Y.Z-arm64.app.zip.sha256`

### 承認の前に公開されるもの

公開される:

- Actions のログ。署名者の名前と Team ID はログでマスクする（release と一緒に、署名済みの app の中で公開される）。
- Actions の artifact は、公開リポジトリでは、GitHub にログインした人なら誰でもダウンロードできる。ただし置くのは署名しない app だけで、保持期間は 1 日、`sign` の最後に消す。署名済みの zip は artifact にしない。

公開されない: タグ、attestation、release のページ。draft は書き込み権限のある人にしか見えない。タグ、release、attestation は承認のあとに出る。

### 却下・再実行・期限切れ

- 却下: 「Review deployments」で却下する（または run をキャンセルする）。そのあと `gh release delete vX.Y.Z --yes`。タグはまだ無いので、ほかに片付けるものは無い。署名しない app の artifact は `sign` が消すが、それ以前に止まった run の分は、1 日で消える（急ぐなら Actions の run のページから消す）。却下した版は未リリースのまま残るので、公開済みの release があるうちは、次の `package.json` の push（依存の更新でも）がその版をもう一度始める。始めたくなければ、版を上げるか戻す。手動で始めるなら Actions > release > Run workflow を `main` で実行する。
- 承認待ちの run は、承認・却下・期限切れ（30 日）まで `release` の concurrency group を持ち続ける。その間、あとの run は最新の 1 つだけが待ち、古い待ちはキャンセルされる。各 run は自分のコミットの版を読む。キャンセルされた run の bump は、あとの run の `before` がすでに新しい版を含んでいても、「公開済みの release があり、現在の版が未リリース」で拾われる（最初のリリースの前は、手動実行で始める）。
- `build` や `sign` が失敗したとき、`sign` だけの再実行は、artifact（保持 1 日）がある間だけ動く。1 日を過ぎたら、新しい run を始める（Run workflow）。`sign` の中で draft の作成だけが失敗した場合は、`sign` を再実行すれば、前回の draft が残っていれば続きから上書きし、2 つ目の draft は作らない。
- 期限が切れると draft が残り、新しい run はそれを見て飛ばす。draft を消し（`gh release delete vX.Y.Z --yes`）、`main` で Run workflow を実行する。
- draft がすでにあるとき、「Re-run all jobs」は何も起こさない（`check` が draft を見て `build` 以降を飛ばす）。失敗した `publish` だけを再実行するか、draft を消して新しい run を始める。draft がまだ無い（`build` や `sign` が失敗した）ときは、`check` が通るので、build と sign をやり直す。
- run は、始めたコミットの `release.yml` を使う。`publish` が壊れていたら、draft を消して `main` を直し、もう一度 workflow を実行する。
- `publish` は `GITHUB_TOKEN` を使うので、`release: published` で動く別の workflow は起動しない。
- attestation は、アプリを作った macOS ではなく、承認のあとの ubuntu で付ける。`publish` は先に、draft のファイルを `sign` が渡したチェックサムと照合し、zip と `.sha256` 以外のファイルがあれば失敗するので、`sign` が作ったものだけに付く。
- 「release がまだ無い」ことの確認は、drafts が見える `contents: write` を持つ `check` と `sign` が行う（`build` は読み取りだけで、draft が見えない）。`sign` は、公開済みの release かタグがあれば失敗する。`publish` は公開の直前にもタグを確かめる。

## 結果を確かめる

```sh
gh release download vX.Y.Z --repo n-seiji/twin --pattern '*.app.zip' --dir /tmp/twin-release && cd /tmp/twin-release
ditto -x -k twin-X.Y.Z-arm64.app.zip .
codesign --verify --deep --strict --verbose=2 twin.app
xcrun stapler validate twin.app
spctl --assess --type execute --verbose=4 twin.app   # source=Notarized Developer ID
```

workflow も同じ確認を行い、公証済みとして受け入れられなければ失敗する。

## 補足

- `forge.config.mts` は署名しない。手元の `pnpm make` も、workflow の `build` も、署名しない app を作る。署名は `sign` ジョブだけが `scripts/sign-app.sh` で行う。手元で手順を確かめるなら、`scripts/sign-app.sh <twin.app のコピー> -`（ad-hoc 署名。本物の identity は使わない）。これは署名の順序と `codesign --verify` を確かめるだけで、できた app は起動しない（Team ID が違う署名の framework は library validation で読み込めない）。コピーに対して実行する。
- entitlements は `build/entitlements.mac.plist`（allow-jit のみ）。Electron の既定との違いはファイルの先頭に書いてある。
- 加入が切れても、公証済みのリリースは動き続ける。新しいものの署名と公証はできなくなる。
- Developer ID の指定要件は Team ID と bundle identifier で決まり、コードのハッシュではない。bundle identifier は `io.github.n-seiji.twin`（`forge.config.mts` の `appBundleId`）で、最初のリリースのあとは変えない（変えると別のアプリとして扱われ、保存済みの設定や許可が引き継がれない）。
- 第三者のコード（`pnpm install`、Forge）が動くのは、secret の無い読み取り専用の `build` ジョブだけ。署名の secret を持ち release を書き込む `sign` は、依存のコードを動かさない。
- app には、core がバンドルせずに読む `@anthropic-ai/claude-agent-sdk` と `playwright-core` を、`forge.config.mts` の `packageAfterCopy` が node_modules ごと入れる。同梱の Claude Code（`claude-agent-sdk-darwin-arm64/claude`、約 390MB）は、asar の中からは起動できないので `app.asar.unpacked` に出す。
- 同梱の Claude Code は Anthropic の Developer ID で署名済みで、JIT などの entitlements も Anthropic のものが付いている。`scripts/sign-app.sh` はこれを署名し直さず、Anthropic（Team Q6L2SF6YDW）の署名・hardened runtime・timestamp があることだけを確かめる。ファイルが無いとき、`app.asar.unpacked` に他の実行ファイルがあるときは失敗する（署名し直すと entitlements が外れて起動できなくなる）。
- 未確認: 別の Team の Developer ID で署名された実行ファイルを含んだ app が、公証を通ること。最初のリリースで確かめる。
