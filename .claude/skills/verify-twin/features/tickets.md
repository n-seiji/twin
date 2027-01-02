# チケットを見て、片付ける

分身に任せた課題の一覧を見て、1 件の状況を読み、要らなくなったものを閉じる。

## Sub-features

- `tickets-list` 「あなたの番」「待っている」「最近終わった」に分けて並べる。
- `tickets-filter` 「あなたの番」だけに絞る。
- `tickets-open` 1 件を選ぶと、右に状況と本文が出る。
- `tickets-close` 完了、またはやらないことにして、GitHub の Issue を閉じる。
- `tickets-release` Issue を閉じずに、任せるのをやめる。

## How to get to it (user POV)

- 左の「チケット」を押す。
- ホームの「あなたの番 N 件」を押す（絞り込んで開く）。
- 片付けは、右の面の下か、行の「…」（`app#4 の操作`）から。

## Driving it with twin.mjs

Preconditions: 起動した直後の状態。`T doctor` がすべて `OK`。

- **一覧。** `T click button "チケット"`、`T aria "#detail"`。見出し「あなたの番 3」「待っている 1」「最近終わった 1」が出る。#6 は出ない。
- **絞り込み。** `T click button "あなたの番"`。#1、#2、#3 だけになる。`T click button "すべて"` で戻る。
- **開く。** `T click text "保存ボタンが 2 回押せる"`、`T text "[aria-label='選んだチケット']"`。「実装の段階で止まっていて」と、「続きを進める」が出る。
- **取り消し。** `T shot close-before`、`T click button "やらないで閉じる"`。確認の文が表示され、取り消される。`T issue 4` は `open` のまま。
- **閉じる。** `T click button "やらないで閉じる" --accept`、`T shot close-after`、`T issue 4`。`closed` と `not_planned` になる。`T writes tickets-close` で残す。
- **任せるのをやめる。** 起動し直して #4 を開き、`T click button "任せるのをやめる" --accept`、`T issue 4`。`open` のまま、`twin` のラベルが消える。
- **Proof。** `T writes tickets-release`。`tickets-close.writes.jsonl` と合わせて、#4 への書き込みだけがある。

## Gotchas

- 行の名前は状態の文まで含むので、題を `click text` で押す。`app#4 の段階を見る` は開くボタンではない。
- 確認の窓は、`--accept` を付けないと取り消される。何も変わらないときは、まず表示された文を見る。
- #4 の「続きを進める」は、作業用のコピーを作る所で失敗する。動いている状態を見るときは `TWIN_VERIFY_RUN_HOLD_MS` を付けて起動する。準備中に止めても、待ち時間が終わるまで実行は残る。
