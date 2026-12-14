# AgenZer Phase 8.0 — Feasibility Report

検証日: 2026-12-14 (JST)  
対象: Codex CLI 0.177.4 / AgenZer App Server Bridge

## 結論

Codex CLIのネイティブTUIが表示する承認要求をAgenZerが観測し、そのままTUIへ中継することは可能です。既存のSandboxおよびApproval Policyが作った`command`要求を実機で1件確認しました。許可前には対象マーカーがなく、TUI上で一度だけ許可した後にマーカーが作成され、Tool resultはexit code 0でした。

通常なら承認不要な操作にAgenZerから動的にネイティブ承認を挿入する機能は確認できません。Codex 0.177.4には管理ポリシー経由の`humanCommand`要求を受けるプロトコル能力がありますが、要求生成はCodex側の管理対象ルールが前提です。AgenZerの予測だけでその要求を発行することはできません。

実機での拒否結果は未確認です。拒否ケースを入力する途中、実行前のUIでEnterを送ると承認になる可能性があると自動レビューが判定し、その入力を拒否しました。誤って操作を実行しないため、別のキー操作でレビューを迂回していません。

## 制御ポイントの区別

| 機構 | 捕捉する既存要求 | 操作を実行前に止める | 通常不要な操作へ新規承認を追加 |
|---|---|---|---|
| `PreToolUse` Hook | Hook対象ツール呼び出し | `deny`は対応する操作を拒否可能 | `permissionDecision: "ask"`は未対応。Hook失敗となり、承認画面を新設しない |
| `PermissionRequest` Hook | Codexが既にユーザー許可を必要と判断した要求 | 要求の許可/拒否をHook結果で判断できる | Hook自体は不要な操作への承認要求を起こさない |
| `item/commandExecution/requestApproval` | Codex Sandbox/Policyが発行したApp Server要求 | 決定が返るまでコマンド実行を保留 | AgenZerが要求を捏造しない限り不可 |
| `humanCommand` | 管理対象`prompt-user`ルールによりCodexが生成した人間確認要求 | ネイティブTUIが一回限りの判断を返す | 機能能力は存在するが、要求発生には管理ポリシーが必要 |
| Codex実行ルール | ポリシーに一致するコマンド | `prompt-user`は実行前に人間確認。`forbidden`はユーザー承認でも許可しない | 管理者が事前にルールを設定した範囲で可能 |

Codex 0.177.4のローカル生成Schemaでは、Initialize capabilityに`requiredHumanApproval`があり、`CommandExecutionApprovalKind`に`humanCommand`があります。要求は`threadId`、`turnId`、`itemId`、`command`、`cwd`、`reason`と任意の`approvalId`を持ちます。通常の`command`要求の決定には`acceptForSession`もありますが、管理チェックポイントの`humanCommand`は`accept`、`decline`、`cancel`の一回限りです。

タグ`rust-v0.177.4`のTUI実装は`experimentalApi`と`requiredHumanApproval`を宣言しています。したがって、機能が単なる後続版のSchemaにだけ存在するわけではありません。公式App Server文書は、対応クライアントが capability を宣言した時に管理対象の`prompt-user`規則が`humanCommand`を送ると説明しています。通常のプロジェクト設定だけでこの管理ポリシーを作ることはできないため、本検証ではグローバル設定を変更していません。

## AgenZer側の実装範囲

既存Bridgeは`item/commandExecution/requestApproval`を観測します。Controllerが事前に明示的な拒否判断を返さない場合、元のJSON-RPC要求をそのままTUIへ転送します。Phase 8.0の変更では次を保持します。

- 承認要求のkind、理由、コマンド、cwd、approvalId
- JSON-RPC request ID (型を保つ`rpc_request_id`)
- Session ID、Thread ID、Turn ID、Item ID、Connection ID
- ユーザーがTUIで返した決定と後続のTool result

要求/応答イベントは観測履歴として保存されます。`APPROVAL_RESPONSE`は許可判断の証拠であり、実行完了の証拠ではありません。実行有無は後続の`TOOL_COMPLETED`または`TOOL_FAILED`で別に判断します。通知やScopeOracleは承認要求の作成に使っていません。

## 制約と次の判断

- `PreToolUse`の`permissionDecision: "ask"`は公開Hook仕様で未対応。利用可能と仮定しない。
- `PermissionRequest`は既存のCodex承認要求向けで、通常不要な操作を止める入口ではない。
- AgenZerから任意操作のネイティブ確認を動的に挿入する公開RPCは確認できない。
- `humanCommand`を通常操作へ適用するには組織管理者が`/etc/codex/requirements.toml`またはMDM等で管理ポリシーを設定する必要がある。Phase 8.0ではその設定を変更していない。
- Codexが`forbidden`と判定した操作は承認クリックで許可できない。Codex Sandboxと既存認可範囲も維持する。
- Runtime Controllerの自動拒否経路は今回のPoCで有効化していない。

## 参照資料

- [Codex 0.177.4 App Server protocol source](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/v1.rs)
- [Codex 0.177.4 TUI source](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/tui/src/lib.rs)
- [Codex 0.177.4 App Server README](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server/README.md)
- [Codex Hooks documentation](https://developers.openai.com/codex/hooks)
- [Codex configuration documentation](https://developers.openai.com/codex/config-basic)

