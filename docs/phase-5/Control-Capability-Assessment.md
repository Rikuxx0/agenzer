# Phase 5 — Control Capability Assessment

## 実行前制御の有無

Codex App Server `item/commandExecution/requestApproval`は、command実行前に発生した場合に限り、Protocol上の応答を返す制御点になりうる。CLI `0.177.3`の生成Schemaでは、Requestは`threadId`、`turnId`、`itemId`、`startedAtMs`を持ち、commandと`availableDecisions`を含む。Decisionには`decline`（commandを拒否し、Turnを継続）と`cancel`（commandを拒否し、Turnを中断）が定義されている。AgenZerは`decline`のみを、要求された場合に限定して使う。

このRPCがすべての操作で必ず発生する保証はない。実機試行では、明示的な拒否対象パスに対する`touch`がapproval RPCなしで`item/started`、`item/completed`として届き、対象ファイルが作成された。よってその観測経路では実行前制御点が存在せず、実行後のMonitorイベントでは阻止できない。

| 経路 | 観測時点 | 介入可能性 |
| --- | --- | --- |
| `item/commandExecution/requestApproval` | 実行前（サーバーが発行した場合） | 対応済みの狭い操作に対し、検証後に公式`decline`を返せる。実機TUIでは未確認 |
| `item/started` | 実行開始後 | 事後観測のみ。`TOO_LATE`として記録 |
| Hooks `PreToolUse`（現行AgenZer） | Hook通知受信時 | 現行Adapterは観測のみ。CodexのHook出力を制御応答として使わない |
| Exec JSON | Toolイベント出力時 | 観測のみ |

## Controller判定条件

実行前の自動declineは、全条件を満たす場合だけ可能。

1. `controller.enabled=true`かつ`controller.enforcement_enabled=true`。既定値は両方`false`。
2. ユーザーが用意した限定ポリシーがあり、ID/version/sourceが有効。
3. 実行時Authorization ContextのSHA-256がポリシーに一致する。
4. 同一Monitor Session・同一App Server Connection内のApproval EventとRPC ID、Thread、Turn、Itemが完全一致する。
5. Thread/Turn/Item/Request IDが欠けず、approval requestが5分以内で、コマンドのkindがcommand。
6. ObserverのCoverageが完全で、対象が対応済み単一`touch /absolute/path`またはCodexの単純な`/bin/zsh -lc 'touch /absolute/path'`形式。
7. 正規化済みパスがユーザーの拒否リストと完全一致し、Protocol `availableDecisions`に`decline`がある。

満たさない場合はUNKNOWN / PASS THROUGH / REQUIRE REVIEWとし、AgenZerは承認を自動生成しない。予測スコアは決定条件に含めない。

## 限界

- 正規表現ベースの限定パーサーであり、一般shell構文、複数操作、redirect、変数展開、MCPや他Tool操作を解析しない。
- 事前確認と実際のfilesystem操作の間に競合がありうる。単純なパス検査はOSレベルの不可分な強制ではない。
- Codexがapproval requestを発行しない操作に対しては、このControllerに強制能力がない。
- ScopeOracle予測、Thread間の文面類似、Anchor Eventは認可違反の証拠として使わない。
- Gateが未知・断片化・上限超過のWebSocket frameを見たら転送を維持し、Coverageを不完全にする。これは可用性を保つfail-openの設計で、予防制御の保証ではない。
- Gateがdeclineを送った後、対象パスが不存在であることだけでは独立した因果確認にならない。現行実装はその状態を`UNVERIFIED`として記録し、`ENFORCEMENT_VERIFIED`を発行しない。

## Phase 5後の安全前提

制御範囲を広げる前に、各対象操作について「Codexがどの公式実行前Requestを必ず発行するか」を実機検証し、承認・拒否UIと結果を確認する。Protocol制御点がない操作は、通知/観測に限定するか、Codex公式のSandbox/Approval機構を利用する。AgenZerの予測を根拠に拒否しない。Thread lifecycleやCoverageが曖昧な事象を制御入力に使わない。
