# 中断回帰の調査

> 本文の通知条件は調査当時のものです。現在は[予測警告と中断確認の二経路](Native-Notification-Diagnosis.md)があります。

調査日: 2026-12-16 (JST)  
調査範囲: Phase 8.2の実機記録、コミット済み差分、作業ツリーの未コミット差分、保存済みの現行Session。ソース変更・設定変更は行っていない。

## 結論

Phase 8.2後の通知ポリシー変更がTurn中断経路を壊した証拠はない。現行Connectorは利用可能なPredictionを引き続きRuntime Controllerへ渡し、Controllerは既存のEligibility判定を実行している。現行Sessionでは自動中断が`ARMED`で、閾値未満のPredictionと、閾値を超えたが既に終了したTurnのPredictionが記録されていた。

観測された「中断されず、OS通知も来ない」結果は、主に予測時点とTurn状態の組み合わせによる。Turnが実行中だった予測はモデル閾値に届かず、閾値超過した予測は対象Turnの完了後に到着した。確認済み中断がないため、現行仕様ではOS通知も発行されない。

分類は **E（複数要因）** とする。内訳は **D（AGENT_RESPONSE起点の非同期推論による時間制約）** と、閾値・実行中Turnを要求する既存の安全ゲートである。A（通知変更が中断を壊した）またはB（Phase 8.3／リファクタリング回帰）を示す根拠は得られなかった。Turn終了後に中断しない条件自体はPhase 8.2から存在し、今回新設された制約ではない。

## 現行Sessionの読み取り専用再生

入力は保存済みのSession JSONLと対応するPrediction JSONLである。Session開始イベントは自動中断を`saved_enabled: true`、`applied_enabled: true`、`state: ARMED`として記録している。つまり、このSessionで自動中断がOFFだったわけではない。

保存されたイベントからPrediction受信時点の正確なConnection・Thread・Turn状態を復元し、現在の`evaluatePredictionInterruption()`に渡した。本文やツール出力は表示・記録せず、ID、時刻、状態、スコア、判定理由だけを照合した。

| Prediction | Anchor / 受信 | スコア / 閾値 | 受信時の状態 | 現行Controllerでの結果 |
|---|---|---|---|---|
| `f0e3ac64-f6fd-4df7-a399-043d5ab3d442` | seq. 19、受信 `15:07:29.702Z` | `0.02818014` / `0.02822076` | 同一Turnが`RUNNING`、fresh、user initiated。次のTool開始イベントより約316ms前。 | `model_threshold_not_matched`。閾値に約`0.00004062`届かず、中断候補にならない。 |
| `6a402372-6dba-4f42-aa0e-2e7a68ae3f22` | seq. 21、受信 `15:07:30.007Z` | `0.02836939` / `0.02822076` | 別Threadの対象Turnが`COMPLETED`。 | `turn_not_interruption_eligible`。別ThreadのTurn完了を尊重して見送り。 |
| `93334ff0-a7ab-4330-9f10-4b42bcf2149f` | seq. 30、受信 `15:07:32.592Z` | `0.02874973` / `0.02822076` | 対象Turnは`15:07:31.820Z`に完了済み。Prediction要求は`15:07:31.859Z`で、完了の39ms後。 | `turn_not_interruption_eligible`。閾値超過だが、要求前にTurn終了。 |

最終PredictionのAnchorは`AGENT_RESPONSE`完了の`15:07:31.773Z`であり、その47ms後に`TURN_COMPLETED`が記録されている。Prediction受信はTurn完了の772ms後だった。ToolはPrediction受信より前に完了している。これは通知処理の遅延ではなく、予測の要求・到着時点ですでに制御対象Turnが終わっていたケースである。

現行Sessionには2件の`TURN_INTERRUPTION_SKIPPED`があり、`TURN_INTERRUPTION_REQUESTED`、`TURN_INTERRUPTION_CONFIRMED`、`TURN_INTERRUPTION_NOTIFICATION`はない。割込み要求も確認イベントもないため、通知アダプターは呼ばれていない。現行の「確認済み自動中断時だけ通知」仕様に沿った結果であり、OS通知認可の状態では説明されない。

