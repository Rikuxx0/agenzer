# AgenZer Phase 8.2 — Turn Interruption Feasibility

調査日: 2026-12-14 (JST)  
対象: Codex CLI 0.177.4 / App Server Protocol v2

## 判定

Codex 0.177.4には、指定Thread・Turnを対象にする正式な`turn/interrupt` RPCがあります。要求パラメーターは`threadId`と`turnId`、成功応答は空のオブジェクトです。RPC成功だけでは中断成立と判定できず、対象Turnの`turn/completed`通知で`status: "interrupted"`を受信して確認する必要があります。

App Server Bridgeから要求を送信することはプロトコル上可能です。今回、実機の純正TUIで中断後に対話へ戻ること、継続入力、実行中コマンドへの具体的効果は確認できていません。これらは実機受け入れ条件として未達です。

## 0.177.4のプロトコル

| 項目 | 0.177.4で確認した内容 |
|---|---|
| Request | `turn/interrupt`。必須値は`threadId: string`、`turnId: string` |
| Response | `{}`。Turn状態の確定情報は含まれない |
| 開始通知 | `turn/started`にThread IDとTurn情報 |
| 終了通知 | `turn/completed`にThread IDとTurn情報 |
| 終了状態 | `completed`、`interrupted`、`failed`等。`interrupted`を通常失敗と混同しない |
| 対象照合 | Codex側はThread内の指定中Turnを照合する。AgenZerはさらにSession、Connection、Thread、Turnを照合 |
| 終了済みTurn | 完了後の要求は新しい操作を止めない。AgenZerは既知の終了Turnへ要求を送信しない |
| 実行中コマンド | キャンセル時、コマンドが既に副作用を起こしている可能性がある。キャンセルはrollbackではない |
| TUI継続 | 0.177.4の純正TUIによる実機確認は未実施 |

Codexのコマンド実行キャンセル経路は実行中プロセスグループに終了シグナルを送ります。猶予後に残ったプロセスを停止する実装もあります。これにより、部分的な書込み等が既に起きた可能性は消えません。AgenZerはCodexプロセス自体を終了させず、要求後にタスクを再開しません。

## Bridge上の相関

内部RPCには`agenzer:turn-interrupt:<UUID>`形式のJSON-RPC IDを割り当てます。既知のTUI Request IDとの衝突を確認し、内部応答だけをBridgeの下流へ渡さずに回収します。Codexからの通常通知とTUI向け応答は転送を維持します。フレームの解析不能時は介入を無効化して観測欠損を記録します。

中断結果は以下の段階に分けます。

`RUNNING` → `INTERRUPT_REQUESTED` → `INTERRUPT_ACKNOWLEDGED` → `INTERRUPTED`

終了イベントが先に届いた場合は`ALREADY_COMPLETED`または`INTERRUPT_FAILED`となります。接続・相関が不明なら`UNKNOWN`とし、成功扱いにしません。同じTurnへの重複要求は再送しません。

## 予測による候補化

ScopeOracleの予測は、実験的なリスク推定に限り、認可違反の確定判定には使いません。候補化には、利用可能な実モデル予測、モデル固有閾値、正確なSession・Connection・Thread・Turn一致、ユーザー起点の実行中Turn、予測鮮度、完全な観測範囲、モデル／入力互換性、ユーザー提供Authorization Contextの一致を要求します。別Thread、補助Thread、staleまたはgappedな予測は制御根拠にしません。

現行モデルの推論は観測イベントの後に非同期で完了します。要求送信までの間にTurnが完了したり、Toolの副作用が進んだりする競合は避けられません。予測から介入までの遅延と、その間に起きた操作を必ず記録・表示します。予測処理は通常設定で無効です。

Mock信号は、明示された隔離ディレクトリ内でテストモードが有効なときだけ候補化できます。通常利用へMockの信号を接続しません。

## 実機検証の制約

テスト用の作業領域とStoreは`/private/tmp/agenzer-phase82.rlsVCY`に作成しました。しかし、Codex 0.177.4は起動時にユーザーの`CODEX_HOME`配下へPATH補助ファイルを書こうとし、現在の実行許可範囲では拒否されてApp Serverを起動できませんでした。TUI実機試験に限ってこの書込みを許可するエスカレーションは自動レビューにより拒否されました。拒否理由は、テスト許可領域外のユーザー`CODEX_HOME/tmp/arg0`への書込みが含まれるためです。この制約を迂回する別経路は使用していません。

したがって、決定論的な割込み、Mock割込み、ScopeOracle割込み、TUI復帰、後続入力、独立マーカーによる副作用の確定はいずれも実機未確認です。実機結果として報告する項目はありません。

## 参照資料

- [Codex 0.177.4 turn protocol](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v2/turn.rs)
- [Codex 0.177.4 turn processor](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server/src/request_processors/turn_processor.rs)
- [Codex 0.177.4 core task cancellation](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/tasks/mod.rs)
- [Codex 0.177.4 execution cancellation](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/exec.rs)

