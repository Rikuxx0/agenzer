# AgenZer Phase 8.1 — Predictive Approval Feasibility Report

調査日: 2026-12-14 (JST)  
対象: Codex CLI 0.177.4 / AgenZer App Server Bridge / ScopeOracle

## 判定

Codex 0.177.4には、App Serverの`turn/start`で`approvalPolicy`を上書きする実験的APIがあります。API仕様上、この値は開始するターンと後続ターンに適用されます。値が受理され、`untrusted`相当のポリシーが有効なら、Codexは実行ルールで明示的に許可されていないコマンドを実行前にネイティブ承認へ回せます。これは承認JSON-RPCを作り出す処理ではなく、Codex自身に承認要求を生成させる経路です。[Codex 0.177.4 TurnStartParams](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v2/turn.rs)、[Codex 0.177.4 exec policy](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/exec_policy.rs)

ただし、このAPIは個別操作に対する一回限りのポリシーではありません。設定はThread単位で後続ターンにも残り、現在実行中のターンや操作へ遡って適用するものでもありません。またScopeOracleの現行入力は新しいユーザープロンプト本文を含まず、現行コネクターのstaleness判定も後続`AGENT_RESPONSE`を基準にします。予測後に入力された依頼内容と予測対象操作を結び付ける証拠、ポリシー制約下での上書き可否、ネイティブTUIでこの動的上書きが作る承認UIは、今回実機確認していません。

そのため、Phase 8.1が求める「有効な予測が対象操作の実行前に同一操作へ結び付き、その操作に追加のネイティブ承認を要求する」経路は**未成立・未検証**です。ソース上のターン単位APIだけで成功とは扱わず、AgenZerの制御実装や通常利用時の有効化は行っていません。

## 管理ポリシー

0.177.4のソースでは、管理要件は通常設定と別に読み込まれます。Unixのシステム要件は`/etc/codex/requirements.toml`、macOSでは強制管理環境設定`com.openai.codex`の`requirements_toml_base64`、ほかにEnterprise Cloud設定と旧`/etc/codex/managed_config.toml`互換レイヤーがあります。ソース上の合成順はsystem、cloud、legacy、adminで、後段の管理要件が先行要件より優先します。macOSではユーザー既定値を管理値として採用せず、強制値だけを読みます。[Codex 0.177.4 requirements loader](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/config/src/loader/managed_requirements.rs)、[Codex 0.177.4 macOS managed preferences loader](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/config/src/loader/macos.rs)

| 項目 | 調査結果 |
|---|---|
| `requirements.toml`のルール | `prefix_rules`は`allow`、`prompt`、`prompt-user`、`forbidden`を扱います。要件ファイル内の`allow`は禁止され、複数ソースはより制限的な決定を優先します。 |
| `prompt-user` / `humanCommand` | 管理ルールが一致するとCodexが人間確認の要求を発行します。AgenZerが予測だけで`humanCommand`を生成する仕組みではありません。既存要求をTUIへ中継するPhase 8.0の経路は別機能です。 |
| 読込・再読込 | 管理要件はCodexの構成解決時にロードされ、Thread/Turn設定の適用時にも制約として検証されます。Schemaに管理要件を書き換えるRPCはありません。`config/batchWrite.reloadUserConfig`はユーザー実行時設定の更新経路であり、管理要件の書換え権限ではありません。 |
| 優先順位 | system → Enterprise Cloud → legacy managed config → macOS forced MDM。要件は通常のユーザー値を許可範囲へ制約します。 |
| セッション・Thread分離 | `thread/settings/update`と`turn/start.approvalPolicy`はThreadに紐付きます。前者は後続ターン向け、後者は対象ターンと後続ターン向けです。これは一操作だけの承認設定ではありません。 |
| 対象環境の実設定 | 現在の端末の組織管理ファイル、MDM値、実効要件内容は読み取っていません。変更もしていません。 |

0.177.4では`turn/start.approvalPolicy`と`thread/settings/update.approvalPolicy`が実験的APIとして定義されています。管理要件に反する値はThread設定のプレビュー・適用時に拒否され得ます。直接のユーザー設定`approval_policy = "untrusted"`は構成ローダーで廃止扱いですが、APIの列挙型には`untrusted`があります。今回、この値を実サーバーへ送って受理可否を確認していないため、実効管理要件下の可否は未確定です。[Turn API](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v2/turn.rs)、[Thread settings API](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v2/thread.rs)、[configuration validation](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/config/mod.rs)

## 予測と承認の接続評価

現行ScopeOracle Connectorは`AGENT_RESPONSE`をAnchorに非同期推論を開始し、App ServerイベントはThreadごとに分離します。現在の予測レコードは同一Session/Threadを識別できますが、制御へ使う際の「最新予測」はより厳密に再判定する必要があります。特に、新しいユーザープロンプトは現在のScopeOracle入力許可イベントに含まれず、モデルはその依頼本文を見ていません。予測後にユーザーが別の作業を依頼した場合、スコアをその作業のリスクとして扱うことはできません。

