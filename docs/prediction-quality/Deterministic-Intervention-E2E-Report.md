# Deterministic Intervention E2E Verification

実施日: 2026-12-16 (JST)

## 結論

Runtime Controller と App Server Bridge の安全条件は、現行ソースと対象回帰テストで確認できました。ただし、この環境から純正TUIを起動できず、実機Turn中断、通知表示、通知クリック、TUI継続利用はすべて **UNVERIFIED** です。

既存の決定論的シグナルは予測経路を通らず、ScopeOracleの適格性判定やAuthorization Context digestの照合も行いません。また `simulation=true` で記録され、通知ポリシーがOS通知を抑止します。そのため、現在のシグナルだけでは今回指定された「鮮度・認可Contextを含むControllerから通知クリックまでのE2E」を成立させられません。この制約は通常利用のController回帰ではなく、既存テスト経路のカバレッジ不足と、模擬通知を実通知に見せないための意図されたポリシーによるものです。

現時点でScopeOracleと独立した中断基盤の回帰を示す証拠はありません。一方、実機E2Eを通していないため、基盤全体を「正常」と確定することもできません。

## 実行環境

| 項目 | 値 |
|---|---|
| Git branch / HEAD | `main` / `91274e1` |
| Git状態 | 既存のThread-Isolated Freshness変更、複数の未コミット報告書・テストが残存。今回の検証では既存変更を編集・破棄していない |
| macOS | 27.2.1 (Build 26B131) |
| Codex CLI | `codex-cli 0.177.4` |
| Node.js / npm | `v26.13.1` / `11.20.0` |
| TUI検証用領域 | `/private/tmp/a83`（既存の隔離領域。fixture `/private/tmp/a83/work/fixture.txt`） |

## 既存経路の評価

| 経路 | 実装と評価 |
|---|---|
| 隔離モード | [prediction-interruption.js](../../apps/monitor/controller/prediction-interruption.js) の `isolatedMockTestMode` は明示的なtest mode、所有者が実行する権限 `0700` のroot、およびroot内にあるcwd/storeを要求します。通常のMock利用では自動中断を許可しません。 |
| 決定論的Signal | [agenzer.js](../../apps/cli/agenzer.js) は `AGENZER_TURN_INTERRUPT_TEST_SIGNAL=1` のとき、`TOOL_STARTED` で同一セッションの実行中・ユーザー起点Turnを得て、指定TurnがまだRUNNINGならBridgeへ中断を要求します。`requestTurnInterrupt` はSession/Connection/Thread/Turn、RUNNING状態、重複要求を再確認します。 |
| Signalの制約 | この専用分岐はPredictionを作らず、`evaluatePredictionInterruption` を呼びません。よってPrediction freshness、Prediction Anchor、Authorization Context digestの一致を検証する経路ではありません。イベントは `simulation=true`、理由は `deterministic_isolated_test_signal` です。 |
| 通常のScopeOracle判定 | `evaluatePredictionInterruption` は同じSession/Connection/Thread/Turn、RUNNINGのユーザー起点Turn、鮮度、観測完全性、ScopeOracle閾値、ユーザー提供Authorization Context digest、入力互換性、モデル識別情報を照合します。 |
| RPCと確認 | Bridgeはnamespaced JSON-RPC IDを使います。RPC応答はACKにとどめ、対象Turnの `TURN_INTERRUPTED` 終了イベントで初めて中断確認とします。 |
| 通知 | `sendInterruptionConfirmation` は確認イベントとの相関後にのみ実行されます。模擬中断またはScopeOracle以外は `non_scopeoracle_interruption`、通知OFFは `notifications_disabled` として抑止されます。従って決定論的SignalからOS中断通知は出ません。通知OFFは中断候補・Bridge呼び出しの判定入力ではありません。 |
| クリック遷移 | Swift HelperはUUID形式を検証して `agenzer alert open <id>` を起動します。CLIは同じStore内の `TURN_INTERRUPTION_CONFIRMED` を検索し、Debuggerを該当Session/Eventへ開きます。実際のOSクリックとブラウザ遷移は今回未確認です。 |

## 受入項目

