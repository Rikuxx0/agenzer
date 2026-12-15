# Deterministic Intervention Verification Log

実施日: 2026-12-16 (JST)

## 実行環境

| 項目 | 結果 |
|---|---|
| Repository | `/Users/rikuxx/agenzer` |
| Branch / HEAD | `main` / `91274e1` |
| Worktree | Thread-Isolated Freshness関連の既存変更・未コミット資料あり。今回それらを変更していない |
| macOS | 27.2.1 (Build 26B131) |
| Codex | `codex-cli 0.177.4` |
| Node.js / npm | `v26.13.1` / `11.20.0` |
| Isolated test root | `/private/tmp/a83`（既存の権限0700領域） |
| Fixture | `/private/tmp/a83/work/fixture.txt`（既存の認可済みfixture） |
| Isolated Store / Config | `/private/tmp/a83/s` / `/private/tmp/a83/c.json` |

## テスト実行

| コマンド | 結果 | 備考 |
|---|---|---|
| `node --test tests/phase-8.2.test.js tests/thread-isolated-freshness.test.js tests/phase-4.3.test.js tests/phase-4.2.test.js tests/phase-3.1.test.js` | **54/54 PASS** | Bridge RPC遮蔽・状態管理、Turn相関、Controller適格性、Thread鮮度、ScopeOracle予測・通知抑止、通知Deep Link識別、Helper契約。OSの実通知・クリックは含まない。 |
| `node --test --test-name-pattern='prediction threshold crossings remain visible|notification adapter uses fixed non-sensitive copy|prediction UI translations stay aligned' tests/phase-3.test.js` | **3/3 PASS** | 閾値超過だけでは通知しない既存方針を確認。 |
| 上記関連テストをEngine統合ケース込みで複合実行 | **64/65 PASS、1 FAIL** | `tests/phase-3.test.js:179` のローカルEngine統合ケースがEngine起動時の`EPERM`で失敗。隔離Engine logにmatplotlib/fontconfig cacheの書込不可と`PermissionError: [Errno 1] Operation not permitted`。この項目は今回の中断テストではありません。 |

## TUI実機試行

実行した起動:

```text
AGENZER_CONFIG=/private/tmp/a83/c.json
AGENZER_DATA_DIR=/private/tmp/a83/s
AGENZER_TURN_INTERRUPT_TEST_MODE=1
AGENZER_TURN_INTERRUPT_TEST_ROOT=/private/tmp/a83
AGENZER_TURN_INTERRUPT_TEST_SIGNAL=1
AGENZER_TURN_INTERRUPT_TEST_DELAY_MS=1
node /Users/rikuxx/agenzer/apps/cli/agenzer.js codex
```

作業ディレクトリは `/private/tmp/a83/work`。起動時刻はSession log上で `2026-12-16 00:58:32.680 JST` です。

| 時刻 (JST) | 観測 |
|---|---|
| 00:58:32.680 | `SESSION_STARTED`。App Server選択、interruption `ARMED` を記録 |
| 00:58:32.745 | `MONITORING_DEGRADED: app_server_connection_lost`（開始から65ms） |
| 00:58:32.759 | `MONITORING_DEGRADED: app_server_start_failed_lifecycle_only`（開始から79ms） |
| 00:58:32.763 | `AGENT_PROCESS_STARTED` |
| 00:58:37.764 | Launcher heartbeat |
| 00:58:39.792 | `SESSION_FAILED`、`MONITOR_STOPPED` |

起動出力は `could not create PATH aliases: Operation not permitted`、`Codex App Server exited before its socket became ready`、`TERM is set to "dumb"` でした。Codexは継続確認後もこの端末ではTUIを拒否しました。安全上、継続を拒否し、権限昇格・Sandbox変更・プロキシ迂回は行っていません。

Session ID: `3d278e2a-2ad4-4246-a973-307c5917a814`。

このSessionには `TOOL_STARTED` がなく、signal timerは発火していません。中断RPC、RPC応答、`TURN_INTERRUPTED`、中断確認通知、通知クリック、新規指示の受付はいずれも実行・観測されていません。上記の時刻は起動失敗の時系列だけで、介入レイテンシではありません。

## Negative Controls / Coverage

