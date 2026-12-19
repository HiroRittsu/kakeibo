# 家計簿MCP

所有者がChatGPTに接続を許可すると、家計簿の明細を検索・登録・修正できます。明細の削除や定期設定の操作はできません。登録や修正のための承認用エンドポイントはありません。接続時のOAuth許可とは別です。

## テスト

Node 22で、リポジトリのルートから次のコマンドを実行します。

```sh
npm ci
npm run mcp:smoke --workspace api
npm run build --workspace mobile
node apps/mobile/scripts/test-pwa-navigation.mjs
node --test scripts/release-summary.test.mjs
```

OAuthテストでは、Miniflareの一時DB・KVとテスト用のGoogle・ChatGPT応答を使います。本番には接続しません。OAuthテストは許可された家計・利用者・権限がツール処理に渡されることまで確認します。

## 本番で有効にする

有効化はコードのデプロイとは分けます。初期状態では `MCP_ENABLED` は `"false"` で、接続できません。接続の前に既存の家計簿が引き続き使えることを確認してください。

1. Cloudflareに本番MCP専用のKVを作成します。以前のダミー用KVは再利用しません。GitHubの **Settings → Environments → production** で、環境変数 `MCP_OAUTH_KV_ID` に作成したKVのIDを登録します。
2. 所有者が家計簿にGoogleでログインし、`/auth/session` で自分の `session.user.id` を確認します。GitHubの同じ環境のシークレット `MCP_OWNER_SUB` にそのIDを登録します。IDはチャット・リポジトリ・ログに書きません。
3. `apps/api/wrangler.jsonc` の `MCP_ENABLED` を `"true"` にし、[通常のリリース手順](release-from-pr.md)で反映します。IDの設定が足りない場合、ビルドやDBマイグレーションの前にリリースが止まります。
4. ChatGPTで家計簿のURLに `/mcp` を付けた接続先を指定します。閲覧には `ledger:read`、追加には `ledger:create`、修正には `ledger:update` が必要です。必要な権限だけを指定し、家計簿で許可します。既存のGoogle設定は変更しません。

## 停止する

`MCP_ENABLED` を `"false"` に戻して通常のリリース手順で反映します。家計簿のWeb画面は引き続き使えます。停止直後に再開する場合は、古い許可を使わせないために専用KVを切り替えます。データベースのマイグレーションを戻す必要はありません。