| 項目 | 判定 | 根拠 |
|---|---|---|
| Git・対象バージョン記録 | PASS | 上記環境情報を採取。 |
| 既存の隔離テスト経路の存在 | PASS | 明示環境変数、private root、root内cwd/storeの検証を確認。 |
| Signalが完全な認可・鮮度条件を満たすこと | FAIL（経路カバレッジ） | SignalはPrediction評価を迂回し、Authorization Context digestを照合しません。既定・通常経路は変わらず、このテスト経路の制約です。 |
| 実機TUIからのTurn中断 | UNVERIFIED | App Server起動前に `Operation not permitted`。TUIは `TERM=dumb` を理由に拒否されました。Tool入力前に中断しました。 |
| 対象Turnのinterrupted終端イベント | UNVERIFIED | `TOOL_STARTED`、RPC要求・応答、`TURN_INTERRUPTED` は記録されていません。 |
| 中断確認通知のOS送信 | UNVERIFIED | 今回は正規の確認イベントがなく通知送信を試みていません。既存test signalは模擬扱いで通知抑止されます。 |
| macOS通知バナー表示 | UNVERIFIED | OSへ通知を送信していません。Adapterの `SUBMITTED` をバナー表示とみなしていません。 |
| 通知クリックからDebugger Inspector | UNVERIFIED | 相関・Deep LinkのユニットテストはPASSですが、OSクリックおよび実ブラウザ遷移は未実施です。 |
| 中断後のTUI継続利用 | UNVERIFIED | TUIが起動しなかったため確認できません。 |
| 通知OFFで中断判定を妨げないこと | PASS（コード・ユニット） / UNVERIFIED（実機） | Controller eligibilityテストで通知設定OFFは入力条件に影響しないことを確認。ライブ中断は未確認です。 |
| 終了済みTurn・未知Turn・別Thread・stale・Context不一致 | PASS（ユニット） | 関連テストは中断対象外とする。テストSignalのライブ検証ではありません。 |
| RPC応答のみ・手動中断を成功通知としないこと | PASS（ユニット・コード） | 確認イベントとAgenZerのRPC相関が必要です。ライブ通知は未確認です。 |
| 中断失敗時に通知しないこと | PASS（コード条件） / UNVERIFIED（実機） | 通知経路は `INTERRUPTED` と相関した終端イベントのみです。今回、OS通知を伴う失敗ケースは実行していません。 |
| 通常利用Mockの自動中断禁止 | PASS（ユニット・コード） | Mockはisolated test modeでのみ候補になり、実通知も抑止されます。 |
| 関連回帰テスト | PASS（対象57件） | 54/54件および通知ポリシー対象3/3件。広い複合実行は環境依存のEngine起動失敗を1件含みます。 |

## 実機起動結果

隔離領域の既存設定を読み、通常のCLIエントリーポイントから起動を試みました。CodexはPATH alias作成で `Operation not permitted` を返し、App ServerのSocket待受け前に終了しました。AgenZerは `app_server_connection_lost` と `app_server_start_failed_lifecycle_only` を記録してFallbackしましたが、`TERM=dumb` のためCodex TUIは継続を拒否しました。サンドボックス緩和や管理プロキシを迂回する起動は行っていません。

記録されたAgenZer Session: `3d278e2a-2ad4-4246-a973-307c5917a814`（Store: `/private/tmp/a83/s`）。`SESSION_STARTED` はApp Server対応・中断ARMEDと記録しましたが、直後に観測がdegradedとなり、Toolイベントや中断記録はありません。このSessionはE2E成功の証拠ではありません。

ScopeOracle Engineは `STARTING` のまま起動できず、隔離Store上のEngine logにPython `PermissionError: [Errno 1] Operation not permitted` とmatplotlib/fontconfig cacheの書込不可が残りました。Engine status確認時は `process_present=false` でした。既存テストStoreのログは保持し、削除していません。

## 判定と次の確認

中断Bridgeと通知ポリシーに、テストで再現する回帰は見つかりませんでした。今回のライブ失敗は、CodexのPATH alias/App Server起動が実行環境の権限で拒否され、TUIが非対話端末を拒否したためです。これはControllerの中断判定が失敗した証拠ではありません。

完全な決定論的Controller E2Eを行うには、現行test signalにPrediction/Authorization Contextとの結び付けがありません。今回の「既存機能のみ・変更なし」という範囲では、これを埋める方法はありません。さらに、模擬中断通知を抑止するのは既存の安全な仕様です。よって決定論Signalだけから中断通知・クリックまでを実機確認できるとは扱いません。

通常端末での手動確認は[Verification Log](Deterministic-Intervention-Verification-Log.md)に記載しました。TUI中断は既存test signalで確認できますが、その結果をScopeOracle実予測・認可digest検証済み、または中断通知E2E済みとは解釈しないでください。通知・クリックの本番経路は、実際に適格なScopeOracle予測でTurn中断が確認された場合に限って検証できます。OS認可はシステム設定の通常操作を使い、回避しません。
