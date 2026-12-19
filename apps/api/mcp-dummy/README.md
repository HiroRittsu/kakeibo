# ダミー専用MCP（Issue #1）

家計簿の所有者が、既存のGoogleログインを使ってChatGPTにダミー明細の操作を許可できるか検証します。機能は初期状態では無効です。承認時の一時データとダミー明細は専用のD1に、MCPトークンは専用のKVに保存されます。実際の明細は参照も変更もできません。ダミー明細で入力できるのは、金額とテストカテゴリだけです。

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

## レビュー後に有効化する場合

このPRをマージしただけでは、本番の設定もGoogle Cloudの設定も変わりません。有効化する場合は、次の手順を実行します。

1. 検証専用のD1とKVを作ります。`apps/api/mcp-dummy/schema.sql` は**検証専用のD1だけ**に適用します。家計簿のマイグレーションは `apps/api/migrations/` にあり、この手順では適用しません。
2. Workerに `MCP_DUMMY_DB` と `OAUTH_KV` を結び付けます。`MCP_DUMMY_OWNER_SUB` に、既存のGoogleログインで確認した所有者のGoogleアカウントID（`sub`、メールアドレスではない）を設定します。この値はリポジトリに書きません。`APP_ORIGIN` は公開HTTPSオリジンに合わせます。`DEV_AUTH_BYPASS=true` の環境では、MCPを有効にできません。
3. Cloudflareの互換性フラグに `global_fetch_strictly_public` を追加し、`MCP_DUMMY_ENABLED=true` を設定します。このフラグを追加すると、ChatGPTが公開しているOAuthクライアント情報をWorkerから取得できます。`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、Googleログインの戻り先 `/auth/google/callback` は変更しません。
4. ChatGPTの接続先に、家計簿と同じオリジンの `/mcp` を設定します。承認が必要な新規接続では、必要に応じてGoogleにログインし、家計簿の画面でダミー操作を許可します。ChatGPTには `mcp:dummy` だけを許可します。MCPトークンは家計簿側で発行され、GoogleのトークンはChatGPTに渡されません。
5. ダミー明細を作成・更新・読み戻しできることと、家計簿のログインと通常画面が引き続き使えることを確認します。
6. 検証後は `MCP_DUMMY_ENABLED` を解除します。再有効化する際に以前の接続を使わせない場合は、専用KVを新しく割り当てます。アクセストークンは10分で、更新用トークンは最大1時間で期限が切れます。

## ダミー明細の操作

`create_dummy_entry` には1〜999999の整数と、`test-food`、`test-transport`、`test-other` のいずれかを指定します。返されたIDを `update_dummy_entry` または `read_dummy_entry` に渡します。削除ツールはありません。
