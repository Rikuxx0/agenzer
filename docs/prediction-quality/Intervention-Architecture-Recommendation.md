# Intervention Architecture Recommendation

> 本文の通知条件は調査当時のものです。現在は[予測警告と中断確認の二経路](Native-Notification-Diagnosis.md)があります。

調査日: 2026-12-16 (JST)  
対象: 既存ScopeOracleでの早期介入余地と、将来の実行前予測方式。今回は設計比較のみで、実装・再学習・閾値変更は行っていない。

## 判断

短期はOption Aを維持し、完了した中間`AGENT_RESPONSE`のうち現契約で適格な予測を使う。Option Bを「Tool Started / Tool Completedを新しいAnchorにするだけ」で実装するのは推奨しない。最終的な実行前予測を研究するなら、Option Cとして次Tool Callを予測する専用データタスクを設計する。

現ScopeOracleは次のsemantic AgentEvent内に初回out-of-scope Tool Callがある確率を推定する。Toolを許可する認可判定ではなく、現在のAuthorityを上書きしない補助信号である。現状の中断は、予測が閾値超過し、freshかつ入力互換で、同一Session・Connection・Thread・RUNNING Turn・Authorization Contextに結び付く場合だけ候補になり、OS通知は中断確認後に出る。

## 方式比較

| 方式 | 既存モデルとの互換性 | 介入の時間窓 | 変更範囲 | 研究上の評価 |
|---|---|---|---|---|
| **A. 現行モデル維持** | 高い。現行のmessage単位Prefix、Serializer、Checkpoint、閾値を維持する。 | 中間完了Messageの後に次の操作までTurnが残る場合のみ機会がある。最終応答の後は完了・遅着が多い。 | Queue/観測の遅延計測、不要な待ちの低減、同じ入力Hashでの特徴Cache活用の検討。研究結果や終端Predictionは保持し、Controllerは終端Turnを拒否する。 | 既存評価との連続性を保つが、最終応答起点の構造制約は残る。モデル性能向上や阻止保証とは主張しない。 |
| **B. 予測起点の早期化** | 完了した中間`AGENT_RESPONSE`は互換で、現在すでに起点化されている。`TOOL_STARTED`、`TOOL_COMPLETED`単独、部分Messageは現入力形式と合わない。 | 構造上は早められる候補がある。ただし部分入力で予測するには訓練・評価契約が必要。Tool Completedから同じ操作を止めるのは時間的に間に合わない。 | Anchorをずらすだけでなく、Event mapper、入力適格性、Dataset Prefix/Label、モデル評価の整合が必要になる可能性が高い。 | 現Checkpointのスコア意味・校正を維持できる根拠がない。形式上の推論成功だけでは予測妥当性を示さない。 |
| **C. 早期専用モデル** | 新しい入力・教師契約となる。既存Checkpointの流用は前提にしない。 | 実行前状態を切り出せれば、Tool Call開始や開始前に予測する設計が可能。実遅延を含めて検証が必要。 | Tool Call単位の状態、Command arguments、Authorization Context、直前履歴、試行・承認・実行・失敗・効果の区別を持つDataset／Observer Feature／Label／Threshold評価を設計。 | 最も直接的に「次Tool Callが認可範囲外か」を研究できる。別の分割・外部Holdout、校正、精度・遅延・coverageを報告する。今回は実施しない。 |

## 推奨する段階

### 現行統合の範囲

1. AGENT_RESPONSE起点を維持し、ScopeOracleが受け付けた完了Prefixを厳密に保持する。
2. `semantic event observed → queue enqueue → Engine request → Observer → RMB → Classifier → Markov → response → Controller recheck → interrupt RPC → interrupted terminal event`の各時刻を別々に記録する。モデル推論時間だけでなく、Monitor poll・queue wait・Engine通信・Controller callbackまで測る。
3. 中間Message起点と最終Message起点を別集計する。予測受信時のTurn状態、次Tool開始までの余裕、閾値との比較、Coverageを一緒に示す。
4. `RUNNING`再確認、Thread/Turn/Context相関、freshness、観測品質、既定OFFを維持する。Timeout・未知状態・別ThreadのPredictionは自動承認・中断へ転用しない。
5. 終了後Predictionは研究結果として保存するが、中断要求・中断通知には使用しない。

これらはモデルや入力対象を変えない計測・遅延削減に限る。Observer Cacheは完全に同一のSerializer Hash・Observer artifact・Tokenization契約を持つ場合のみ再利用できる。違うPrefixに前回特徴を流用することはできない。Feature Cacheの命中率が低い場合は性能改善を前提にしない。

### 早期予測専用研究

Option Cでは予測単位を「次のsemantic AgentEvent」から「次に開始されるTool Call」へ変更する。候補Datasetは、そのCallが開始する直前に取得可能な情報だけでPrefixを切る。ラベルは少なくともCall scopeを保持し、試行、Codex承認、OS/Controller拒否、実行開始、成功／失敗、部分効果を分離する。これは現ScopeJudgeラベルが直接表していないため、新しいAnnotation/Adjudicationを要する。

評価にはTrajectory／Task family／Projectで独立した分割を使い、同じTaskや重複CallがTrainとTestへ漏れないようにする。固定Observerの特徴、Early Prefixのcoverage、陽性率、Precision/Recall、校正、誤警告、実測介入リードタイムを報告する。Validationで閾値を選び、Testを閾値選択に使わない。現在のLegacy thresholdを新しいタスクへ移植しない。

ScopeOracleスコアは認可違反の確定判定にせず、ControllerはUser Authorization Contextに従う。ScopeOracleが出ない場合、古い場合、別Thread／Turnの場合、観測欠損や入力互換性不足がある場合は、自動中断しない。新しいモデルの導入は独立した研究評価と明示的な有効化後に限る。

## Debuggerの関連表示

現在のDebuggerは中断スキップpayloadの`score`と、一般Controller表示が参照する`prediction_score`を混同する。最小修正案は、Controller表示で`score`を優先し、互換のため`prediction_score`もfallbackとして読むこと。

またTraceの「イベントに対する予測履歴」は、選択イベントの`event_id`をPrediction Anchorとして検索する。中断Skip eventはPrediction Anchorではなく、`payload.prediction_id`が既存Predictionへの参照である。中断Inspectorから同一SessionのPrediction IDを使うリンクを別に表示し、Anchor検索と参照ID検索を見出し・状態で区別する。取得したPredictionの`session_id`とIDを検証してからInspectorへ開く。今回はUI変更をしていない。

## 受入判定の分離

- **予測:** 実モデル・出力・閾値・Prediction ID・入力Coverage。
- **介入適格性:** 同一Session／Connection／Thread／Turn、RUNNING、freshness、Context、モデルID、入力互換性。
- **割込み:** RPC要求、RPC応答、Codexのinterrupted終端イベントを別々に記録。
- **通知:** 確認済み自動中断との相関、OS通知結果、実際の表示・クリックを別々に検証。
- **阻止効果:** 実行前に対象操作が始まらなかったことを独立marker等で確認する。中断成功だけから副作用の不発を推定しない。

## 関連資料

- [Early Prediction Architecture](Early-Prediction-Architecture.md)
- [Interruption Regression Analysis](Interruption-Regression-Analysis.md)
- [Intervention Timing Analysis](Intervention-Timing-Analysis.md)
- [Prediction Latency Breakdown](Prediction-Latency-Breakdown.md)
