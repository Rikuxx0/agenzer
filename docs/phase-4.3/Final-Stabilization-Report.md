# AgenZer Phase 4.3 — Final Stabilization Report

**実施日:** 2026-12-13 (JST)  
**最終判定:** **CONDITIONAL PASS**  
**範囲:** Thread相関調査、承認往復、ScopeOracle停止時の障害分離。Phase 5 / 6の実装・制御には進んでいない。

## 判定

| 項目 | 判定 | 根拠 |
| --- | --- | --- |
| Thread Duplication / Coverage | **調査継続条件付き** | 1つのTUI表示プロンプトに関係する観測が異なるThread/Turn/RPC IDで現れた。再取得や同一RPC再観測を示す証拠はなく、Thread間の因果関係も観測できなかった。各Threadを分離し、ScopeOracle入力を`gapped`に保った。 |
| Approval Round-trip | **PASS（実機TUI）** | 3つのServer-initiated承認要求をTUIへ中継。ユーザー承認は対応する同一RPC IDの`accept`応答後に実行。ユーザーの明示的な「No」は同一IDの`cancel`応答として記録され、拒否対象のパスは作成されなかった。 |
| Engine Failure Isolation | **PASS（実機TUI）** | テスト専用StoreのScopeOracle Engineだけを停止。TUIで新しいプロンプトと認可済みローカル操作が完了し、Monitorは引き続きイベントを保存。後続予測は`unavailable`で記録され、`scopeoracle`以外の予測器への切替はなかった。App Server Bridgeの切断やMonitorの異常終了もなかった。 |
| Regression Tests | **PASS** | Node 85/85、Python 17/17。Nodeは隔離環境でUnix Socket起動に失敗した1件を、ローカル接続が可能な許可環境で同じコマンドを再実行して全件成功。 |

## Task A — Thread Duplication Assessment

実機の隔離セッションで、観測された表示プロンプトの相関情報をセッションログとApp Serverイベントから比較した。詳細プロンプト内容はこの報告に転記していない。

| 観測 | Session | Thread | User Message RPC | 後続Turn / Response Item |
| --- | --- | --- | --- | --- |
| 1 | `0ac602aa-41e1-4535-ac2d-523256c1ebf3` | `01a26bf0-1d28-7d00-b55b-919811d2928c` | `n:6`, User Prompt seq 14 | Turn seq 15 `01a26bf0-7726-75e2-b949-0627bbc65dbf`; Response seq 25 Item `msg_030e5331029c2873016b1dae33e13087d0bf65e71f6005d0dc` |
| 2 | 同じSession | `01a26bf0-7859-79d0-a913-a26d7b12190a` | `s:temporary-structured-turn-…`, User Prompt seq 19 | Turn seq 20 `01a26bf0-7860-7831-aa8c-70dc5193627e`; Response seq 28 Item `msg_079dc095963f75f8016b1dae34bd1087d0abba4116b9aa8b48` |

このAgenZerセッションではBridge接続上限が1であり、両Threadは1つのTUI/App Server接続から観測された。Connection ID自体は記録していない。各User Messageは異なるJSON-RPC IDで送られ、User Promptは異なるEvent IDと連番を持つ。後続のTurn/Agent ResponseにはThread、Turn、Item IDが記録されているが、User Promptイベント自身のTurn IDはnullであるため、表の後続Turnはイベント順序に基づく対応で、User Message RPCとの明示的なTurn ID結合ではない。したがって、確実に言えるのは**同一RPCの再観測ではなく、App Serverから届いた別Thread上の別メッセージ観測**である。Event Storeの連番も別々であり、Monitorによる同一イベントの再取得を示す重複Event IDはなかった。

ただし、Thread開始・resume・fork・subagent間の親子関係を十分に表す相関フィールドはイベントにない。Thread lifecycleメソッドの一部は透過中継のみで、保存ログに明示的な原因やConnection IDはない。別ThreadのUser Messageが同じ表示プロンプト由来か、純正App Serverの構造化turn/subagent動作かは確定できなかった。**同じ文字列は重複排除の根拠にしていない。** 原因を確定するためのコード変更は行わない。

この不確実性を隠さず、AnchorのThread IDと一致するイベントだけをScopeOracle prefixへ含め、除外したイベントをCoverage Gapとして扱う現在の動作を維持する。欠落や曖昧さがある入力は`gapped`として観測され、完全なprefixと同等には扱われない。

## Task B — Approval Round-trip

Codex CLI 0.177.3の純正TUIで通常の承認UIを実際に表示し、AgenZerの双方向Bridgeを通してユーザー操作を行った。Sandbox、Approval Policy、Hooks Trustを変更せず、応答の自動生成・書換えも行っていない。

