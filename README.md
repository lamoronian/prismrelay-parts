# prismrelay-parts

配信ブリッジソフト PrismRelay が使う「取得部品」の配布場所です。

部品は、配信サービスの画面からコメントなどを読み取るための小さな JavaScript です。PrismRelay 本体が無ければ動きません。配信サービスの仕様が変わった時に、PrismRelay が部品だけを自動で入れ替えられるように、ここで署名して配っています。

- `parts/` 部品（`part.json` と本体の JavaScript）
- `tools/sign.mjs` 部品に署名して、配布用のファイル（`dist/`）を作る
- `tools/check.mjs` 公開されている配信につないで、部品が動くかを確かめる
- `.github/workflows/publish.yml` `main` が更新されたら、署名してリリースに置く
- `.github/workflows/daily-check.yml` 毎日、部品が動くかを確かめる（失敗すると GitHub から通知が届く）

PrismRelay は、本体に埋め込んだ公開鍵で署名を確かめられた部品だけを使います。署名の秘密鍵は、このリポジトリの Actions のシークレット（`PART_SIGNING_KEY`）にだけ置いています。

このリポジトリの内容の利用は許諾していません（All rights reserved）。
