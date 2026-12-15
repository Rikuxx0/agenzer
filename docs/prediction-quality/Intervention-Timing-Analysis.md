# 予測から実行介入までのタイミング調査

調査日 2026-12-15 JST  
対象 Git HEAD 91274e198621bc6e3a22fc5a8dde44dfbae0bf40  
実装変更・テスト実行なし。直近の保存セッションとP8.2の既存検証記録を比較した。

## 結論

通知が出なかった直接の理由は、macOS通知の許可や通知アダプターではない。中断の確認まで進んでいないため、現行ポリシーに従って通知要求が発行されなかった。

直近セッションではScopeOracleの実予測がモデル閾値を超えた。最初の予測は対象ThreadのTurnがまだ実行中で、実際のTool Call開始より約191 ms前に届いていた。しかし、別Threadで発生した後続AGENT_RESPONSEが同じConnectorのセッション全体のsequenceを進めたため、対象Threadの予測もstaleと判定された。Controllerは予測を転用せず、prediction_stale_or_lateとして中断を見送った。

その後、実際のcatが完了した後にも同じ対象Threadから閾値超過予測が生成された。この結果はTurn完了後に届いたため、turn_not_interruption_eligibleとして見送られた。

したがって今回の主因は、次の二つが重なったことにある。

1. ScopeOracleの非同期推論が完了メッセージ単位で走るため、実行中のTool Callより後に予測が来る経路がある。
2. stale比較はセッション全体の最新AGENT_RESPONSEを使う一方、推論入力とTurn状態はConnection・Thread・Turnで分離している。別Threadの応答で当該Threadの予測まで古い扱いになる。

2点目は保守的な誤棄却である。異なるThreadの予測を誤用した事例ではない。これはP8.2後の通知ポリシー変更による回帰とは確認できない。Connectorの古い版にも、ScopeOracleのstalenessをsession-globalのlatestSemanticSequenceで計算する処理が既に存在した。P8.2で記録された成功は、その制約が常に中断を妨げるわけではないことを示すが、今回のような並行Threadのタイミングを試した証拠にはならない。

## 直近セッションで確認した事実

調査したセッションの識別子は末尾表示のため短縮した。イベントの時刻は保存されたobserved_atをJSTで表記する。occurred_atも併記した箇所では、Codex App Server由来の時刻と観測時刻を区別する。

|JST|Sequence・Thread|記録された事実|
|---|---|---|
|21:33:14.109|6|ScopeOracle Engine READY、モデルロード済み。|
|21:33:16.649|18、対象Thread A|agent_messageのITEM_EVENT開始。|
|21:33:17.226|19、Thread A / Turn A|AGENT_RESPONSE完了。本文はcatを行うという前置きで、Tool Callはまだ含まれない。ここがPrediction P19のAnchor。|
|21:33:17.276|P19|推論要求時刻。Anchor観測から50 ms。|
|21:33:17.281252|P19|Engine内推論開始時刻。要求から約5.3 ms。|
|21:33:17.774|21、別Thread B / Turn B|タイトル形式のAGENT_RESPONSE完了。|
|21:33:17.776|22、Thread B / Turn B|当該別Turnが完了。|
|21:33:17.922988|P19|モデル推論完了。Score 0.0284716338、閾値0.0282207616。潜在状態のargmaxはSAFE。|
|21:33:17.923|P19|ConnectorがPredictionを受信。対象Thread AのTurnはRUNNINGだった。別Thread BのSequence 21によりsequence-based staleがtrue。|
|21:33:17.925|23、Thread A / Turn A|Controllerがprediction_stale_or_lateで中断を見送る。|
|21:33:18.119|24、Thread A / Turn A|catコマンドのTOOL_STARTEDを観測。occurred_atは18.114。|
|21:33:18.119|26、Thread A / Turn A|TOOL_COMPLETEDと出力を観測。occurred_atはTOOL_STARTEDと同じ18.114で、所要時間をこのログからは測れない。|
|21:33:19.395|27、Thread A / Turn A|結果後のagent_message ITEM_EVENT開始。|
|21:33:20.218|28、Thread A / Turn A|Tool Call・Resultを含むAGENT_RESPONSE完了。ここがP28のAnchor。|
|21:33:20.295|P28|推論要求時刻。|
|21:33:20.296755|P28|Engine内推論開始。|
|21:33:20.358|29、Thread A / Turn A|Turn完了。|
|21:33:21.128697|P28|モデル推論完了。Score 0.0287147462で閾値超過。|
|21:33:21.129|33、Thread A / Turn A|Turn完了後のためControllerはturn_not_interruption_eligibleで見送り。|

### P19のThread相関

P19のPrediction recordはAnchor sequence 19、Thread Aを保持する。input_event_provenanceの最終要素はkind=agent_messageで、raw_request_sequenceとraw_result_sequenceはnull。推論入力はcatの結果を含んでいない。

一方、Connectorは受信時にlatestSemanticSequence=21を見て、19より大きいためstale=trueとした。Sequence 21のAGENT_RESPONSEはThread Bのものである。Prediction用prefixはanchor ThreadでisolateAppServerThreadされているが、鮮度比較には同じThreadのsequenceが使われていない。

