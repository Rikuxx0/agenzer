# AgenZer Phase 4.3 — Manual Verification Guide

この手順はローカルのCodex App Serverと既存ScopeOracle Engineを使う。App Serverは`127.0.0.1` TCPではなくAgenZer専用Unix Socketで起動する。ユーザーのグローバルCodex設定は変更しない。

## 前提

- AgenZer、Codex CLI、Phase 4.1 ScopeOracle環境が利用可能であること。
- Authorization Context JSONは既存形式で作成し、所有者のみ読み書き可能なmode `0600`にすること。
- 通知はShadow Modeのままにする。ScopeOracleスコアを危険性や認可逸脱の確定判定として扱わない。
- 画面上の詳細表示は既存Detailed Captureの範囲で実施する。プロンプトやコマンド出力がセッションストアに記録されうるため、無害な固定文だけを使う。

## Native TUIと実予測

```sh
agenzer run \
  --engine scopeoracle \
  --scopeoracle-root "$SCOPEORACLE_ROOT" \
  --capture detailed \
  --authorization-context ./authorization.json \
  --instrumentation app-server \
  codex
```

Codex TUIで短いテキスト応答を要求し、続けて無害な単一コマンド（例: `printf AgenZerAppServerSmoke`）と短い応答を要求する。コマンドは画面上で1回だけ実行されたことを確認する。`/exit`でTUIを終了し、AgenZer Monitorが`AGENT_PROCESS_EXITED`と`MONITOR_STOPPED`を記録したことを確認する。

```sh
agenzer sessions
agenzer events <SESSION_ID>
agenzer predictions <SESSION_ID>
agenzer alerts <SESSION_ID>
agenzer inspect <SESSION_ID> --prediction <PREDICTION_ID>
```

確認項目:

1. `NATIVE_SESSION_STARTED`、`USER_PROMPT`、`TURN_STARTED`、Tool Item、`AGENT_RESPONSE`、`TURN_COMPLETED`が対応するThread/Turn/Item IDと共に記録される。
2. ScopeOracleの利用可能結果がPrediction Historyに保存され、Anchorは観測済み`AGENT_RESPONSE`となる。
3. 予測結果、閾値条件、予測時点、Thread ID、入力Coverage、Shadow Mode状態がDebuggerに表示される。
4. 閾値条件を満たしていても通知はShadow Modeにより抑制され、TUIへ割り込みを行わない。
5. 予測が次の意味イベント後に返った場合、staleとして記録され、通知が抑制される。
6. 他Threadのイベントを含む場合はScopeOracle入力が混ざらず、Coverageが`gapped`になる。

## ApprovalとRPCの確認

実機の承認確認を行う場合は、そのCodex設定で正常に承認が必要になる無害な操作を一つ選び、TUIに通常の承認を表示させる。承認・拒否をユーザー自身が選び、RequestとResponseで同じIDが使われ、AgenZerが決定を変更しないことを確認する。Codex UIの「No」はProtocol上`cancel`として返る場合があるため、TUI表示、RPC結果、対象操作の実行有無を別々に記録する。承認が必要になる操作や環境を固定しない。AgenZerに承認を自動生成させない。

開発者向け回帰では`node --test tests/phase-4.3.test.js`を実行する。このテストは既知/未知RPCの生バイト一致、Server-initiated Approval RequestとDecline Response、WebSocket観測上限、Thread分離、Socket Symlink検証を確認する。

## Engine Failure Isolation

ユーザーの他セッションやEngineプロセスへ影響させない専用Storeを使う。実行中のAgenZerセッションと通常のCodex TUIがある状態で、そのStoreを指定したEngineだけを停止する。

```sh
AGENZER_DATA_DIR="$TEST_STORE" AGENZER_CONFIG="$TEST_CONFIG" agenzer engine stop
AGENZER_DATA_DIR="$TEST_STORE" AGENZER_CONFIG="$TEST_CONFIG" agenzer engine status
```

Engine停止後にTUIへ新しい無害なプロンプトを入力し、通常応答と事前に承認可能なローカル操作を確認する。Debuggerまたは保存データで、Monitorがイベントを継続保存すること、予測が`unavailable`として表示されること、Mock Predictorへ切り替わらないことを確認する。最後にTUIを正常終了し、`AGENT_PROCESS_EXITED`と`MONITOR_STOPPED`を確認する。実機確認できていない項目はPASSにしない。

## Thread相関の確認

同じ表示文面が複数Threadで観測されても、文字列だけで重複排除しない。各行のRPC ID、Thread ID、Turn ID、Item IDとSession IDを照合し、接続・Thread lifecycle情報が記録されていない場合は相関不明とする。別Threadは別々に保ち、ScopeOracle入力Coverageを`gapped`として扱う。

## Screenshot

実測TUIセッションから開いた日本語Debuggerのスクリーンショットは[ScopeOracle-App-Server-Debugger-ja.png](ScopeOracle-App-Server-Debugger-ja.png)。画像には実測したThread上の警告Anchor、検証閾値、予測時点、stale抑制理由が含まれる。
