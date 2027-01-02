---
name: verify-twin
description: twin（分身の Electron 製 Mac アプリ。ホーム、チケット、手順と任せ方の画面）を、本物の GitHub・Claude・本人のデータに触れない隔離環境で実際に起動し、本人と同じ操作をして証拠を残す。画面や core を変えたあと、「動作確認して」「実際に動くか見て」と言われたとき、PR に載せる確認結果が要るときに使う
---

# twin を動かして確かめる

型とテストが通ることと、アプリが動くことは別。ここでは実際のアプリ（main、core、画面）を起動して後者を見る。
外との境界だけを偽物にする: `gh` は手元の JSON を読み書きする偽物、`ghq` と `hop` は断るだけ、Claude は未ログイン。

操作する前に、変更に関係する機能のファイルを [features/README.md](features/README.md) から開く。

## 守ること

- 起動は必ず `launch` で行う。`pnpm start` を直接使うと、本人のデータ（`~/Library/Application Support/twin`）と本物の GitHub につながる。
- 「Claude でログイン」、API キーの保存、「接続を確かめる」、MCP の追加、「秘密鍵（.pem）を読み込む」を押さない。GitHub へのリンク（「Issue」、PR の題、「見てほしいもの」）も押さない。どれも隔離の外（ブラウザ、キーチェーン、通信）に出る。
- 本物の Issue や個人の情報を `scripts/seed.mjs` に写さない。架空の `demo/app` だけを使う。
- 証拠を commit しない（`out/` は git の対象外）。

## 準備

checkout のルートで動かす。依存が無ければ `pnpm install`。以下の `T` は次の関数。シェルの状態が残らない環境では、呼び出すたびに先頭で定義する。

```bash
T() { mise x -- .claude/skills/verify-twin/scripts/twin.mjs "$@"; }
```

## Launch

```bash
T launch
```

- `TWIN_VERIFY_GH_DELAY_MS=450 T launch` で、偽の gh が API 呼び出しごとにロックを取る前に 450 ms 待つ（既定は 0 ms）。
- `TWIN_VERIFY_RUN_HOLD_MS=60000 T launch` で、始めた実行が作業用のコピーの準備で 60 秒待つ（既定は 0 ms）。モデルを呼ばずに、動いている実行と「止める」を見られる。「PR を見る」の差分も同じだけ待つ。
- 毎回、空のデータと架空の Issue 6 件（`scripts/seed.mjs`）から始める。前の実行の続きにはならない。
- `ready: port … , pid … , <コミット>` が出たら使える（約 10 秒）。先頭の相談の中身まで読めたことを見てから出す。出なければ、アプリのログの末尾を出して自分で片付ける。
- コードを変えたら `T stop` と `T launch` をやり直す。画面のコードは自動で入れ替わるが、main と core は入れ替わらない。
- 窓は透明で、前面にも出ない（本人の作業の邪魔をしないため）。画面は `shot` で見る。本人が窓を見たいときだけ `TWIN_VERIFY_SHOW=1` を付ける。ファイルを選ぶ窓を開く操作は前に出るので、先に本人に伝える。
- 並べて動かすときは、`export TWIN_VERIFY_NAME=<英数字の名前>` で分ける。ポートは空きを自動で選ぶ。同じ checkout では、前の `ready` を待ってから次を `launch` する（ビルドの置き場所が同じなので、同時に始めると画面の配信元が混ざる）。本人の twin とも同時に動かせる。

## Doctor

```bash
T doctor
```

読むだけ。すべて `OK`（終了コード 0）なら操作してよい。様子がおかしいときは最初に実行する。

| NG の行                              | すること                                                                         |
| ------------------------------------ | -------------------------------------------------------------------------------- |
| 自分が起動したプロセス               | `T launch`                                                                       |
| コミットが違う                       | `T stop` と `T launch`                                                           |
| 架空の repo だけ／ログインしていない | 操作をやめて `T stop`。隔離が壊れている                                          |
| 偽の gh が知らない呼び出し           | `scripts/fake-gh.mjs` に、その読み書きを足す。足すまで、その機能の結果を信じない |

未 commit の変更は doctor では見分けられない。起動したあとに main か core を変えたら、起動し直す。

## Drive

```bash
T click button "チケット"                              # 役割と、画面の名前（完全一致）
T click text "保存ボタンが 2 回押せる"                 # 文字で押す
T click css "#homeButton"                              # 件数で名前が変わるボタン
T click button "やらないで閉じる"                      # 確認の窓は取り消す（文は表示する）
T click button "やらないで閉じる" --accept             # 確認の窓を承諾する
T click button "閉じる" --in "[aria-label='選んだチケット']" --nth 0
T fill "分身への返事、質問、頼みごと" "1"              # 欄の名前か、薄い字の案内
T select "任せ方" "マージまで任せる（人が見るべきと判断したときだけ聞く）"
T press Enter
T wait "あなたの番 2 件" --timeout 10000               # 文が見えるまで待つ
T text "#detail"                                       # 画面の文
T aria "#settings"                                     # 役割と名前（操作の手がかりを探す）
```

`#detail` はホームとチケット、`#settings` は手順と任せ方。`window.twin` を直接呼んで操作した結果は、確認として数えない。

## Evidence

置き場所は `out/verify-twin/<名前>/evidence/`（既定の名前は `default`）。`stop` と次の `launch` のあとも残る。同じ名前の証拠は上書きする。

```bash
T shot before-answer    # <名前>.png と <名前>.aria.txt
T writes answer         # GitHub に書いた内容。<名前>.writes.jsonl にも残す
T issue 3               # いまの Issue の状態、ラベル、コメント数
```

- 操作の前と後の両方を撮る。
- 書き込みの記録は `stop` で消える。起動し直す前に `T writes <名前>` で残す。
- 画面の「できました」だけで終えない。書き込みを伴う操作は `T writes <名前>` と `T issue <番号>` でも見る。
- 取り消したときは、書き込みが増えていないことを見る。
- 確かめていない経路は「未確認」と書く。別の経路の結果で代えない。

ここで確かめられないもの: 本物のエージェントの作業と費用（`TWIN_LIVE=1` のテスト。費用がかかるので、頼まれたときだけ）、本物の GitHub の応答、マイクと声、配布用のアプリ、Dock のバッジ。

## Cleanup

```bash
T stop
```

自分が起動したプロセスの組だけを止め、データ（`run/`）を消す。証拠は残す。失敗したときも必ず実行する。プロセス名で止めない。
