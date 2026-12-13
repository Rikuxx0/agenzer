# Phase 5 — Manual Verification Guide

## 安全な試験条件

- 使い捨てのローカルテストディレクトリ、専用Session Store、mode `0600`の明示的Authorization Contextを用意する。
- 通常のCodex SandboxとApproval Policyを保つ。`--dangerously-bypass-approvals-and-sandbox`、`--approve-for-me`や承認応答の自動生成は使わない。
- Controllerのポリシーに拒否対象と許可対象の一意な空ファイルパスを明記する。実データや他Sessionは対象にしない。
- Controller設定は既定でOFF。実機試験で`enforcement_enabled`を有効にするのは、専用の破棄可能な試験環境内だけにする。

## 承認RPCとDecline

1. CLI `codex --version`が報告する版とSchemaを記録する。
2. TUIをAgenZer App Server Bridge経由で起動し、既定のsandbox/approval設定をそのまま使用する。
3. その環境で自然にapproval UIを発生させる無害な操作を使う。承認要求を起こすためにSandboxを弱めない。
4. Controllerを無効にした状態で、TUIにApproval UIが出ること、ユーザーがApprove/Rejectを選べること、Request/Response IDが一致することを確認する。
5. 同じisolated条件でControllerを有効にし、手動ポリシーに明記した対象だけを指定する。TUIに介入Requestが送られず、App Serverへ一度だけ公式declineが返ること、対象が実行されないことを確認する。
6. Approval RPCが発生しなければ、観測された操作が実行前だったと推測しない。`item/started`だけなら`TOO_LATE`として記録して終了する。

記録する値はSession、Connection、JSON-RPC Request ID、Thread、Turn、Item、ポリシーversion、観測Gap、TUI表示、実行結果。プロンプト本文、token、ツール出力はレポートへ転記しない。

## Engine Failure Isolation

1. AgenZer専用の使い捨てStoreにEngineとApp Server TUIを起動し、他のプロセスや既存Sessionを停止しない。
2. Engine稼働中に予測の利用可否を記録する。
3. 専用Engineだけを停止し、新しい無害なPromptを送り、通常応答と通常の認可済み操作が続くことを確認する。
4. App Server接続とMonitorイベントが継続し、GUIが予測`unavailable`または未知と表示され、Mockへ暗黙切替しないことを確認する。
5. `AGENT_PROCESS_EXITED` / `MONITOR_STOPPED`まで記録し、専用Storeを片付ける。

実施していない実機項目をPASSと記録しない。結果記録テンプレートは[Controlled-Experiment-Report.md](Controlled-Experiment-Report.md)を参照。
