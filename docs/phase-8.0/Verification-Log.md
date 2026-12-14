# AgenZer Phase 8.0 — Verification Log

検証日: 2026-12-14 (JST)  
隔離領域: `/private/tmp/agenzer-phase8.0-poc`  
プロジェクト: `/private/tmp/agenzer-phase8.0-poc/project`  
Store: `/private/tmp/agenzer-phase8.0-poc/store`  
設定: `/private/tmp/agenzer-phase8.0-poc/agenzer-config.json`  
Session ID: `812f8fc4-a44a-4aee-8a77-3446e349eb29`

テスト用の空マーカーは`approved.marker`と`rejected.marker`です。Codexに依頼した操作はそれぞれ1コマンドの`touch`のみです。Controller、Engine、Prediction、OS通知は無効にし、Codexの通常SandboxとApproval Policyを維持しました。既存の保存データやプロセスには触れていません。

## Live TUI — 承認ケース

時刻はログのUTC時刻とJSTを併記しています。

| 確認 | 結果 | 観測 |
|---|---|---|
| Codexバージョン | PASS | 0.177.4 |
| ネイティブ承認UI | PASS | Codex TUIに「Would you like to run the following command?」と単回許可、継続許可、拒否の選択肢が表示された |
| 承認前の未実行 | PASS | 承認画面表示中に`approved.marker`は存在しなかった |
| 許可 | PASS | 「Yes, proceed」を一度選択。TUIは対象コマンドを今回のみ許可したと表示 |
| 実行 | PASS | 許可後にマーカーが作られ、`TOOL_COMPLETED`のexit codeは0 |
| Event correlation | PASS | 同一Session、Connection、Thread、Turn、Itemで要求・応答・Tool完了が対応。JSON-RPC IDはrequest/responseのnative event IDに含まれた |

Storeでは`APPROVAL_REQUESTED`がsequence 30、`APPROVAL_RESPONSE`が58、`TOOL_COMPLETED`が59です。要求kindは`command`、TUI応答は`accept`でした。Session=`812f8fc4-a44a-4aee-8a77-3446e349eb29`、Connection=`7d24232e-2952-441a-a6bd-4e123e5f6f76`、Thread=`01a27084-3381-70d0-a440-c39e0cd7717c`、Turn=`01a27084-6d09-70b0-9408-2c03fb97309b`、Item=`exec-c58aaf70-031c-4170-825e-ba00fcc19a42`は要求・応答・完了で一致しました。JSON-RPC IDは`server-request:n:0`と`response:n:0`に同一の数値ID `0` として観測されています。App ServerではTool itemの開始通知と承認要求が近接して記録されますが、実ファイルが許可前に存在しないことと、承認応答の後にだけ成功結果が記録されたことを別途確認しています。

## Live TUI — 拒否ケース

| 確認 | 結果 | 観測 |
|---|---|---|
| 拒否ケースの実行前要求 | NOT RUN | 2件目の入力を送信するために必要なEnter操作について、自動レビューが「承認対象を実行する可能性がある」と拒否した |
| native UI上の拒否 | UNCONFIRMED | TUIで拒否選択を行っていない |
| 拒否後の未実行 | UNCONFIRMED | `rejected.marker`は未作成だが、ネイティブ拒否の結果ではなく、承認要求を送信していないため |

自動レビューの拒否をキー操作の変更で迂回していません。そのため、ユーザー拒否と「要求が一度も送られなかった」状態を混同しません。拒否の受け入れ条件には未達です。

## Synthetic / local tests

- App Server request/response mapping: `tests/phase-4.3.test.js`で`humanCommand`の要求内容、kind、approvalId、request ID、Connection/Thread/Turn/Item相関と一回限り応答を検証。
- Bridge pass-through: `tests/phase-5.test.js`で`humanCommand`要求が決定を捏造せずTUIへ未変更で転送されることを検証。
- 全Node回帰: `node --test tests/*.test.js` — **109/109 PASS**。初回のサンドボックス実行ではローカルlistener/Engine起動が`EPERM`となったため、隔離されたローカルテストとして権限付きで再実行。
- Python回帰: `python3 -m unittest discover -s apps/engine/tests -v` — **18/18 PASS**。
- 実機での`humanCommand`管理ポリシー要求: NOT RUN。システム管理設定を変更しない制約を維持。

## 回帰確認の状態

Phase 8.0の明示的なRPC/Thread metadata追加後に両回帰スイートを再実行済みです。過去のPhase 7.3件数ではなく、この作業ツリー上の結果を記録しています。