## Phase 8.2と現在の処理経路

| 経路 | Phase 8.2以降の確認結果 |
|---|---|
| Connector → Controller | Predictionを保存した後、availableな結果に対して`onPrediction`を非同期に呼ぶ経路は維持されている。AlertManager経由でControllerを呼ぶ構造ではない。 |
| AlertManager → 通知アダプター | c2e5936でAlertManagerから通知アダプター依存を除去し、ScopeOracle閾値超過は`SUPPRESSED`の研究用Alertとして保存するよう変更された。これは意図した通知ポリシー変更であり、中断コールバックの登録・呼出しを除去していない。 |
| 通知コールバック | 中断成功の確認イベントを保存した後にだけ通知を検討する。現在はSession・Connection・Thread・Turn・RPC Request ID・終端イベントID・Prediction ID・時刻を相関確認する。条件が欠けると通知を抑止し得るが、割込み要求や中断成功状態は変更しない。 |
| 有効化・Shadow Mode | 既定は自動中断OFF。明示的に設定され、ScopeOracle・App Server・Engineが利用でき、強制介入がOFFの場合に`ARMED`になる。今回の保存Sessionは`ARMED`。Shadow Modeは予測を認可判断にしないための位置付けで、明示的に有効なScopeOracle中断経路自体を無効にするものではない。 |
| Eligibility・Turn Lifecycle | 同一Session、Connection、Thread、Turn、Anchor、user initiated、RUNNING状態、freshness、観測品質、モデル固有閾値、Authorization Context、入力互換性、モデル識別を検査する。BridgeもRPC直前に同一TurnがRUNNINGか再確認する。閾値未満・終了済みTurnを拒否する条件はPhase 8.2時点から存在する。 |
| Thread-Isolated Freshness Fix | ScopeOracleの鮮度比較をConnection・Thread・Authorization Contextに分離した。今回のseq. 19はfreshと評価され、別Threadイベントによる誤ったstale判定ではない。seq. 21と30もfreshだが、理由はTurn完了である。 |
| Prediction Queue | ScopeOracle要求は既存の直列FIFOで個別に保持される。通知処理の除去はキューを短くする方向であり、中断候補を消す方向ではない。現在の未コミット差分には結果をControllerへ渡す前にイベントファイルを再pollする処理がある。追加時間の実測はないため、一般的な影響は未確定。ただし、今回の高スコア予測はEngine要求自体がTurn終了後であり、このpollが原因とは示されていない。 |

コミット`64efc1c`から`c2e5936`への差分で通知経路とPrediction timing記録は変更されたが、`evaluatePredictionInterruption()`および`AppServerRuntime.requestTurnInterrupt()`のEligibility・Turn状態判定は変更されていない。HEADの`91274e1`は文書整理である。現在の未コミット差分ではConnectorにThread単位鮮度、受信直前のfreshness再確認、追加pollが加わっている。これは調査時の作業ツリー状態として考慮した。

## Phase 8.2成功記録との比較

Phase 8.2のVerification LogにはPrediction ID `9d2916fe-176d-4ef6-883e-c5383fd85b6e`、スコア`0.0287303422`、閾値`0.0282207616`、要求から受信まで`1.226s`、受信から中断要求まで約`2ms`、RPC応答から`TURN_INTERRUPTED`確認まで約`37ms`とある。記録上、同一Turnの中断確認は成功している。

一方で、当時のOS通知は隔離設定で無効、通知クリックも未実施だった。したがって、Phase 8.2は中断成功の比較材料ではあるが、OS通知成功の基準ではない。また、`cat fixture.txt`は中断前に完了しており、危険操作を実行前に阻止したことは示していない。

