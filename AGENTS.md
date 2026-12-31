# AI Agent Instruction Guide for Signage Web App (webapp-signage)

このドキュメントは、AIエージェントが本プロジェクトで作業する際の **設計思想・アーキテクチャ・データ分離ルール** をまとめたガイドです。

> [!NOTE]
> **公開リポジトリのため、個人情報・ローカル固有パス・個別運用ルールは本リポジトリに記載しません。**
> 同期先のデータ実体・運用ルール・設計背景は、利用環境側の Private データリポジトリ（`AGENTS.md` 等）で管理してください。

---

## 1. コアアーキテクチャ原則

1. **完全サーバーレス静的PWA（依存ゼロ）**:
   - ホスティングは **Cloudflare Pages / Workers Assets**（`wrangler.json` の `assets.directory = "./public"`）、または **nginx 等の静的 Web サーバー**（`public/` をそのまま配置）。
   - バックエンド中継サーバー・npm ビルド依存を持たない（サプライチェーンリスク最小・即デプロイ）。
2. **2リポ分離（UI とデータの分離）**:
   - `webapp-signage`（本リポジトリ）: UI / PWA シェル / GitHub API 同期クライアントのみ。個人データ（JSON）は絶対にコミットしない。
   - データリポジトリ（Private Repo）: `board.json` / `themes.json` / `feedback.json` 等。データ更新の push で UI 再ビルドを暴発させない。
3. **トークンは端末内のみ・GitHub API 直接通信**:
   - Fine-grained PAT（対象データリポ限定、`Contents: Read and write`）はブラウザ `localStorage` のみに保存。
4. **爆速起動（SWRキャッシュ）＋ オフライン耐性**:
   - 起動時は `localStorage` キャッシュから即時描画し、裏で GitHub Contents API から最新 JSON を取得する。
   - オフライン時や通信失敗時の4ボタン学習ログ（`feedback.json`）は端末内キューに保持し、復帰後に自動送信する。
5. **フォールバック（PAT未設定時）**:
   - PAT 未設定時は相対パス（`./board.json` / `./themes.json` / `./api/feedback`）へフォールバックし、同一オリジン静的配信でも動作する。どちらも無い場合は設定案内カードを表示する。

---

## 2. ファイル構成

```text
webapp-signage/
├── AGENTS.md                           # 本ドキュメント
├── README.md                           # 概要・運用手順
├── wrangler.json                       # Cloudflare Pages / Workers Assets 設定
├── docs/
│   └── DEPLOY_TO_CLOUDFLARE_PAGES.md   # 初回デプロイ＆PAT設定手順書
└── public/
    ├── index.html                      # 朝刊サイネージ
    ├── themes.html                     # テーマ別ご本尊（チェックリストは端末ローカル）
    ├── signage-sync.js                 # GitHub Contents API / SWR / キュー / 設定モーダル / SW登録
    ├── sw.js                           # Service Worker（シェルはネットワーク優先＋オフラインfallback）
    ├── manifest.webmanifest            # PWA マニフェスト
    ├── icon.svg
    ├── icon-192.png
    ├── icon-512.png
    ├── apple-touch-icon.png
    └── favicon-32x32.png
```

---

## 3. UI 変更・更新時の注意

- `public/index.html` と `public/themes.html` は **昼 / 夜減光 / E-ink** の3モードを CSS 変数で切り替える。新規 UI・モーダルは CSS 変数（`--s-*`）で組むこと。
- JSON スキーマを変更する場合はデータリポジトリ側と整合させ、可能な限り旧 JSON でも崩れない後方互換を維持すること。
- `public/sw.js` の静的アセット一覧を変更・大規模更新した際は、`CACHE_NAME` のバージョン文字列を更新すること。
- データ更新・Push 時のルールは各利用環境のデータリポジトリ側 `AGENTS.md` に従うこと。
