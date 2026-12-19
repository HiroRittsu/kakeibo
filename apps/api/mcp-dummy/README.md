# ダミー専用MCP（Issue #1）

既存の家計簿と同じオリジンで、Googleログイン済みの所有者が、ChatGPTに**ダミー明細の操作だけ**を許可できるか検証する。既定では無効。認可用の一時データとダミー明細用のD1、MCPトークン用のKVは、既存の家計簿DBと分ける。実明細への読み取り・作成・更新・削除は提供しない。表示データも金額とテストカテゴリに絞り、実際の店名や摘要を受け付けない。

## ローカル確認

Node 22で、リポジトリルートから実行する。

```sh
npm ci
npm run mcp:smoke --workspace api
```

テストはMiniflareの一時DB/KVと偽のGoogle応答・ChatGPTクライアント情報を使う。既存のGoogleコールバックからの再開、別ユーザー拒否、MCPの認可と権限の分離、ダミーの作成・更新・読み戻し、失効、無効化を確認する。本番や本物のGoogleには接続しない。

## レビュー後に有効化する場合

このPRだけでは本番設定・GCP設定は変わらない。以下は後続の作業手順。

1. 検証専用のD1を作り、`apps/api/mcp-dummy/schema.sql` を**そのD1だけ**に適用する。`apps/api/migrations/` の家計簿本番DBには適用しない。専用KVも別に作る。
2. Workerに `MCP_DUMMY_DB`・`OAUTH_KV` を結び付け、`MCP_DUMMY_OWNER_SUB` に既存のGoogleログインで確認した所有者のGoogle subject（メールアドレスではなく安定したID）を設定する。値はリポジトリへ書かない。既存の `APP_ORIGIN` は公開HTTPSオリジンと一致させる。`DEV_AUTH_BYPASS=true` の環境では有効化できない。
3. Cloudflareの互換性フラグに `global_fetch_strictly_public` を追加して、ChatGPTの公開OAuthクライアントメタデータ取得を有効にする。 `MCP_DUMMY_ENABLED=true` にする。`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` とGoogle側の `/auth/google/callback` は既存のものを再利用する。
4. ChatGPTの接続URLに同じオリジンの `/mcp` を設定する。許可が必要な新規接続で、未ログインなら既存のGoogleログインへ進み、家計簿に戻ってから表示されるダミー専用の承認を行う。許可対象は `mcp:dummy` のみ。MCPトークンは家計簿側が発行し、GoogleトークンはChatGPTに渡さない。接続後、作成→更新→読み戻しを確認する。併せて、既存の家計簿ログインと通常画面が引き続き使えることを確認する。
5. 検証後は `MCP_DUMMY_ENABLED` を解除する。再有効化時に以前の接続を残したくない場合は専用KVを新しく割り当てる。アクセストークンは10分、更新用トークンは最大1時間。

`create_dummy_entry` の金額は1〜999999の整数で、カテゴリは `test-food`、`test-transport`、`test-other` のいずれか。作成結果のIDを `update_dummy_entry` と `read_dummy_entry` に渡す。削除ツールはない。
