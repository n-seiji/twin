# ホームで状況を知り、相談に答える

戻ってきた本人が、いま自分の返事を待っているものを知り、先頭の相談に文かボタンで答える。

## Sub-features

- `home-status` 件数と、最初に答える相談を一文で伝える。
- `home-answer` 番号を打つと、受け取った内容を見せ、5 秒後に渡す。
- `home-cancel` 渡す前なら取り消せて、GitHub には何も書かない。
- `home-later` 「あとで」で次の相談に移る。相談は減らない。

## How to get to it (user POV)

- アプリを開く（最初の画面）。
- 左の「ホーム、あなたの番 N 件」を押す。

## Driving it with twin.mjs

Preconditions: 起動した直後の状態。`T doctor` がすべて `OK`。

- **状況。** ホームを開く。`T click css "#homeButton"`、`T text "#detail"`。「あなたの番 3 件」と「検索結果の並び順をどちらにしますか？」、「止まったままのものが 1 件あります（#4 は実装の段階）。」が出る。
- **あとで。** `T click button "あとで"`。先頭が別の相談に替わり、「あなたの番 3 件」のまま。`T writes` は「書き込みなし」。続ける前に `T stop` と `T launch` で戻す。
- **取り消し。** `T fill "分身への返事、質問、頼みごと" "1"`、`T press Enter`、5 秒以内に `T click button "取り消す"`。`T writes` は「書き込みなし」、`T issue 3` の `comments` は 1 のまま。
- **答える。** `T shot home-before`、`T fill "分身への返事、質問、頼みごと" "1"`、`T press Enter`、`T wait "あなたの番 2 件"`。「1（新しい順）として受け取りました」が出て、次の相談が先頭に来る。
- **Proof。** `T issue 3` の `labels` から `twin:needs-human` が消えるまで見て（コメントの約 1 秒後）、`T shot home-after`、`T writes home-answer`。書き込みは「1. 新しい順」のコメントと、`twin:needs-human` を外すラベルの 2 件。`comments` は 2。

## Gotchas

- 渡したあと、分身は続きを始めようとして、作業用のコピーを作る所で失敗する。確認の環境では正しい動き。
- 番号と選択肢の文は、モデルを使わずに読む。それ以外の文はモデルが要るので、ここでは失敗の表示までしか確かめられない。
- マージの相談（#1、#2）は、文で答えても渡らず、ボタンでの確定を求める。
- 渡すまでのあいだに画面を移ると、渡さずに文を欄に戻す。
