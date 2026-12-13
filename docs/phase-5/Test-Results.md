# Phase 5 — Test Results

## 回帰

- `node --test tests/*.test.js` — **96 passed / 0 failed**。ローカルEngine用Unix Socketの開始が既定sandboxで拒否されたため、同じNode回帰を許可された実行環境で再実行し、全件成功を確認した。
- `PYTHONPATH=apps/engine/src python3 -m unittest discover -s apps/engine/tests -p 'test_*.py'` — **17 passed / 0 failed**。
- `node --test tests/phase-4.3.test.js tests/phase-5.test.js` — **20 passed / 0 failed**（Bridge/Thread isolation 9件、Phase 5追加11件）。
- `node --check apps/cli/agenzer.js` — PASS。

## Phase 5のテスト内容

- Controller既定値OFF、明示ポリシー必須。
- 完全一致する単一の拒否パスだけを評価し、複合/曖昧操作を棄権。
- Controller enforcementがOFFならProtocol応答を生成しない。
- 欠落Thread、stale request、Session/Context不一致を棄権。
- Approval EventとRPCのSession、Connection、Request ID、Thread、Turn、Itemの完全相関を検証。
- `item/started`での事後検出は`TOO_LATE`であり介入しない。
- Bridgeは合成approval Request IDを維持し、公式`decline`を一度だけ送信する。
- 送信失敗時はgapを記録して元RequestをTUIへ返す。送信後の記録失敗時はRequestを再転送せず、二重応答を避ける。
- 未対応/上限超過/重複Requestは観測gapを示し、自動介入しない。

## 実機未検証項目

- TUIの承認UI、ユーザーのApprove/Rejectの往復。
- Controllerによる実機decline後の操作未実行。
- ScopeOracle停止時の実機TUIとApp Server Bridgeの独立継続。

これらを合成テストでPASSに置き換えていない。詳細は[Controlled-Experiment-Report.md](Controlled-Experiment-Report.md)を参照。
