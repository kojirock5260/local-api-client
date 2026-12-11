# Local API Client

[English](README.md)

localhost 専用のミニマルな REST クライアント（Chrome 拡張・サイドパネル）。

![Local API Client](docs/screenshot.png)

## 思想

- **権限は最小**: `permissions` は `sidePanel` と `storage` のみ。`host_permissions` は localhost / 127.0.0.1 のみ
- **外部通信ゼロ**: 解析・クラウド保存・外部フォント一切なし。データはマシンから出ない
- **必要最小限の機能**: リクエストを組んで送ってレスポンスを見る。

## できること

- GET / POST / PUT / PATCH / DELETE / HEAD / OPTIONS と任意のヘッダー
- パスのクエリをキーと値の行で編集できる **Params** タブ。チェックを外せば、行を残したまま送信から外せる
- ボディはキーと値の **Fields**（JSON として送る）、**Form**（`application/x-www-form-urlencoded`）、**Raw** テキスト
- **変数**: パス・ヘッダー・ボディに `{{token}}` や `{{port}}` と書ける。レスポンスの値からワンクリックで入れられる
- **API タブ**: サーバーの OpenAPI 仕様を読み込み、エンドポイントを選ぶだけでリクエストが組み上がる
- **ストリーミング**: 届いた分から順に表示するので、SSE のような終わらない応答も見られる
- **本文の検索**: 画面に出ていない部分も含めてレスポンス全体から探せる。件数と前後への移動つき
- **cURL としてコピー** と **cURL の貼り付け**: ドキュメントや AI が出した `curl` コマンドを貼ればそのままリクエストになる
- Bearer / Basic の **Auth** ヘルパーと、任意で有効にする **Send cookies**
- レスポンス付きの履歴、グループ分けできる保存、JSON ファイルでのエクスポート / インポート
- キーボード: パネルのどこからでも `Ctrl+Enter` / `⌘↵` で送信、`Ctrl+F` / `⌘F` でレスポンス本文を検索

## プライバシー

収集も送信もしない。すべて端末内の `chrome.storage.local` に留まる。
詳細は [プライバシーポリシー](PRIVACY.md)（英語）を参照。

## インストール

