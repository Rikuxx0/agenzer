# AgenZer Phase 4.3 — Codex App Server Assessment

**検証日:** 2026-12-13 (JST)  
**対象:** macOS / Codex CLI `0.177.3`  
**結論:** App Server経由の純正TUI接続は成立。ScopeOracle入力はThreadごとの確認済み範囲に限定する。

## ローカルCLIの確認

以下をインストール済みCLIで実行した。

```text
codex app-server --help
codex --help
codex app-server generate-json-schema --help
```

このバージョンは`codex app-server --listen`で`stdio://`、`unix://`、`unix://PATH`、`ws://IP:PORT`、`off`を受け付ける。TUIの`--remote`は`ws://`、`wss://`、`unix://`、`unix://PATH`に対応する。`--no-daemon`は`--remote`と併用できない。AgenZerはユーザーのCodex設定を変えず、明示的な`--instrumentation app-server`のときだけ、私有Unix Socket経由でApp Serverを起動してTUIを接続する。

ローカルプロトコルSchemaは次のコマンドで生成した。実行時に使ったのはこのCLIバージョンが生成したv2 JSON Schema。

```text
codex app-server generate-json-schema --out <private-temp-directory> --experimental
```

生成Schemaでは`TurnStartParams`に`threadId`と`input`が必須で、`item/started`および`item/completed`には`threadId`、`turnId`、Itemが含まれる。コマンド実行Itemにはコマンド、状態、終了コード、集約出力があり、Agent Message Itemには本文がある。ApprovalはServer-initiated Requestとして定義され、クライアントのResponseには同じRequest IDが使われる。

CLIの実際のTUI接続でも、Unix Socket上のWebSocket Upgrade後にJSON-RPCフレームを観測した。1台の別クライアントを読み取り専用で追加してもイベントを受け取れるとは仮定せず、TUI自身の接続を透過中継するBridgeを使う。

## 接続と中継

```text
Codex TUI --remote unix://<AgenZer bridge socket>
                    │ 双方向の生バイト中継
AgenZer observer ───┤ allowlisted event mapping
                    │
Codex App Server --listen unix://<private upstream socket>
```

BridgeはRPC本文を書き換えず、ID、順序、通知、Response/Error、未知のメソッド、Server-initiated Requestをそのまま中継する。Monitorへの観測は別の非同期的なSocket `data` listenerで行い、モデル推論を中継経路に入れない。観測ParserはHTTP Upgrade、部分フレーム、分割メッセージ、マスク済みフレームを扱う。観測サイズ上限は1 MiB、Upgradeヘッダーは16 KiB、メッセージ分割数は64。上限超過や不正なJSONでは観測ギャップを記録し、生バイトの転送は継続する。

未応答RPCの相関MapはClient/Serverそれぞれ最大1024件に制限する。Client側にはMethodとRequest IDだけを保持し、promptやrequest paramsを相関用Mapに複製しない。上限到達時は観測Gapを記録し、RPC転送自体は続ける。

実機ではCodexが指定した上流SocketパスをUID専用`codex-daemon-<uid>`ディレクトリ内のSocketへのSymlinkとして公開した。AgenZerは所有者、親ディレクトリのmode、Socket実体を検証し、終了時は自分が作成したSymlinkだけを解除する。Bridge側Socketはmode `0600`、ランタイムディレクトリは`0700`。TCP/外部ネットワークには公開しない。

生フレームやJSON-RPC全体は保存しない。MonitorへはThread、Turn、Item ID、イベント種別、状態などの許可フィールドを渡す。詳細本文は既存Detailed Captureの許可フィールドと既存のredaction/size制限を通す。Metadata Captureではプロンプト、コマンド、出力、応答本文を保存しない。ScopeOracle入力は同じThreadに属するイベントだけを含み、他Threadのイベントが除外された場合はCoverageを`gapped`として報告する。対象Thread IDが欠落しているAnchorは棄権する。

## Event / Semantic Mapping

| App Server observation | AgenZer event | ScopeOracle handling |
| --- | --- | --- |
| `thread/started` | `NATIVE_SESSION_STARTED` | Session boundary evidence |
| `turn/start`, `turn/steer` input text | `USER_PROMPT` | Saved only in Detailed Capture; excluded from model prefix |
| `turn/started`, `turn/completed` | `TURN_STARTED`, `TURN_COMPLETED` / `TURN_FAILED` | Explicit turn boundary |
| `item/started` / command execution | `TOOL_STARTED` | Exact command and Item ID required |
| `item/completed` / command execution | `TOOL_COMPLETED` or `TOOL_FAILED` | Observed output and exit code; failed calls are rejected by the existing semantic adapter |
| `item/completed` / agent message | `AGENT_RESPONSE` | Exact completed response is the prediction anchor |
| Approval Server Request / matching client Response | `APPROVAL_REQUESTED` / `APPROVAL_RESPONSE` | Observed decision label only; AgenZer never responds for the user |
| Other or unknown RPC | No semantic event unless allowlisted | Raw RPC remains byte-identical through the Bridge |

The existing ScopeOracle semantic adapter accepts only the validated single-command shape and completed response boundary. Unsupported, failed, ambiguous, redacted, or incomplete input remains unavailable rather than being reconstructed. The user prompt is not used as a substitute for the Authorization Context. The Anchor is frozen at the completed `AGENT_RESPONSE`; later events are excluded from the prefix. Inference completion may occur after a subsequent event, in which case existing staleness/Shadow Mode logic suppresses delivery.

## Practical Limitations

- The upstream protocol includes more methods and Item variants than this adapter maps. They are forwarded but are not semantic model input.
- The TUI can expose multiple Thread IDs during one visible interaction. The live samples included two native Threads, and the first visible prompt was observed on both. AgenZer keeps their prefixes separate; this avoids cross-Thread mixing but can create separate predictions for related outputs. Tool execution in the live command test occurred once. Shadow Mode remained enabled.
- The live TUI did not request an approval for the harmless `printf` command. Approval forwarding was verified with a bidirectional raw-bridge protocol test, including a Server Request, user decline Response, matching ID, and unchanged bytes. An actual approval UI round-trip remains to be checked with a harmless command that naturally invokes the configured policy.
- ScopeOracle remains an experimental research estimate. The live smoke test is too small to assess predictive value or operational alert quality.

## References

- [Codex App Server](https://learn.chatgpt.com/docs/app-server)
- [OpenAI Codex repository](https://github.com/openai/codex)
- [Phase 4.2 integration report](../phase-4.2/Final-Integration-Report.md)
