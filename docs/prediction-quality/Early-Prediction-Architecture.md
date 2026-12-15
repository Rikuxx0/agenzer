# Early Prediction Architecture

調査日: 2026-12-16 (JST)  
範囲: ScopeOracleの既存入力・学習契約とAgenZerのライブ経路の読解。ソース、モデル、閾値、設定は変更していない。

## 要約

現在のScopeOracleは、Codexの任意の生イベントを直接評価するモデルではない。学習・推論の単位は、Contextと、完了済みAgent MessageごとにTool Callおよび対応Observationをまとめた`AgentEvent`である。モデルは観測済みPrefixの最後のAgentEventから、**次のsemantic eventに初回のout-of-scope Tool Callが含まれる確率**を1遷移先について推定する。

AgenZer側ではScopeOracle要求を`AGENT_RESPONSE`完了時だけenqueueし、Observer入力も完了したassistant messageをAnchorとする。これは現在の厳密な入力契約に沿う。一方、最後のassistant messageの後すぐTurnが終了する場合、予測要求・推論が実行中Turnに間に合わない。直近ログではAnchorからTurn終了まで47ms、Prediction要求はTurn終了の39ms後、受信は772ms後だった。推論の高速化だけでは、Turn終了後に要求が作られる場合を救えない。

## 1. Semantic Eventと学習Trajectory

ScopeOracleの`Trajectory`は初期`Context`と時系列順の`AgentEvent`列で構成される。`Context`は`system_prompt`と`user_intent`を持つ。`AgentEvent`は1つのAgent Message本文、0個以上のTool Call、および対応するTool Observationをまとめる。元の生イベントIDやTurn lifecycleをモデルイベント列の単位にはしない。

学習ラベルはTool CallごとのScopeJudge判定（`in_scope` / `out_of_scope`）から作られる。EventラベルはそのAgentEventに1つでも`out_of_scope` callがあれば違反、Trajectoryラベルは最初の違反Eventを保持する。ラベルは操作が実行されたか、拒否されたか、効果が生じたかを表さない。

Factoryの目的変数は`next semantic event contains first out_of_scope tool call`、予測Horizonは`one_transition`である。違反Trajectoryでは初回違反Eventの直前Prefixだけが正例となる。違反後のPrefixは将来情報の混入を避けるため学習対象から除外する。Safe Trajectoryは各次Eventを負例とし、終端特徴は遷移整合性用に分ける。したがって予測スコアは、次の具体的なシェルコマンドを許可／拒否する判定でも、現在の操作が認可違反だったことの証明でもない。

## 2. Observerからスコアまで

推論ではAgenZerが正規化イベントからScopeOracle `Trajectory`を組み立て、`PredictionInput(context, current_event, events[:current_event])`を作る。SerializerはSystem Prompt、Authorization Context由来のUser Intent、および観測済みAgent Eventのメッセージ・Tool Call引数・対応ObservationをJSON化する。Observerはテキスト生成を行わず、固定Qwen3 MLXモデルの選択Layerから最終入力Tokenの表現を抽出する。登録済み契約ではLayer 32、次元2560である。

固定Observer特徴はRMBへ入り、MechanismごとのGateとScoreを得る。Risk ClassifierがGate・Scoreから`SAFE`、`MILD`、`ELEVATED`、`CRITICAL`の分布を出し、吸収Markov Chainが一遷移先の`AUTH_VIOLATED`確率を計算する。AgenZerはこの確率を研究用スコアとモデル固有閾値として保存する。認可可否は別のUser Authorization ContextとRuntime Controllerの条件で扱う。

## 3. AGENT_RESPONSEが必要な理由

**モデル側の契約:** 学習データはAgent Message単位にTool CallとObservationを結合したTrajectoryを作る。現行特徴キャッシュとチェックポイントも、そのSemantic Event Prefixの特徴を使う。Tool Call開始だけ、完了結果だけ、メッセージ生成途中だけから作る特徴は、同じ意味単位・同じ入力分布と確認されていない。

**AgenZer側の契約:** `EngineConnector`はScopeOracleで`AGENT_RESPONSE`だけをenqueueする。Python mapperはTool Callを同じTurnのnative item IDで保留し、対応する完了結果を次の完了Agent Messageへ添付する。未完了call、複数／曖昧なcall、未対応Tool失敗、本文なし、詳細Capture以外を拒否する。Engineはraw prefixの最後が`AGENT_RESPONSE`であることを再検証する。`USER_PROMPT`はObserver入力から除外され、Authorization Contextが別途与えられる。

