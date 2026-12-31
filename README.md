# Signage Web App (PWA)

「朝刊サイネージ」および「テーマ別ご本尊（日軸マトリクス／再利用チェックリスト）」を、スマホ・タブレットから即座に閲覧・フィードバックできる**ゼロ依存・サーバーレス PWA** です。  
**Cloudflare Pages / nginx（静的配信）× GitHub Private Repository（GitHub API 直接通信）** の構成で動作します。

---

## 主な特徴

1. **爆速起動（SWRキャッシュ）＆ PWA対応**
   - `localStorage` のキャッシュから即座に描画し、裏で GitHub API から最新データを取得。
   - Service Worker によりアプリシェルをオフライン保持（UI 更新時はネットワーク優先で自動反映）。
2. **2リポ分離で安全・軽量**
   - **本リポジトリ（`webapp-signage` / Public 可）**: 画面・PWA・同期ロジックのみ。
   - **データリポジトリ（任意の Private Repo）**: `board.json` / `themes.json` / `feedback.json`。
   - データ更新の push では UI 側の再ビルドは走りません。
3. **4ボタン学習ログの端末横断同期**
   - `やった` / `明日` / `手間が重い` / `刺さらない` をブラウザから直接データリポジトリの `feedback.json` へ commit。
   - オフライン時は端末内キューに保留し、次回通信成功時に自動送信。
   - 競合（409）発生時は最新 SHA を再取得して自動リトライ。
4. **昼 / 夜減光 / E-ink の3モード**
   - 自動昼夜切替・夜縮小・根拠モーダル・ドロワー・設定モーダル（3モード配色追従）。
5. **PAT 未設定時の同一オリジン配信フォールバック**
   - PAT 未設定時は `./board.json` / `./themes.json` / `./api/feedback` を読み込むため、ローカル／社内静的配信にも流用できます。

---

## セットアップ

初回構築手順（GitHub リポ作成・Cloudflare Pages / nginx 配信・PAT 発行・PWA 登録・日次更新の push 対応）は以下を参照してください。

👉 [デプロイ＆セットアップガイド](docs/DEPLOY_TO_CLOUDFLARE_PAGES.md)

---

## ローカル動作確認

```bash
cd public
python3 -m http.server 8790
```

ブラウザで `http://localhost:8790` を開き、画面上の「GitHub 連携を設定」から対象 `<owner>/<data-repo>` と Fine-grained PAT を登録して確認できます。

---

## 注意

- `themes.html` の再利用チェックリストのチェック状態は、端末の `localStorage` のみに保存されます。
- PAT はブラウザの `localStorage` のみに保存され、外部の中継サーバーは一切使いません。
