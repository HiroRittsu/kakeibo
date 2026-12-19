# Kakeibo Web App

Cloudflareの無料枠で運用する、家族向けの家計簿です。スマホでは主に明細を入力します。PCでは明細の詳細、設定、レポート、CSVを扱う予定です。

## 技術構成（予定）

- スマホ画面: React + Vite（PWAを想定）
- PC画面: React + Vite
- API: Cloudflare Workers + Hono。必要になればDurable Objectsも使う。
- データベース: Cloudflare D1（SQLite）
- 認証: [Google OAuthとセッションCookie](#ログインと許可リスト)

## ディレクトリ構成（想定）

```
kakeibo/
├─ apps/
│  ├─ mobile/              # スマホUI（React + Vite）
│  ├─ pc/                  # PC UI（後で実装）
│  └─ api/                 # Workers + Hono
├─ packages/
│  └─ shared/              # 型定義/共通スキーマ/ APIクライアント
├─ docs/                   # 仕様や設計メモ
├─ .github/                # GitHub Actions
├─ README.md
└─ package.json            # workspaces
```

## ローカルで起動する手順

### Dockerを使う場合

リポジトリのルートで次のコマンドを実行します。

```
docker compose up --build
```

- モバイル画面: `http://127.0.0.1:5173`
- APIのヘルスチェック: `http://127.0.0.1:8787/health`
- `DEV_AUTH_BYPASS=true` の場合、ローカルアクセスに限り、`dev@example.local` / `family-dev` の開発用セッションが自動で発行されます。
- Google OAuthを試す場合は、`compose.yaml` の `DEV_AUTH_BYPASS` を `false` に変更し、`apps/api/.dev.vars` に `GOOGLE_CLIENT_ID` と `GOOGLE_CLIENT_SECRET` を設定します。Google Cloudの「Authorized redirect URI」に `http://127.0.0.1:8787/auth/google/callback` を追加します。
- ローカルD1のデータは `apps/api/.wrangler/state` に保存されます。**ローカルのデータをすべて破棄してよい場合に限り**、`docker compose down` で停止してからこのディレクトリを削除します。

### ホスト環境で直接起動する場合

次のコマンドでマイグレーションを適用し、APIを起動します。

```
npm run migrate:local --prefix apps/api
npm run dev --prefix apps/api
apps/api/node_modules/.bin/wrangler dev --test-scheduled --local --persist-to .wrangler/state
```

3行目は、定期ルールを手動で試すときだけ実行します。起動直後に定期処理が1回実行されるので、ログを確認して停止します。

## リモートへデプロイする手順

### 設定

- `GOOGLE_CLIENT_ID` と `GOOGLE_CLIENT_SECRET` はWranglerのSecretに設定します。
- `APP_ORIGIN` と `ALLOWED_ORIGINS` は `apps/api/wrangler.jsonc` の `vars` で設定します。既定値はそれぞれ `https://kakeibo.zq1012noza.workers.dev` と `https://kakeibo.zq1012noza.workers.dev,http://127.0.0.1:5173` です。
- Cronは `apps/api/wrangler.jsonc` の `triggers.crons` で設定します。時刻はUTCで指定し、JSTに直すときは9時間を足します。
- `deploy.sh` を実行するときに、`WORKER_ORIGIN` と `VITE_API_BASE_URL` を環境変数で指定できます。

### デプロイ

統合Workerでは `./deploy.sh` を実行します。Google OAuthの事前設定、公開後の確認、元の構成に戻す手順は [運用手順](docs/same-site-domain-cutover.md) を参照してください。

個別に実行する場合は、次のコマンドを上から実行します。

```
npm run migrate:remote --prefix apps/api
VITE_API_BASE_URL=https://kakeibo.zq1012noza.workers.dev npm run build --prefix apps/mobile
npm run deploy --prefix apps/api
```

運用手順の動作確認に加えて、未許可のGoogleアカウントで `auth_error=not_allowed` が表示されることと、ログアウト後にもう一度ログインできることを確認します。

### ダミー専用MCP

初期状態では無効です。テスト方法と有効にする手順は [ダミー専用MCP](apps/api/mcp-dummy/README.md) を参照してください。

## 主要機能

- オフラインでも入力できます。「更新」を押すと、未送信の変更が送られます。
- 同じIDの変更が競合した場合は、警告が表示され、最新の内容で上書きされます。
- 月が替わると、繰り越し画面が表示されます。
- 定期的な収入・支出をルールとして登録できます。
- 明細カテゴリを追加・編集・並び替えできます。PCでは [カテゴリの統合](#カテゴリ統合pc側) も予定しています。
- クレジットカード、銀行口座、電子マネーなど、支払い方法を管理できます。
- 履歴から過去の明細を開き、入力画面で修正できます。履歴画面で明細は削除できません。
- 共有編集ログでは、誰が何を変更したか確認できます。
- 月の区切りには `Asia/Tokyo` を使います。

## 画面構成

### スマホ

- 上部のアイコンタブ: 入力（ホーム）、履歴、集計、残高
- サイドメニュー: 明細カテゴリ設定、定期収入/支出、その他設定
- 個別ページ: 入力（電卓入力/編集）、カテゴリ設定、定期的な収入/支出、その他設定、残高

### PC

明細の詳細、設定、レポート、CSV、監査ログを予定しています。

## ログインと許可リスト

- `/auth/google/start` を開くと、Google OAuthに移動します。`/auth/google/callback` に戻ると、ユーザー情報が検証されます。
- `allowed_users` に登録したメールアドレスでだけログインできます。メールアドレスは小文字にし、D1に手動で登録します。
  - 例: `INSERT INTO allowed_users (email, role, created_at, updated_at) VALUES ('user@example.com', 'owner', datetime('now'), datetime('now'));`
- `allowed_users.family_id` が未設定のアカウントでは、初回ログイン時に家族が作成され、アカウントがオーナーとして登録されます。
- APIはセッションCookieで認証されます。Cookieは `SameSite=None; Secure`、ローカルは `Lax` です。SPAにトークンは保存されません。

## スマホの画面設計

- ヘッダーはダークグレー、アイコンタブバーはライムグリーンです。
- ホームには収支サマリー、進捗バー、収入/支出の切り替え、カテゴリの円形グリッドが表示されます。カテゴリには固定のSVGアイコンが使われます。
- ホームでカテゴリをタップすると、電卓入力画面が開きます。画面には日付/時刻、カテゴリ、お店/場所、メモ、電卓キーパッド、支払い方法、入力ボタンが表示されます。
- 新しく登録するときも編集するときも、電卓入力で収入と支出を切り替えられます。支払い方法はタップするたびに切り替わります。
- 四則演算を使ったときは、`=` を押して結果を確定してから明細を登録します。保存時にお店/場所とメモが `memo` にまとめられます（`"お店 / メモ"` の形式）。
- 履歴では、表示する月と、リスト・カレンダー・日記を切り替えられます。リストは日付ごとにまとめられます。
- 集計にはドーナツチャートとカテゴリ別の進捗バーが表示されます。グラフの切り替えは [集計とレポート](#集計とレポート) を参照してください。
- 残高には、口座の種類ごとの残高と設定画面へのリンクが表示されます。

## データモデル（概要）

- `entries`: 収入・支出の明細
  - 主な項目: id, family_id, entry_type, amount, entry_category_id, payment_method_id
  - ほかの項目: memo, occurred_at, occurred_on, recurring_rule_id, created_at, updated_at
  - `occurred_on` は `YYYY-MM-DD` 形式。定期ルールで同じ日付の明細が重複しないように使われる。
- `monthly_balance`: 月初の繰り越し残高
  - 主な項目: family_id, ym (YYYY-MM), balance, is_closed, updated_at
- `recurring_rules`: 定期的な収入・支出のルール
  - 主な項目: id, family_id, entry_type, amount, entry_category_id, payment_method_id
  - ほかの項目: memo, frequency, day_of_month, holiday_adjustment, start_at, end_at, is_active, created_at, updated_at
- `entry_categories`: 家族ごとの明細カテゴリ
  - 主な項目: id, family_id, name, type, icon_key, color, is_archived, merged_to_id
- `payment_methods`: 支払い方法
  - 主な項目: id, family_id, name, type
- `members`: 家族に所属するアカウント
  - 主な項目: user_id, family_id, role
- `families`: 家族の基本情報
  - 主な項目: id, name
- `users`: Google OAuthでログインするユーザー
  - 主な項目: id(google sub), email, name, avatar_url
- `allowed_users`: ログインを許可したアカウント
  - 主な項目: email, family_id, role
- `sessions`: サーバーセッション
  - 主な項目: id, user_id, family_id, is_pending, expires_at
- `oauth_states`: OAuthの処理中に使う一時データ
  - 主な項目: id, next_path, origin, expires_at
- `change_logs`: 同期の差分を取り出すための変更ログ（cursorベース）
  - 主な項目: id, family_id, entity_type, entity_id, action, payload, created_at
- `audit_logs`: 誰が何を変更したか確認するためのログ
  - 主な項目: id, family_id, actor_user_id, action, target_type, target_id
  - ほかの項目: summary, created_at

収入と支出の区分は `entry_type` の `income` または `expense` で決まります。どちらも `amount` には正の値が保存されます。

## 集計とレポート

- スマホでも週・月・年の集計とカテゴリ別グラフを確認できます。
- 円グラフと棒グラフ、支出と収入を切り替えられます。
- 集計結果は `entries` をもとに計算されます。毎回の集計を避けるため、結果がサーバーに一時保存される場合があります。

## 定期ルールで明細が作られるしくみ

- 定期ルールに従い、Cron Triggerなどで明細が作られます。データ形式は、手入力と同じ `entries` です。
- 自動で作られた明細は `recurring_rule_id` で元のルールを特定できます。編集には通常の明細と同じ手順を使います。
- 利用者がルールを変えても過去の明細は変わりません。新しいルールは次の発生日から適用されます。
- 週末だけ、`holiday_adjustment` に従って前または次の営業日にずらされます。
- 複数の端末が同じ明細を作らないように、次のどちらかで重複を防ぎます。
  - `UNIQUE(family_id, recurring_rule_id, occurred_on)` の制約
  - 同じ明細がないか確認し、同じトランザクション内で作成

## カテゴリ統合（PC側）

- PCの管理画面でカテゴリを「統合（マージ）」できます。
- 統合すると、対象カテゴリの明細と定期ルールが新しいカテゴリに移されます。
- 旧カテゴリは削除されず、`is_archived=1` で非表示になります。
- 旧IDで変更が送られても、`merged_to_id` を使って新しいカテゴリに振り分けられます。

## データフロー（ツリー）

```
起動
├─ セッション確認
│  ├─ 有効
│  │  ├─ IndexedDBキャッシュ読込（entries / monthlyBalances など） -> 画面表示
│  │  └─ 初回同期:
│  │     └─ GET /bootstrap（全量 + next_cursor + server_time）
│  └─ 無効/なし
│     ├─ オンライン -> Google OAuth（ホワイトリスト確認） -> セッション -> キャッシュ読込 -> 初回同期
│     └─ オフライン -> オフラインモードUI -> ローカル編集のみ許可
│
新規登録（スマホ）
├─ IndexedDBに即保存（entries）
├─ outboxに追加
└─ 即送信トライ
   ├─ 成功 -> outbox削除 -> last_sync更新
   └─ 失敗 -> outbox保持（未同期表示）
│
編集
├─ 履歴から明細を開き、入力画面で修正
├─ IndexedDBを即更新
├─ monthlyBalances をローカル再計算（対象月〜当月）
├─ outboxに追加（update）
└─ 即送信トライ（成功/失敗処理は同じ）
│
削除
├─ IndexedDBを即更新
├─ monthlyBalances をローカル再計算（対象月〜当月）
├─ outboxに追加（delete）
└─ 即送信トライ（成功/失敗処理は同じ）
│
明細カテゴリ管理
├─ 追加/編集/削除
├─ IndexedDBを即更新
├─ outboxに追加
└─ 即送信トライ（成功/失敗処理は同じ）
│
支払い方法管理
├─ 追加/編集/削除
├─ IndexedDBを即更新
├─ outboxに追加
└─ 即送信トライ（成功/失敗処理は同じ）
│
定期収入・支出（ルール）
├─ ルール登録/編集/停止
├─ IndexedDBを即更新
├─ outboxに追加
└─ 即送信トライ（成功/失敗処理は同じ）
│
手動同期（更新ボタン）
├─ outboxを順次送信（POST/PATCH/DELETE）
├─ 競合判定（updated_at）
│  └─ 警告フラグのみ返却（同一IDは最新更新で上書き）
├─ サーバー側で編集ログを記録
└─ 差分取得: GET /sync?cursor=last_cursor（ループで取得）
   ├─ IndexedDBにマージ -> 画面更新
   └─ server_time を last_sync に保存
│
ポーリング（任意）
└─ GET /sync?cursor=last_cursor -> マージ -> 画面更新
│
レポート表示
└─ IndexedDB（entries + monthlyBalances）で集計/グラフ表示
│
オフライン時
├─ すべてローカル保存 + outboxへ蓄積
└─ 再接続後、手動同期で再送
│
セッション期限切れ
├─ APIが401を返す
└─ ローカルは閲覧可（必要なら編集禁止）
   └─ 再ログイン後に同期再開
│
月替わり（繰り越し）
├─ サーバーCronで前月のbalance再計算
├─ 今月のmonthly_balanceを作成
├─ 定期ルールから当月分をサーバー側で生成
└─ 次回同期でクライアントに反映
│
過去月の編集
├─ 対象月のbalance再計算
└─ 以降の月のbalanceを再計算・反映
```

## API別データフロー

一覧のうち変更系のAPIでは、リクエストがクライアントのoutboxから送信され、結果はIndexedDBに反映されます。

- `GET /auth/session`
  - 入力: Cookie（`kakeibo_session`）
  - 出力: `session` / `null`。セッションがあれば同期が始まり、なければログイン画面が表示される。
- `GET /auth/google/start`
  - 入力: `next`, `origin`
  - 出力: `state` が保存され、`302` でGoogleへ移動する。
- `GET /auth/google/callback`
  - 入力: `code`, `state`
  - 出力: IDトークンと許可リストが照合される。成功すればCookieが発行され、`302` でアプリに戻る。拒否時は `auth_error` が付く。
- `GET /bootstrap`
  - 入力: なし
  - 出力: `entries[]`, `entry_categories[]`, `payment_methods[]`, `recurring_rules[]`, `monthly_balances[]`, `next_cursor`, `server_time`。データと `cursor` がIndexedDBに保存される。
- `GET /sync?cursor=...`
  - 入力: `cursor` / `limit`（任意）
  - 出力: `changes[]`, `next_cursor`, `server_time`。削除を含む変更がIndexedDBにまとめられ、`last_sync` と `cursor` が更新される。
- `POST /entries`
  - 入力: 新規明細のJSON
  - 出力: `entry`（競合時は409）
- `PATCH /entries/:id`
  - 入力: 更新内容と `client_updated_at`
  - 出力: `entry`（競合時は409）
- `DELETE /entries/:id`
  - 入力: なし
  - 出力: `ok`
- `POST /entry-categories` / `DELETE /entry-categories/:id`: カテゴリの作成・削除
- `POST /payment-methods` / `DELETE /payment-methods/:id`: 支払い方法の作成・削除
- `POST /recurring-rules` / `DELETE /recurring-rules/:id`: 定期ルールの作成・更新・削除
- `GET /audit-logs`: PC向け監査ログ（予定）
  - 出力: `audit_logs[]`

## 繰り越し

- 月ごとに一つの残高が `monthly_balance.balance` に保存されます。月を締めたかどうかは `is_closed` で区別されます。
- 月初のCronで前月の残高が再計算され、当月の `monthly_balance` が作られます。
- 明細を作成・更新・削除すると、対象月から当月までの残高が再計算されます。過去月を編集しても `is_closed` は変わりません。
- クライアントに、サーバーで再計算された残高が表示されます。

## セキュリティ（提案）

- パスワードを保存しない認証: Google OAuth + PKCE
- ログイン: [許可した家族のアカウントとセッションCookie](#ログインと許可リスト)
- セッションCookieの属性: HttpOnly / SameSite / Secure
- APIの入力チェック（例: Zod）
- リクエスト数の制限と、許可したオリジンに限定したCORS

## CSV（予定）

PCで期間を指定して明細をCSVとしてダウンロードできるようにします。CSVはサーバーで生成されます。インポートは後で追加します。