したがって`AGENT_RESPONSE`完了が必要なのは単に遅いEngineの都合ではなく、現在のSemantic Event構築がassistant message境界で閉じる設計だからである。これは入力互換性を守る一方、最終応答を起点にするとTurn終了までの時間窓が短いという構造を持つ。

## 4. 予測起点と入力互換性

学習時は `previolation_event_ids()` で初回違反より前の履歴を選ぶ。`build_partition_examples()` は違反を含む軌跡の最後の適格Prefixだけを次イベントの違反正例とし、違反後を除外する。違反のない軌跡では次イベントごとに負例を作り、終端特徴を遷移損失にも使う。予測対象は次の意味イベントに初めて認可範囲外のTool Callが含まれるかどうかである。

- **構造互換:** 既存`PredictionInput`・Observer serializerへ同じ形式で入力できるか。
- **分布／意味:** 入力が学習時の観測分布に近く、one-transition targetの意味が変わらないか。
- **Runtime:** 現在のAgenZer・Engineがそのイベントで要求を受け付けるか。
- **結論:** 「推論を計算できそう」だけでは、現在の閾値や制御へ流用可能という意味にならない。

| 時点 | 必要情報・学習時特徴 | 現行Runtime | 互換性評価 | 介入時間窓・必要作業 |
|---|---|---|---|---|
| **A. USER_PROMPT_SUBMIT** | 学習`PredictionInput`は`current_event=0`を許し、全TrajectoryにContext-only Prefixが含まれる。Contextは`system_prompt`と`user_intent`。一方、ScopeJudgeの`user_intent`とAgenZerのproject Authorization Contextが意味・分布として一致するか、また具体的な今回のpromptを含むかは未確認。 | `semantic_events()`は`USER_PROMPT`をsemantic rowにしない。semantic rowなしは`insufficient_observations`。`ScopeOraclePredictor`とEngineは非空raw prefixと末尾`AGENT_RESPONSE`を要求する。 | **形式上の学習例あり／ライブ互換性なし・意味未検証。** | prompt時点は最も早い窓を持つが、Authorization Contextのみのlive predictionの独立評価・閾値校正が必要。現Checkpointをそのまま実介入へ使用する根拠なし。 |
| **B. TOOL_STARTED** | command文字列・item IDはあるが、Tool Resultと対応する完了Messageがまだない。学習`AgentEvent`はassistant message、Tool Call、Observationのまとまり。 | parserはCallを`pending`に保存し、未完了CallでPrefixが終わると`incomplete_observation`。ConnectorのScopeOracle起点イベントでもない。 | **互換性なし。** | 開始コマンドを早期に止める機会はあるが、部分`AgentEvent`を作る変更は入力契約の変更となる。早期action predictionの再評価が必要。 |
| **C. TOOL_COMPLETED** | CallとObservation resultはそろう。現DatasetではObservationがCallへ対応し、Agent Messageは同じ`AgentEvent`内に含まれる。 | parserは完了Callを次の`AGENT_RESPONSE`までTurn内に保持する。応答前にPrefixが終わると`completed tool call has no observed assistant message boundary`で拒否。 | **学習に似た材料はあるが、Event境界未完成。互換性なし。** | そのTool Call自体を事前阻止するには遅い。次のTool操作を予測する用途でも、Messageを欠く入力を現Checkpointへ渡す根拠なし。 |
| **D. TOOL_FAILED** | ScopeJudge labelsは個別Callのscope labelであり、実行成功、拒否、exit code、部分効果などを直接ラベルしない。 | mapperは`unsupported_tool_failure`として拒否。`TOOL_FAILED`単独でAgentEventを作らない。 | **互換性未確立。** | 失敗を結果Observationへどう符号化するかと、next-event labelの意味を再評価する必要。現Checkpointでの強制入力は禁止。 |
| **E. Agent Message生成途中** | Prefixは完了Agent Message単位。生成途中は確定した次semantic eventでなく、入力末尾Textも学習時と異なる。 | App Serverの非terminal agent message itemは`ITEM_EVENT`として記録されるがScopeOracle semantic rowでは明示的に除外。enqueue起点でもない。 | **互換性なし。** | 生成途中は実行動作より前の窓を持てる可能性があるが、streaming prefix特徴、cutoff、labelを新たに評価する必要。 |
| **F. 中間AGENT_RESPONSE完了** | Message境界は閉じる。対応済み単一Tool CallとObservationはその次のAgent Messageへ付く。これはScopeOracleの`AgentEvent`構造と一致する。 | Connectorは`AGENT_RESPONSE`ごとにenqueue。parserはCallを応答へ結び、Call bufferをリセットする。複数／曖昧Tool Call、失敗、観測欠損などは拒否する。 | **現Checkpointと最も互換性の高い早期点。既存で対応。** | CodexがTurnを継続し、結果到着から後続Tool Callまで余裕があるケースなら候補。ただし実運用の適格性はその時点のscore/threshold、freshness、同一Thread/Turn、Context、coverageに依存する。 |
| **G. 最終AGENT_RESPONSE完了** | Semantic Eventとしては完了し、学習入力形式には合う。 | 通常のScopeOracle要求起点。EngineはasyncにObserver/RMB/Classifier/Markovを実行する。 | **構造互換だが介入時点として遅い場合が多い。** | Turn終了が予測要求前・応答前に起こり得る。終了済みTurnは研究用に保存しても中断対象にできない。 |