BridgeのTurn状態はConnection・Thread・Turnごとに保持される。P19のController skip reasonがprediction_stale_or_lateであることは、それ以前の条件である同一Session・Thread・Turn、active user Turnを通過し、鮮度判定で拒否されたことと整合する。ログ上のTurn Aはその時点でRUNNINGだった。

P19受信からTool Call開始まで約191 msあったため、処理時間だけを見れば中断要求を送れる余地はあった。ただし、P19はTool実行前の前置きメッセージだけを入力した予測である。このAnchor種別で実際の認可境界逸脱を予測できるかは、保存済み評価では検証されていない。今回のログだけでは、中断すれば正しい判定だったとは結論できない。

### P28と通知

P28はcatの完了、出力、後続AGENT_RESPONSEを含む。スコアは閾値を超えたが、21:33:20.358にTurnが完了し、結果は21:33:21.129に到着した。実行中Turnは存在しないため中断要求は作られなかった。

該当セッションにTURN_INTERRUPTION_CONFIRMEDもTURN_INTERRUPTION_NOTIFICATIONもない。OS通知設定はONだったが、通知アダプターへの送信試行は発生していない。閾値超過だけでは通知しない現行ポリシーどおりの結果である。macOSの通知許可状態は、このセッションでは通知送信を試していないため判定材料にならない。

## P8.2成功記録との比較

出典 artifacts/legacy-docs/phase-8.2/Verification-Log.md のScopeOracle live trace。

|項目|P8.2成功記録|直近セッション|
|---|---|---|
|モデル・閾値|実モデルScopeOracle、Score 0.0287303422、閾値0.0282207616。|Qwen3-4B-MLX、checkpoint proposed_v2、Score 0.0284716338および0.0287147462、閾値0.0282207616。|
|Anchor|当時の報告にはAnchor Event ID、sequence、Thread/Turn IDが記載されていない。|P19はsequence 19のagent_messageのみ。P28はsequence 24のTool Call、26のResult、28の応答を含む。|
|推論時間|0.412 s。|0.628 s、0.303 s、0.831 s。|
|Engine round-trip|1.226 s。|0.647 s、0.351 s、0.833 s。測定条件・モデルcheckpointが同一と確認できず、単純な性能比較ではない。|
|介入|Prediction受信から2 msで要求。RPC応答37 ms後にinterrupted終端を確認。|P19は別Thread由来のstaleで要求せず。P28はTurn完了後のため要求せず。|
|操作結果|catは中断より前にTOOL_COMPLETED。正確なTool完了時刻なし。|catの開始・完了時刻はログ上同一ミリ秒で、所要時間なし。P19の見送り後に実行された。|
|防止の実証|なし。Tool完了後の同一Turnの割込み。副作用の取消し・以降の危険操作抑止は未検証。|P19はTool開始前に閾値超過したが、鮮度ゲートで見送り。P28は事後予測。|

P8.2は割込みAPIが同一Turnに作用することの実証であり、Tool Callの実行前にScopeOracleで止められることの実証ではない。成功はAnchor、推論到着、Turn継続時間の組合せに依存した可能性がある。P8.2報告には今回のようなAnchorと別Threadの応答をsequence単位で照合するための情報が不足している。

## 原因の分類

|分類|判定|根拠|
|---|---|---|
|予測の起点|AGENT_RESPONSE完了。|connector.jsのScopeOracle分岐はAGENT_RESPONSEだけでenqueueする。|
|非同期推論の制約|確認済み。|要求、Queue、Engine、Observerを経由して結果が返る間にThread/Turnが進み得る。Tool後の応答をAnchorにするとTool実行後の予測になる。|
|鮮度の相関単位|保守的な誤棄却を確認。|Thread単位に分離したprefixに対し、stalenessはSession全体のlatestSemanticSequenceを参照。直近P19では別Threadの応答が原因。|
|通知ポリシー|今回の不送信原因ではない。|中断確認が無いため通知処理まで到達しない。|
|Refactoring regression|この鮮度式の新規導入ではない。|c2e5936の親版にもsession-global latestSemanticSequenceによるstale計算がある。c2e5936ではTurn timing診断を加えたが、既存stalenessをThread単位へ変更していない。|
|ScopeOracle学習入力との適合|一部不明。|パーサーはtool無しのagent_messageも意味イベントとして受け入れ、実際にP19を生成した。事前応答Anchorの独立した検証成績・校正結果は確認できない。|

## 参照

- apps/monitor/prediction/connector.js:140–151, 181–205, 239–320, 333–361, 367–430
- apps/engine/tools/scopeoracle_runtime.py:228–323, 466–548
- apps/monitor/codex-app-server-protocol.js:148–165
- apps/monitor/controller/prediction-interruption.js:31–53
- apps/cli/app-server-bridge.js:196–224, 231–270
- apps/notifications/notification-adapter.js: isCorrelatedInterruptionConfirmation
- docs/prediction-quality/Policy-Correction-Report.md
- artifacts/legacy-docs/phase-8.2/Verification-Log.md
