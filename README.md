# prismrelay-parts

配信ブリッジソフト PrismRelay が使う「取得部品」の配布場所です。

部品は、配信サービスの画面からコメントなどを読み取るための小さな JavaScript です。PrismRelay 本体が無ければ動きません。配信サービスの仕様が変わった時に、PrismRelay が部品だけを自動で入れ替えられるように、ここで署名して配っています。

- `parts/` 部品（`part.json` と本体の JavaScript）
- `tools/sign.mjs` 部品に署名して、配布用のファイル（`dist/`）を作る
- `tools/check.mjs` 公開されている配信につないで、部品が動くかを確かめる
- `.github/workflows/publish.yml` `main` が更新されたら、署名してリリースに置く
- `.github/workflows/daily-check.yml` 部品が動くかを GitHub 上で確かめる（手動で実行する。GitHub のサーバーからは YouTube が「bot ではないことの確認」を求めて視聴ページを読めないことがある）
- `.github/workflows/report-check.yml` 毎日の確認の結果を受け取る。確認そのものは作者の PC（家庭の回線）で `tools/check.mjs` を動かして行い、失敗した時はこの作業が失敗して GitHub から通知が届く

PrismRelay は、本体に埋め込んだ公開鍵で署名を確かめられた部品だけを使います。署名の秘密鍵は、このリポジトリの Actions のシークレット（`PART_SIGNING_KEY`）にだけ置いています。

このリポジトリの内容の利用は許諾していません（All rights reserved）。
