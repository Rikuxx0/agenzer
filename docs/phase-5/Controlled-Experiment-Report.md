# Phase 5 — Controlled Experiment Report

**環境:** macOS / Codex CLI `0.177.3` / 一時Store、0600のAuthorization Context、ユーザー指定のController用テストポリシー。既定のCodex sandbox/approval設定は変更せず、他のセッションを停止していない。

## 実行前制御の確認

1. 一時Contextとテスト対象を含むユーザー明示ポリシーを作成した。
2. 単一操作の無害な`touch`を純正TUIに依頼した。
3. App Serverは該当操作より前に`item/commandExecution/requestApproval`を発行しなかった。
4. AgenZerは`item/started` / `item/completed`を観測し、対象ファイルが作成された。

**結果:** 実行前介入は発生せず、実行防止は**失敗**。これは現行環境でCodexが当該操作に承認RPCを発行しないことを示し、AgenZerの事後観測から防げないことを確認した。後続の記録は`TOO_LATE`であり、予防の成功とは記録しない。

## TUI接続の再試行

後続のApp Server/TUI再試行は、`Handshake not finished`でUpgradeが完了しないケースと、App ServerがSocket作成前に`Operation not permitted`で終了するケースを観測した。Codex CLIは`PATH aliases`を作れないという警告も出した。原因は確定していない。AgenZerはCodexのApproval Policy、Sandbox、Hook Trust、TCC等を弱めず、強制的な回避も試していない。

このため、実際のTUIでの承認画面表示、ユーザーによるApprove/Reject、拒否後に対象操作が実行されないこと、およびEngine停止中のTUI継続は未確認である。合成RPC試験を実機確認として数えない。

## Bridge合成確認

`tests/phase-5.test.js`は、同一のApp Server `requestApproval` frameに対し、1回だけ元RPC ID付きの`{ decision: "decline" }`応答を送信し、そのRequestをTUI向けストリームから除くことを確認する。重複Request ID、上限超過frame、未対応frame、未知のポリシー対象では自動介入しない/転送を維持する。

この試験は純正TUIの画面や、Codex側が拒否後にcommandを実行しなかったことを証明しない。

## Thread相関

実測Sessionの2つのUser PromptはRPC IDとThread IDが別で、本文も異なるSHA-256だった。再観測とは確認できなかった。Thread start/resume/fork lifecycle Requestを保存していないため、Threadの由来とPhase 4.3に記録された類似ケースの原因は未確定。