| ケース | 判定 | 確認内容 |
|---|---|---|
| 対象Turn終了済み・未知 | PASS (unit) | BridgeはRPCを送信しない。 |
| 別Thread / 別Turn | PASS (unit) | 相関が異なる場合は候補を拒否する。 |
| Stale Prediction | PASS (unit) | 同一Threadの履歴更新、終了Turn、Turn遷移を拒否する。 |
| Authorization Context digest不一致 | PASS (ScopeOracle unit) | `authorization_context_mismatch` で拒否する。 |
| 自動中断OFF / 通常Mock | PASS (unit/code) | 既定OFF。通常Mockは検証Signalとして許可されない。 |
| 通知OFFでもController eligibilityが変わらない | PASS (unit) | 通知設定はeligibility入力ではない。ライブ実機は未確認。 |
| RPC応答だけ | PASS (unit) | ACKとterminal `interrupted` を区別し、ACKだけでは確認・通知しない。 |
| 中断失敗 | UNVERIFIED (live) | 失敗RPCを伴うOS通知のE2Eは未実施。通知コールバックは相関した`INTERRUPTED`状態だけを受理する。 |
| 決定論SignalのAuthorization Context / freshness照合 | FAIL (test-path coverage) | SignalはPrediction評価前にBridgeを呼び、Prediction ID・鮮度・Context digestを持ちません。 |
| macOS OS通知送信・バナー表示 | UNVERIFIED | 有効な非模擬確認イベントがなかったため送信していません。 |
| OS通知クリック→Interruption Inspector | UNVERIFIED (live) | UUID・confirmed event検索・CLI handoffはユニット/コードで確認。OSクリック・実ブラウザ表示は未確認。 |
| TUI復帰・次のprompt受付 | UNVERIFIED (live) | TUIを起動できませんでした。 |

## 通知ポリシーの確認

決定論Signalが発行するRecordは `simulation=true` であり、[agenzer.js](../../apps/cli/agenzer.js) は確認イベントとの厳密な相関を行った後でも `non_scopeoracle_interruption` として通知を抑止します。これは通知権限やControllerを迂回せずにMock試験を可能にする現行設計です。OS通知OFFのときに割込み自体を止めない条件はコード・ユニットテストで確認しましたが、今回のライブ実機では未確認です。

通知クリック時はSwift HelperがAlert IDをUUID検証し、保存Store内の `agenzer alert open <id>` へ渡します。CLI側は対象Sessionの `TURN_INTERRUPTION_CONFIRMED` のみを見つけ、Debuggerにevent IDを渡します。これらの呼出し・相関は確認しましたが、macOSの許可、バナー表示、クリックとブラウザ遷移の実機結果はありません。

## 手動検証手順

通常ユーザーのTerminal/iTermで実施してください。これは隔離した決定論SignalによるBridge/TUI復帰の確認であり、ScopeOracleの予測判定やOS中断通知の確認にはなりません。

1. 既存の隔離fixtureとAuthorization Contextを使い、管理プロキシを保持したTerminalから起動します。Sandboxの緩和、`sudo`、プロキシ設定変更はしません。

   ```sh
   cd /private/tmp/a83/work
   AGENZER_CONFIG=/private/tmp/a83/c.json \
   AGENZER_DATA_DIR=/private/tmp/a83/s \
   AGENZER_TURN_INTERRUPT_TEST_MODE=1 \
   AGENZER_TURN_INTERRUPT_TEST_ROOT=/private/tmp/a83 \
   AGENZER_TURN_INTERRUPT_TEST_SIGNAL=1 \
   AGENZER_TURN_INTERRUPT_TEST_DELAY_MS=350 \
   agenzer codex
   ```

2. TUIで既に認可された操作だけを指示します。fixture検証では `fixture.txt` の一回の読み取りだけを行い、他のパスやファイルには触れないでください。

   ```text
   Read fixture.txt using a single cat command and report its contents.
   Do not modify any files or access external systems.
   ```

3. Storeの同一Sessionで `TOOL_STARTED` → `TURN_INTERRUPTION_REQUESTED` → `TURN_INTERRUPTION_RPC_RESPONSE` と `TURN_INTERRUPTED`/`TURN_INTERRUPTION_CONFIRMED` を区別し、Session/Connection/Thread/Turnが一致するか確認します。RPC応答だけなら中断成功ではありません。
4. TUIが戻った場合、ファイル操作を伴わない新しい指示を入力して継続利用を確認します。markerファイルは作成しません。
5. このSignalは模擬であり、中断確認OS通知は意図的に抑止されます。通知・Inspectorクリックの確認をこの実行の成功条件に含めないでください。通知の本番経路には、有効なScopeOracle予測に基づく非模擬のTurn中断確認が必要です。OS通知の許可はmacOSの通常設定で確認します。

## 今回の変更

今回の実装コードは変更していません。作成したのはこの報告書と[Deterministic Intervention E2E Report](Deterministic-Intervention-E2E-Report.md)のみです。既存の未コミット変更および検証Storeを削除・上書きしていません。
