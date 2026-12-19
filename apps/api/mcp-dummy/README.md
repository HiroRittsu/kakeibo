# ダミー専用MCP（Issue #1）

家計簿の所有者が、既存のGoogleログインを使ってChatGPTにダミー明細の操作を許可できるか検証します。承認時の一時データとダミー明細は専用のD1に、MCPトークンは専用のKVに保存されます。実際の明細は参照も変更もできません。ダミー明細で入力できるのは、金額とテストカテゴリだけです。

## ローカル確認

Node 22で、リポジトリのルートから次のコマンドを実行します。

```sh
npm ci
npm run mcp:smoke --workspace api
```

テストでは、Miniflareの一時DBとKV、テスト用のGoogle応答とChatGPTクライアント情報が使われます。本番の家計簿やGoogleには接続されません。

- 既存のGoogleコールバックから承認画面に戻れる。
- 所有者以外の承認が拒否され、許可した範囲のMCP操作だけが実行される。
- ダミー明細の作成、変更、読み戻しができる。
- 失効したトークンや、無効化した機能では操作が拒否される。

## 本番でダミー操作を確認する

本番用の専用D1とKVは作成済みです。`apps/api/mcp-dummy/schema.sql` は専用D1だけに適用されています。実際の明細が入っているD1とは別です。

1. 所有者が家計簿にGoogleでログインし、[ログイン情報](https://kakeibo.zq1012noza.workers.dev/auth/session)で自分の `session.user.id` を確認します。GitHubの **Settings → Environments → production → Environment secrets** で、`MCP_DUMMY_OWNER_SUB` にそのIDを登録します。メールアドレスは使いません。IDはチャット、リポジトリ、ログに書きません。
2. [通常のリリース手順](../../../docs/release-from-pr.md)で、`MCP_DUMMY_ENABLED` が文字列 `"true"` の変更を `main` にマージし、リリースPRに `/release` と投稿します。IDが未設定か数字以外を含む場合、ビルドやD1マイグレーションが始まる前にリリースが停止します。既存のGoogle設定とログイン用の戻り先は変更されません。
3. ChatGPTの接続先に `https://kakeibo.zq1012noza.workers.dev/mcp` を指定し、家計簿の画面でダミー操作を許可します。ダミー明細を作成、更新、読み戻しできることと、通常の家計簿が引き続き使えることを確認します。

## ダミー操作を止める

`apps/api/wrangler.jsonc` の `MCP_DUMMY_ENABLED` を削除するか、`"false"` にします。変更を通常の `/release` で反映すると、MCPにアクセスできなくなります。既存のMCPトークンはアクセストークンが10分、更新用トークンが最大1時間で期限切れになります。すぐに再有効化する場合は、古い接続が使われないよう、ChatGPTの接続を解除して専用KVを更新します。

## ダミー明細の操作

`create_dummy_entry` には1〜999999の整数と、`test-food`、`test-transport`、`test-other` のいずれかを指定します。返されたIDを `update_dummy_entry` または `read_dummy_entry` に渡します。削除ツールはありません。
