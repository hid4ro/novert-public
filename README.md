# Novert（縦書き小説リーダー）

Webの小説や文章を、縦書きの本にして読むアプリです。

| | |
|---|---|
| アプリ | https://novert.vercel.app/ |
| 作品ページ | https://hiromu-works.vercel.app/P10.html （操作できるデモと、使い方・仕組みの説明） |
| 作り方 | 何を作るかと、できたものの確認は自分で受け持ち、設計・実装は生成AIに依頼しました。 |
| このリポジトリ | 公開用コピーです。履歴は1つのコミットにまとめています。 |

## できること

- 小説のページの URL や貼り付けた文章を、縦書きの本に組み直して本棚に入れます。
- ルビ、見出し、挿絵、注、太字、打ち消し線を残したまま読めます。文字の大きさと紙／夜の色を選べます。
- 読んだ位置を本ごとに覚えます。ログインすると、本棚をほかの端末と同期します。

## 動かし方と構成

- **通常**　アプリの URL を開きます。初回は使い方が表示されます。データは端末に保存され、メニューからログインして本棚を同期できます。
- **デモ**　URL に `?mode=demo` を付けます。同じタブ内ではデモが続きます。通常モードを開くには、メニューの「アプリを開く」を使うか、URL を新しいタブで直接開きます。

## 開発と公開

Node.js 22.13 以降を使います。`npm ci` の後、`npm run dev` で開発、`npm run lint` で型チェック、`npm test` でテストを実行できます。PWA をローカルで確認するには `npm run build` の後で `npm start` を実行します。

Vercel はフレームワークを Vite、ビルドコマンドを `npm run build`、出力先を `dist` にします。`api/` を Vercel Functions として公開します。

## 環境変数

- `VITE_SUPABASE_URL` と `VITE_SUPABASE_ANON_KEY` に、Supabase プロジェクトの URL と anon キーを設定します。ログインは Google と GitHub です。Supabase の Authentication → Providers で両方を有効にし、Redirect URLs に配信先を追加します。SQL Editor で `supabase/novert.sql` を一度適用すると、本棚テーブル・行レベルセキュリティ・Realtime が設定されます。既存・新規の環境ともに、URL ブックマークを同期するには `supabase/novert_url_bookmarks.sql` も一度適用します。
- 通常モードの AI 整形には、サーバーまたは Vercel Functions に `CLOUDFLARE_ACCOUNT_ID` と `CLOUDFLARE_AI_TOKEN` を設定します。AI の利用を許可していない場合や、Workers AI が使えない場合は端末で整形します。
- `VITE_APP_URL` はデモから開く通常モードの URL です。`VITE_PORTFOLIO_URL` はデモの見本変換で呼ぶ `/api/ai` のオリジン、`VITE_PROJECT_URL` は「作品の説明へ」のリンク先です。既定のポートフォリオを使う場合は後者二つを省略できます。新しい公開先でデモの AI を使うには、ポートフォリオ側でそのオリジンを許可します。
