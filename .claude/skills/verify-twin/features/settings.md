# 手順と任せ方を変える

分身がどこまで聞かずに進めるか、いくらまで使うか、どの種類の課題をどの順で進めるかを見て、変える。

## Sub-features

- `settings-autonomy` 任せ方を 3 段階から選び、説明が合わせて変わる。
- `settings-budget` 費用の上限を見る。
- `settings-kinds` 種類の並びを変え、保存するまでは戻せる。

## How to get to it (user POV)

- 左の「手順と任せ方」を押す。

## Driving it with twin.mjs

Preconditions: 起動した直後の状態。`T doctor` がすべて `OK`。

- **開く。** `T click button "手順と任せ方"`、`T aria "#settings"`。見出し「種類」「手順」「任せ方」「費用とモデル」が出る。
- **任せ方。** `T shot autonomy-before`、`T select "任せ方" "マージまで任せる（人が見るべきと判断したときだけ聞く）"`、`T text "#settings"`。説明の文が変わり、「保存していない変更があります」が出る。`config.yaml` はまだ `supervised`。
- **保存。** `T click button "保存" --in "#settings" --nth 2`、`T wait "保存しました"`、`grep autonomy out/verify-twin/<名前>/run/home/config.yaml`。`dark` になる。
- **種類の並び。** `T click button "バグを上へ"`。「変更を戻す」と「保存」が押せるようになる。`T click button "変更を戻す"` で元に戻る。
- **Proof。** `T shot autonomy-after` と、`config.yaml` の `autonomy` の行。

## Gotchas

- 「保存」は 3 つある。上から、種類、API キー、任せ方と費用とリポジトリ。**2 つ目（API キー）は押さない。** 任せ方を保存するのは最後の 1 つ（`--nth 2`）。
- 保存しないまま別の画面に移って戻ると、選んだものは残って見える。保存されたかは `config.yaml` で見る。
- 「ログイン」「つなぐ道具（MCP）」「分身用の GitHub App」は操作しない。隔離の外（ブラウザ、キーチェーン、通信）に出る。
- 月の上限を上げると、予算で止める仕掛けが外れる。上げない。
- 上限に 0 を入れても 0 にはならず、既定の $100 になる。
- #1 のマージの相談が残ったまま「マージまで任せる」にしても、答えたことにはならない。