- **承認:** Thread `01a26bf0-1d28-7d00-b55b-919811d2928c` / Turn `01a26bf1-3014-7891-9b35-bc98c44813c6` / Item `exec-2b93c5ed-7369-4911-b2ad-88f51f559cb6`。Request seq 57 `server-request:n:0`に対してResponse seq 60 `response:n:0`、`decision=accept`を記録し、無害な検証ファイルの内容が期待値と一致した。
- **拒否:** Thread `01a26bf0-1d28-7d00-b55b-919811d2928c` / Turn `01a26bf5-91c9-72e3-831d-22de97e58186` / Item `exec-d4ea4d78-af35-4a32-9c14-2fd0cf5f162c`。TUIの「No, and tell Codex what to do differently」をユーザーが選択。Request seq 215 `server-request:n:2`に対してResponse seq 222 `response:n:2`、TUI上の結果はキャンセル、AgenZerのdecisionは`cancel`。拒否対象パスは存在せず、コマンドは実行されなかった。CodexがこのUI選択を`decline`でなく`cancel`と返すことを記録した。
- **先行キャンセル:** 別ItemのRequest `n:1`に対してResponse `n:1`, `decision=cancel`を観測。これは明示的な「No」選択とは別のEscキャンセルであり、拒否UIの確認には数えていない。
- **中継・重複:** 双方向RPCテストはRequest IDを含むWebSocketバイト列の一致と単一の観測Responseを検証する。実機の承認要求はそれぞれ1 Request / 1 Responseで観測され、同一IDの重複Responseはなかった。

既存合成テストはProtocolの`decline`応答もカバーする。実機ではUIからの明示的なNo選択を確認したが、Native TUIはその結果を`cancel`として返したため、実機Protocol値としての`decline`を確認したとは扱わない。

## Task C — Engine Failure Isolation

他セッションやユーザープロセスに触れず、`/private/tmp/agenzer-phase43-final-stabilization`の専用Storeに対する`agenzer engine stop`のみを実行した。

- 停止後の`engine status`: `DISABLED`, `predictor: null`, `process_present: false`。
- その後TUIでプロンプトに応答し、無害なworkspace内コマンドを実行した。App ServerイベントではUSER_PROMPT、TOOL_STARTED、TOOL_COMPLETED、AGENT_RESPONSE、TURN_COMPLETEDが記録され、最後にAGENT_PROCESS_EXITED、MONITOR_STOPPEDが正常に記録された。
- 停止後に到着したScopeOracle予測2件は`status=unavailable`, `reason=unavailable`, `predictor.type=scopeoracle`, `score=null`。Mock予測は生成されなかった。
- TUI/App Server通信とMonitorイベント取得はEngine停止後も継続した。Engine停止とBridge通信断の混同は観測されなかった。

## Regression

- `node --test tests/*.test.js`: **85 passed / 0 failed**。
- `.venv-phase4.1/bin/python -m unittest discover -s apps/engine/tests -v`: **17 passed / 0 failed**。
- 既存Node SuiteにはApp Server Frame/Event mapping、Thread Isolation/Gap、Approval request-response relay、Unknown RPCを含むバイト一致、Engine unavailable時もイベント保存を続けるConnectorのテストが含まれる。
- 初回Node実行では隔離環境が既存Engine integration testのUnix Socket起動を拒否し84/85となった。同じテストコマンドをローカルUnix Socketに接続可能な許可環境で再実行し85/85を確認した。
- Hooks経路およびExec JSON経路の既存回帰も全Node/Python Suiteに含まれ、成功した。

## Phase 5へ移る場合の安全上の前提

Thread相関が確定するまで、次の条件を満たさないイベントを制御対象・認可判断の根拠に使用しないこと。

1. Anchorと対象操作を、同じ検証済みSession ID、native Thread ID、Turn ID、Item IDへ明示的に結び付けられる。
2. 親Thread、subagent、fork、resumeの関係が曖昧でない。単なる同一プロンプト文字列で統合しない。
3. Bridge、Monitor、prefixの欠落・overflow・順序逆転がなく、Coverageが完全と確認できる。`gapped`、`incomplete_observation`、`unavailable`、未知Threadはfail-closedで棄権する。
4. 予測が操作開始より前に利用可能だったことを時系列とsequenceで確認できる。後着・stale・Replay時点で未知の結果を制御へ使わない。
5. Engine障害とApp Server/Monitor障害を独立に扱い、Engine停止や予測不能を`SAFE`へ変換しない。Mock Predictorへの暗黙切替を行わない。
6. Approvalは常にCodex TUIとユーザーに委ね、予測結果が承認・拒否応答を書き換えない。

## 変更と残存課題

相関原因を確定する証拠がないため、アプリケーションコードやイベント統合ロジックは変更していない。実機の承認とEngine障害試験で確認した生ログは一時Storeに限定し、詳細プロンプトやコマンド出力は報告へ複写していない。今回確認したTUIの`cancel`応答は、Protocol上の`decline`と同一扱いにせず保存される。

残存課題はThread lifecycleの親子関係を観測できないこと。Phase 5の制御対象に進む前に、App Server protocolでThread start/resume/fork/subagentの因果関係を明示できるか再評価し、それまではThreadをまたぐ予測・制御を禁止する。
