# 課題を渡す

新しい課題を書いて Issue を作るか、既にある Issue を分身に任せる。

## Sub-features

- `new-create` 課題を書いて Issue を作り、任せる。
- `new-adopt` 既存の Issue を番号か URL で任せる。
- `new-invalid` 読めない指定は、理由を出して何も書かない。
- `new-close` 欄の外を押すか Escape で閉じる。打ちかけの文は残る。

## How to get to it (user POV)

- 左の「新しい課題を渡す」を開く。上が新規、下が既存。

## Driving it with twin.mjs

Preconditions: 起動した直後の状態。`T doctor` がすべて `OK`。

- **開く。** `T click text "新しい課題を渡す"`、`T aria ".side details.new"`。
- **読めない指定。** `T fill "任せる既存の Issue" "これは番号ではない"`、`T click button "任せる"`、`T text ".side details.new"`。「Issue を作って任せる」の横に「チケットの形式が違います」が出る。`T writes` は「書き込みなし」。
- **閉じる。** `T fill "課題（例: ログインが面倒）" "打ちかけ"`、`T press Escape`、`T aria ".side details.new"`。欄が消える。もう一度開くと「打ちかけ」が残っている。`T click button "チケット"` でも閉じる。次へ進む前に、開き直して文を消す。
- **既存を任せる。** `T fill "任せる既存の Issue" "demo/app#6"`、`T click button "任せる"`、`T wait "まだ任せていない課題"`、`T issue 6`。`twin` のラベルが付き、右の面に #6 が開く。
- **新しく作る。** `T click text "新しい課題を渡す"`、`T fill "課題（例: ログインが面倒）" "確認用の課題"`、`T click button "Issue を作って任せる"`、`T wait "確認用の課題"`、`T issue 20`。
- **送信中。** 隔離した gh で Issue 作成の応答を待たせる。リポジトリ・題・本文と送信ボタン 2 つが無効になり、Escape や見出しでも閉じない。別のチケットで返答を書いてから応答を返す。入力と選択が残り、作成の結果の「開く」で新しいチケットへ移れる。
- **失敗後の再送。** 隔離した gh の Issue 作成で 403 を返す。題と本文が残り、ボタンにフォーカスが戻る。通信が切れた場合だけ再送前の確認を促す文も出る。一覧と `T writes` で未作成を確かめ、失敗を解除して押し直す。作成は 1 件だけになる。
- **Proof。** `T shot new-task`、`T writes new-task`。#6 へのラベルと、#20 の作成がある。

## Gotchas

- 新しく作ったあとの実行は、作業用のコピーを作る所で失敗する。始まろうとしたかは「失敗しました」と、`out/verify-twin/<名前>/run/home/logs/` の理由で見る。
- 「MCP を追加」も同じ形の折りたたみなので、`details.new` は 2 つある。`.side` を付けて絞る。
- 欄は、開くまで見えず、入力もできない。