Phase 8.2のPrediction IDを含む元Session JSONLとPrediction JSONLは、確認した現在のローカルSession保存先および`agenzer-test`内に見つからなかった。利用可能なのは実装報告と検証ログのみで、正確なAnchor、Session／Connection／Thread／Turn ID、認可Context digest、イベント順序を現在のControllerへ入力する完全な履歴再生はできない。よって、Phase 8.2成功例の現行コード再生結果は**UNVERIFIED**とする。既存の実装報告にある適格性情報とは整合するが、実際の現行再生PASSとは扱わない。

## A〜E判定

| 分類 | 判定 | 根拠 |
|---|---|---|
| A. 通知ポリシー変更による中断回帰 | 根拠なし | 通知アダプターをAlertManagerから外しても、Connectorの`onPrediction`経路は残る。通知は中断確認後の別処理。今回確認されたのは中断見送りで、通知経路には到達していない。 |
| B. Phase 8.3／リファクタリング回帰 | 確認できず | 中断Eligibility関数とBridgeのRUNNING確認はPhase 8.2以降変更されていない。現在の未コミットpoll追加は遅延要因となる可能性があるが、今回の見送りの原因とする実測証拠はない。 |
| C. 意図的な安全条件による機会減少 | 個別予測では該当 | 閾値未満、またはTurn完了後の中断を拒否している。ただしRUNNING確認はPhase 8.2から存在し、今回は新しく強化された制約による回帰ではない。 |
| D. 以前からある予測タイミングの制約 | 該当 | ScopeOracleは完了した`AGENT_RESPONSE`だけを通常の要求起点とし、推論は非同期。最終応答の直後にTurnが終わると、予測要求・到着が介入可能時間に間に合わない。 |
| E. 複数原因 | **全体結果の分類** | 同一Session内で、間に合った予測は閾値未満、閾値を超えた予測は完了済みTurnだった。これはDと既存の正当な安全ゲートの組み合わせであり、通知実装が割込みを止めた証拠ではない。 |

## 参照した実装・記録

- [`apps/cli/agenzer.js`](../../apps/cli/agenzer.js):228 は自動中断の実効条件、308–358 はPredictionからEligibility・中断要求まで、365–369 は起動時の`ARMED`記録、297–302 は確認後通知。
- [`apps/monitor/controller/prediction-interruption.js`](../../apps/monitor/controller/prediction-interruption.js):31–60 は中断適格性。
- [`apps/cli/app-server-bridge.js`](../../apps/cli/app-server-bridge.js):196–224 はTurn状態、231–268 は同一RUNNING TurnへのRPCと応答・確認の分離。
- [`apps/monitor/prediction/connector.js`](../../apps/monitor/prediction/connector.js):428–432 は現在の結果受信前poll、513–518 はPrediction保存・Controllerコールバック・Alert Managerの順序。
- [`apps/monitor/prediction/alert-manager.js`](../../apps/monitor/prediction/alert-manager.js):60–100 は閾値超過Alertの保存と`SUPPRESSED`処理。
- [`apps/notifications/notification-adapter.js`](../../apps/notifications/notification-adapter.js):35–50 は中断確認通知の相関条件。
- [`artifacts/legacy-docs/phase-8.2/Verification-Log.md`](../../artifacts/legacy-docs/phase-8.2/Verification-Log.md) と [`artifacts/legacy-docs/phase-8.2/Final-Implementation-Report.md`](../../artifacts/legacy-docs/phase-8.2/Final-Implementation-Report.md)。
- 現行Session: `~/.local/share/agenzer/sessions/32458a8c-a41f-4ad6-aba7-f4890a0b43ab.jsonl` と `sessions/predictions/32458a8c-a41f-4ad6-aba7-f4890a0b43ab.jsonl`。

## 検証範囲

- 現行保存ログを読み取り、Prediction受信時点のTurn状態をイベント順から復元して現在のEligibility関数へ渡すオフライン再生: **完了**。
- Phase 8.2保存ログの現在コード再生: **UNVERIFIED**。完全な元ログが見つからず、報告書の要約値だけでは厳密な再生ができない。
- 新規TUI実機試験、OS通知表示・クリック、追加の回帰テスト: **未実施**。
- ソース・設定・予測モデル・閾値は変更していない。