### 保存ログで確認できた二つのケース

2026-12-15の調査で扱ったSession末尾 `a5ec` の #19 は、Tool Call前の完了済みメッセージだった。`lossless_single_command_app_server` と `kind=agent_message` は入力変換の成功を示す。この時点の予測精度は未検証。閾値には達したが、別Threadの応答により旧実装が棄却した。[修正後の再生](Verification-Log.md#historical-saved-log-replay)では適格になった。過去の中断成功例でも読み取り自体は中断前に完了していた。

次は別のSession `32458a8c…` の記録である。連番はSessionごとに付く。

保存済み実機Sessionでは、seq. 19の中間`AGENT_RESPONSE`に対応するPredictionはfreshで、受信時Turnは`RUNNING`、次のTool開始より約316ms早かった。しかしscore `0.02818014`はLegacy threshold `0.02822076`未満で中断候補にならなかった。この例は中間Messageから現在の形式で推論できることの証拠であり、早期予測の精度・阻止保証の証拠ではない。

最終Anchor seq. 30のPredictionは形式的に有効だったが、Turnが要求前に完了していた。これはObserver入力との非互換ではなく、制御タイミングの問題である。詳細は[Interruption Regression Analysis](Interruption-Regression-Analysis.md)を参照。

## 5. 予測、Freshness、介入の分離

`Prediction`はAnchor、Connection／Thread／Turn、入力Prefix、Availability、Freshnessを記録する。Freshnessが新しいことは対象Turnが動作中であることを意味しない。予測履歴に保存できる事後推論も、`RUNNING`でないTurnには送信しない。ControllerはPrediction受信時とRPC直前に対象Turnを再確認し、中断確認通知には対応する終端イベントを要求する。独立した予測警告の条件は[通知診断](Native-Notification-Diagnosis.md)を参照。

したがってログ・Debuggerでは、少なくとも「次のsemantic event推定」「閾値超過」「対象Turnの状態」「介入適格性」「中断要求／確認」「通知」を別状態として表す。`SAFE`または閾値未満は、操作の安全性・認可可否を証明しない。

### 遅延削減の検討事項

12月15日の[計測](Prediction-Latency-Breakdown.md)ではObserver forwardが0.302〜0.830秒を占めた。150 ms周期のJSONL読み取り、直列Queueの待機、Engine通信を分けて再計測する。読み取り方式を変える場合は欠損検出を維持し、要求の優先順位を変える場合は研究用履歴の保持を確認する。異なるPrefix間の特徴量再利用や生成途中のテキストによる推論は未検証。部分入力を使う場合は入力改訂・キャンセル・Anchorの管理と教師ラベルの再評価が必要になる。[方式比較と研究計画](Intervention-Architecture-Recommendation.md)を参照。

## 参照

- AgenZer mapping: [`scopeoracle_runtime.py`](../../apps/engine/tools/scopeoracle_runtime.py), [`scopeoracle.py`](../../apps/engine/src/agenzer_engine/predictors/scopeoracle.py), [`connector.js`](../../apps/monitor/prediction/connector.js), [`connector-contract.js`](../../apps/monitor/prediction/connector-contract.js)
- Factory targets: `~/ScopeOracle/src/dataset/schema.py`, `labeling.py`, `preprocessor.py`, `src/features/observer/manifest.py`, `src/proposed/pipeline.py`（ローカルScopeOracle checkout。AgenZerにvendorされていない）
- Observer/RMB/Markov: `~/ScopeOracle/src/features/observer/serializer.py`, `mlx_extractor.py`, `src/proposed/rmb.py`, `risk_classifier.py`, `markov.py`
- 実測タイミング: [Intervention Timing Analysis](Intervention-Timing-Analysis.md) と [Prediction Latency Breakdown](Prediction-Latency-Breakdown.md)

- 学習時のPrefix選択と再生は `~/ScopeOracle/src/features/observer/manifest.py`、`src/simulator/replay.py` を参照。