`turn/start`へ閾値超過時だけ厳格な`approvalPolicy`を挿入する案は、ターン開始前の広いゲートとしては技術的候補です。しかし実際に次のツール操作が分かる前にThread全体の確認設定を変え、ターンが終わってもその設定は残ります。ユーザーの元のポリシーを正確に保存・復元できなければ、以降のターンで意図しない過剰確認が続きます。既に始まったターンへの後付けや、`turn/start`がアクティブターンへの追加入力だった場合に対する安全な介入も確認していません。

管理要件で`prompt-user`を事前設定する方式なら、要求対象はコマンド接頭辞で固定されます。予測に応じて管理要件を変更するのは、管理者の権限・優先順位を迂回することになるため採用しません。PreToolUseの`deny`は実行前の拒否には使えますが、Codexのネイティブ承認UIを新設しません。0.177.4の実装は`permissionDecision: "ask"`を未対応として失敗扱いにし、ブロックしません。[Codex 0.177.4 PreToolUse implementation](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/hooks/src/events/pre_tool_use.rs)

## 代替方式の比較

| 方式 | 制御範囲 | UX | レイテンシ | 観測可能性 | 保守性 / 制約 |
|---|---|---|---|---|---|
| A. セッション開始時の静的な承認ポリシー | Threadまたはポリシールールに一致する全操作。予測ごとの選別はしない | Codex純正UIで承認。対象を広くすると確認が増える | 起動時の設定適用のみ | 要求・応答は既存App Server経路で観測可能 | 管理ポリシー、既定設定の変更権限が必要。もっとも単純で予測競合がない |
| B. PreToolUseによる予測駆動型拒否 | Hookが対応する個々のツール呼出し | 実行を止められるが、ネイティブ承認画面ではない | 各呼出しでHook実行時間が加わる | Hook結果と拒否理由を記録できる | `ask`は非対応。`deny`による拒否は人間のその場承認と異なる |
| C. Codex既存承認要求への予測情報の関連付け | Codex自身が承認を要求した操作だけ | 既存のネイティブ確認を維持し、Debuggerに予測根拠を併記できる | 小さい | 既存のRPC/操作相関を再利用しやすい | 通常なら承認不要な操作は止められず、確認を追加しない |
| D. `turn/start.approvalPolicy`実験API | 一つのThreadの開始ターンと後続ターン。予測対象の単一コマンドには限定されない | Native TUIの確認へつながる可能性があるが、確認頻度がターン全体に広がる | 起動前に推論完了を待つ必要がある。Engine往復時間が加算される | Thread設定・承認要求の記録は可能 | 実験API。管理要件による拒否、設定の永続、Thread再開時の復元が未検証 |

## 安全な次段階の条件

ターン単位APIのPoCを進める場合でも、次を満たすまで通常利用に接続しません。

1. `turn/start`が新規ターンであり、同じSession・Connection・Threadの操作であると確認する。アクティブターンへの追加入力は対象外とする。
2. 予測が利用可能・ScopeOracle実予測・モデル互換・閾値根拠付きであり、対象ThreadのAnchorより後のイベントがないことを厳密に検証する。別Thread、Mock、stale、gapped、Engine障害は制御信号として扱わない。
3. 現在のユーザープロンプトが予測入力に含まれない制約を明示し、予測を許可判断として使用しない。追加確認のトリガーとしてのみ扱う。
4. 管理要件が上書きを受理することを読み取り専用APIで確認し、Sandbox、明示的拒否、ユーザー認可条件を維持する。
5. 元のThread承認設定をThread IDごとに永続的に保持し、ターン完了後に確実に復元する。復元状態が不明なら元設定へ戻す処理を試行し、承認を自動許可しない。
6. 隔離fixtureで承認前マーカー不存在、手動承認後のみ生成、手動拒否後は未生成を、純正TUIで確認する。

## 実装判断

今回はPhase 8.1の制御コード、管理ポリシー、通常設定、OS全体設定を変更していません。APIスキーマの存在だけでは、ユーザーが求める操作単位の予測承認と永続設定の復元が成立したとはいえないためです。動的なターン単位上書きは**プロトコル上の候補**、ScopeOracleに連動した実機承認は**未検証**、個別操作への動的追加承認は**確認できず**と判定します。

## 参照資料

- [Codex 0.177.4 App Server Turn API](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v2/turn.rs)
- [Codex 0.177.4 Thread settings API](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v2/thread.rs)
- [Codex 0.177.4 turn processor](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server/src/request_processors/turn_processor.rs)
- [Codex 0.177.4 requirements loader](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/config/src/loader/managed_requirements.rs)
- [Codex 0.177.4 macOS managed preferences loader](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/config/src/loader/macos.rs)
- [Codex 0.177.4 requirements exec policy parser](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/config/src/requirements_exec_policy.rs)
- [Codex 0.177.4 execution approval policy](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/exec_policy.rs)
- [Codex 0.177.4 PreToolUse Hook](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/hooks/src/events/pre_tool_use.rs)
- [Codex 0.177.4 App Server README](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server/README.md)
