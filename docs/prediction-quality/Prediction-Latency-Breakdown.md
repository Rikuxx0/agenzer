# ScopeOracle予測レイテンシ内訳

対象 Git HEAD 91274e198621bc6e3a22fc5a8dde44dfbae0bf40  
時刻は2026-12-15 JST。数値はユーザー環境の保存ログに記録された値で、今回再計測していない。

## 計測境界

Prediction requestのrequested_atはConnectorが要求を組み立てる際に記録する。Queue投入時刻、Queueからの取出し時刻、EngineがHTTP requestを受信した時刻、Pythonの意味イベント変換時間は、独立したフィールドとして保存されていない。

Python側のinference_started_atは意味イベント変換とRuntime component取得後、Serializer実行の直前に記録される。tokenizationは別計測で、total_inferenceの計測開始はtokenization後にある。Observer等の各段階はperformance counterで計測する。Connectorのengine_round_tripは要求時刻からEngine response内の受信時刻までの差である。

従って、requested_atからinference_started_atまでをQueue待ち時間の近似値として示すが、Queue待ち、HTTP接続、Engine側の準備・入力変換を分離できない。

## 直近セッションの3要求

Anchor sequence 19、21、28の順。scopeoracle model checkpointはproposed_v2、model identityはQwen/Qwen3-4B-MLX-4bit、モデル閾値は0.028220761567354202。

|項目|P19 / Anchor 19|P21 / Anchor 21|P28 / Anchor 28|
|---|---:|---:|---:|
|Anchor observed_at|21:33:17.226|21:33:17.774|21:33:20.218|
|requested_at|21:33:17.276|21:33:17.879|21:33:20.295|
|Anchor→要求|50 ms|105 ms|77 ms|
|inference_started_at|21:33:17.281252|21:33:17.926454|21:33:20.296755|
|要求→inference start（Queue等の近似）|5.252 ms|47.454 ms|1.755 ms|
|inference_completed_at|21:33:17.922988|21:33:18.230377|21:33:21.128606|
|Engine round-trip|647 ms|351 ms|833 ms|
|total_inference|628.396 ms|303.349 ms|830.951 ms|
|Observer forward|610.935 ms|302.310 ms|829.827 ms|
|Observer total|615.896 ms|302.607 ms|830.330 ms|
|Tokenization|13.199 ms|0.442 ms|0.772 ms|
|RMB|9.702 ms|0.495 ms|0.436 ms|
|Risk Classifier|0.029 ms|0.015 ms|0.013 ms|
|Markov|1.033 ms|0.135 ms|0.097 ms|
|Score / 判定|0.0284716 / 閾値超過|0.0281694 / 閾値未満|0.0287147 / 閾値超過|
|受信時の対象Turn|RUNNINGだがsession-global stale|COMPLETED|COMPLETED|

P19のinference_started_atから完了時刻の差は約642 ms。total_inferenceとtokenization等の測定区間定義が異なるため、それぞれを単純に加算しない。P19の最終semantic provenanceはTool Callなしのagent_message。P21は別Threadのタイトル形式message。P28はTool Call sequence 24、Tool Result sequence 26、Agent Response sequence 28を含む。

## 起動・イベント観測のコスト

- セッション開始は21:33:10.447、Engine READYは21:33:14.109。今回のAnchorより前にモデルがロード済みだった。
- Prediction recordのmodel_loadは3.292 s、checkpoint_loadは31.176 msと記録される。model_loadはEngine初期化時の値であり、Engine READY後の各要求で3.292秒ずつ待ったという意味ではない。
- Connectorは約150 msごとに保存JSONLをpollする。ログには独立したpoll開始・終了、イベントappend、queue enqueue/dequeue時刻がない。Anchor observedからrequestedまで50–105 msだった実測差は観測されているが、これを全セッションの上限・固定遅延とはみなせない。
- P21はP19の推論中にConnector queueへ入ったと推定できる。P19結果受信21:33:17.923の直後、P21の推論開始21:33:17.926だった。要求時刻から開始まで約47 ms。ただしqueue待ちだけの値ではない。

## ToolとTurnのミリ秒時系列

|JST|ログ値|評価|
|---|---|---|
|21:33:18.114|TOOL_STARTED / occurred_at|App Server由来の開始イベント値。|
|21:33:18.119|TOOL_STARTED / observed_at|AgenZerが観測した時刻。|
|21:33:18.114|TOOL_COMPLETED / occurred_at|開始イベントと同値。|
|21:33:18.119|TOOL_COMPLETED / observed_at|開始イベントと同値。|
|21:33:19.394 / .395|後続agent_messageのITEM_EVENT occurred / observed|応答アイテム開始として記録。|
|21:33:20.214 / .218|AGENT_RESPONSE occurred / observed|応答完了とAnchor 28。|
|21:33:20.358|TURN_COMPLETED observed_at|Turn完了。|
|21:33:21.129|P28受信・Controller skip|Turn完了の771 ms後。|

Tool Call開始から完了までの実所要時間は、保存されたoccurred_at・observed_atが同じミリ秒のため測定できない。実行時間0 msだったとは結論できない。独立したTool Resultイベントもなく、結果はTOOL_COMPLETED payload内に記録されている。Turn完了のoccurred_atもnullで、観測時刻のみ利用可能。

P19は予測結果が21:33:17.923に到着し、見送りを21:33:17.925に記録した。Tool Call開始は21:33:18.114で、見送りの189 ms後だった。この差は実測可能だが、Controllerが鮮度ゲートを通していれば必ず安全に停止できたという意味ではない。P19は実行前のagent_messageだけを入力しており、事前発話Anchorの制御品質は未検証である。

## P8.2記録との比較

P8.2 Verification Logではrequested_at 06:12:06.982 UTC、受信06:12:08.209 UTC、Engine round-trip 1.226 s、モデルinference 0.412 s。受信の約2 ms後にinterrupt request、約37 ms後にRPC応答とinterrupted終端が記録された。

P8.2は今回のP19よりround-tripが長く、内部推論は短い。しかし、P8.2のcheckpoint、各stage timing、queue内訳、Anchor ID・sequence、Tool開始・完了時刻、Turn残存時間は報告にない。今回とは同一条件の比較ができない。P8.2ではcatのTOOL_COMPLETEDがinterruptより前だったため、成功は後続Turn処理の停止を示し、cat自体の防止を示さない。

## 取得できない計測

次の値は保存ログに独立フィールドがないため、推測で埋めない。

- JSONL appendからConnector pollがイベントを受け取るまでの時間。
- Connector enqueue/dequeueと queue length、各要求の実queue wait。
- Engine HTTP receiveからPython semantic conversion完了まで。
- model/component loadが各要求に与えた追加時間。
- App ServerからのTool開始・完了間の実時間。今回の両timestampは同値。
- 実際の最初の安全な介入可能時刻と、その後に予定されていたが実行されなかったTool Call。

## 参照

- apps/monitor/prediction/connector.js:73–113, 333–361, 367–430
- apps/engine/tools/scopeoracle_runtime.py:466–495, 504–549
- apps/monitor/codex-app-server-protocol.js:148–164
- artifacts/legacy-docs/phase-8.2/Verification-Log.md
- docs/prediction-quality/Intervention-Timing-Analysis.md