[Chrome Web Store](https://chromewebstore.google.com/detail/local-api-client/ihmoinkdbohnodnjpkdmenkmiikllfgp)。Chrome 114 以上が必要。

紹介ページ: https://kojirock5260.github.io/local-api-client/ja/

## 試す

```bash
npm run demo
```

追加の依存なしで http://localhost:3000 に小さな API が立つ。ユーザーの一覧・作成・削除、Cookie を発行するログイン、Bearer トークンが要る経路、SSE のストリーム、遅い経路、2MB の本文、500、API タブ用の OpenAPI 仕様（`/openapi.json`）が揃っている。http://localhost:3000 をタブで開くと curl の例付きの一覧が出る。拡張側では `http://localhost` を選んで `:3000/users` と打てばよい。

## 開発

```bash
npm install
npm run build   # dist/ に出力
npm run dev     # UI だけブラウザで確認する場合（chrome.* API は動かない）
```

ビルドしたものを手元の Chrome で動かす場合:

1. `chrome://extensions` を開く
2. 右上「デベロッパーモード」を ON
3. 「パッケージ化されていない拡張機能を読み込む」→ `dist/` フォルダを選択

動作確認は上の `npm run demo` か、適当なローカルサーバを立てて:

```bash
python3 -m http.server 3000
# 拡張側: GET http://localhost + :3000/ → 200 が返れば OK
```

Chrome Web Store 向けのものは `store/` にまとめてある。`npm run pack` でビルドして提出用の zip をそこに作る（zip は git に含めない）。`npm run screenshots` で 1280x800 のスクリーンショットとプロモタイルを `store/en` に作り直せる（`-- --lang ja` を付けると日本語版）。撮影には手元の Google Chrome を `playwright-core` で動かすので、追加のダウンロードは無い。

## Notes

- **Params** はパスに書かれたクエリをそのまま出す。デコードも再エンコードもしないので `a+b` と `a%20b` は書いたまま残り、1 行を直してもほかの行は変わらない。行に `&` や `#`（キーでは `=` も）を打つと、区切りと取り違えないようパーセントエンコードしてパスに書く。チェックを外した行はリクエストと一緒に保存されるが、URL には入らない
- **変数** は送信の直前と **cURL としてコピー** のときに値へ置き換わる。リクエスト自体は `{{name}}` のままなので、保存・履歴・エクスポートファイルに残るのは値ではなく名前のほう。実際に送った内容の控え（レスポンスの **Request** タブ。履歴にも残る）には置き換え後の値が出る。変数は `chrome.storage.local` に保存され、エクスポートには含まれない。定義されていない名前は書かれたまま送り、リクエストの下に注記を出す。値はエンコードせずそのまま差し込み、差し込んだ値をもう一度展開することはしない。オリジンには変数を書けない
- **API タブ** は、入力した localhost の場所から JSON の OpenAPI 3.0 / 3.1 または Swagger 2.0 の仕様を読む。取りに行くのは **Load** か **Reload** を押したときだけで、一覧は `chrome.storage.local` に保存するので、パネルを開き直しても取り直さない。エンドポイントを押すとエディタに読み込むだけで、送信はしない。パスのパラメータは変数になり（`/users/{id}` は `/users/{{id}}` として読み込む）、必須のクエリはパスに載り、任意のクエリはチェックを外した行になる。JSON のボディは example かスキーマから埋め、Bearer の認証は `Authorization: Bearer {{token}}` になる。送り先は仕様を読み込んだオリジンとポートで、`servers` はパスの部分だけを使う。YAML、別ファイルへの参照、multipart のボディには対応していない。一覧に出すのは 500 件まで
- **Body (Fields)** の値は JSON としてパースできればその型（`30`→数値、`"30"`→文字列、`true`→真偽）、できなければ文字列として送る。Content-Type 未指定なら `application/json` を自動付与する
- **Body (Form)** は同じ行を `application/x-www-form-urlencoded` で送る。値は文字列のまま、同じキーが複数あっても両方送る
- **cURL の貼り付け** は `-X` `-H` `-d` / `--data-*` `--json` `-u` `-G` `-I` `-b` `-A` を解釈し、リクエストを変えないフラグ（`-s` `-k` `-L` など）は無視する。ファイルからの本文（`-d @file`）と multipart（`-F`）は警告を出して落とす。localhost / 127.0.0.1 以外は拒否する。パス欄に直接貼っても取り込める
- **Send cookies** は既定でオフ。オンにすると Chrome が持つ localhost の Cookie がリクエストに付き、レスポンスの `Set-Cookie` も Chrome に保存される
- **レスポンスは届いた分から表示する。** 打ち切りは「無通信が 15 秒続いたら」で、合計 15 秒ではない。送り続けているストリームは切れない。Cancel しても途中まで届いた分は残る
- **レスポンスの読み込みは1MBまで**。超えた分は捨てて `truncated` と表示する。
  巨大なレスポンスでパネルが固まるのを防ぐため。サイズ表示は常に実際の値
- **大きな本文は最初は一部だけ表示する。** 先頭 100,000 文字を出し、Show all で残りを描画する。ツリー表示は各階層 200 件ずつで、Show more で続きを出す。Copy と Download は常に全文を使う
- **本文の検索** は、描画している部分だけでなく受け取った全体から探す。Raw 表示では出現箇所を数え、一致のある場所まで表示範囲を移す。Tree 表示では検索語を含むキーと値を数え、そこまでの枝を開く。配列の添字は探さない。大文字と小文字は区別しない。数えるのは 1,000 件までで、超えると `1,000+` と出す。`truncated` の本文は、残っている範囲だけが対象
- **Download** は受信したままの本文をファイルに保存する。名前はパスと Content-Type から決める。`truncated` の本文には出さない
- **履歴は30件、保存は200件**が上限。超えると古いものから自動削除される。保存で押し出されたときは、消えた保存の名前を知らせる
- **履歴にはレスポンスも残る**ので、クリックすればその時の結果をそのまま見返せる。
  履歴に残す本文は30KBまでで、超えた分は切り捨てて `truncated` と表示する
- **`truncated` の本文は JSON として解釈しない**ので、ツリー表示にはならず生テキストになる
- **エクスポートファイルにはヘッダーとボディがそのまま含まれる**

## テスト・Lint

```bash
npm test          # Vitest 一回実行
npm run test:watch
npm run lint      # Biome（lint + format チェック）
npm run lint:fix  # 自動修正
```

## Contributing

セキュリティ方針として、**Pull Request 一旦は受け付けていません。**

バグ報告や提案は Issue へお願いします。

## 開発について

このプロジェクトは [Claude](https://claude.com)（Anthropic）を活用して開発しています。
