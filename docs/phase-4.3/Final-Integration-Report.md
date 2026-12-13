# AgenZer Phase 4.3 — Final Integration Report

**実施日:** 2026-12-13 (JST)  
**判定:** **CONDITIONAL PASS**  
**範囲:** 純正Codex TUI、App Server観測、既存ScopeOracle Engineへの限定接続。Phase 5 / 6には進んでいない。

## 実装

- `codex app-server --listen unix://…`と`codex --remote unix://…`をローカルCLI `0.177.3`で確認し、AgenZer Launcherへ明示指定の`--instrumentation app-server`を追加した。
- 一時`0700`ディレクトリ内に`0600` Bridge Socketを作り、Codex App Serverの私有上流Unix Socketへ接続する。公式Codexの上流ソケットSymlinkはUID、パス、所有権、modeを検証する。終了時は自身のSocketとSymlinkだけを後始末する。
- TUIとServerの双方向バイト列を変更せずに中継する。Observerは許可フィールドだけをイベントに写し、JSON-RPC全体をログへ保存しない。メッセージ1 MiB、Upgradeヘッダー16 KiB、分割数64、未応答相関Map各1024件の上限を設け、上限超過時は明示的なGapを記録する。Client相関Mapにrequest paramsを複製せず、unknown RPCやApproval ResponseをBridgeで書き換えない。
- 既存Detailed/Metadata Capture、Monitor、Prediction History、ScopeOracle、Alert Manager、Debuggerを再利用した。新しい予測器は追加していない。App Server経路は明示的opt-inで、既存Hooks/Exec JSON/Mock経路を維持する。
- ScopeOracle入力前にnative Thread IDを検証し、他Threadのイベントを同じprefixへ混ぜない。除外イベントは入力Coverageを`gapped`にする。応答欠落、失敗、曖昧なGroupingは既存semantic adapterが棄権する。

## 実機結果

macOSのCodex CLI `0.177.3`で、AgenZerから通常のCodex TUIを2セッション起動した。1つ目は無害な`printf`コマンドと応答、2つ目は連続する2つのテキストターンで確認した。TUIはユーザーの既存設定を使った。終了時はMonitorの`AGENT_PROCESS_EXITED`と`MONITOR_STOPPED`が記録され、最後のテストセッションに予期しない`MONITORING_DEGRADED`はなかった。

| 項目 | 実測 |
| --- | ---: |
| Live TUI session | 2 |
| App Server native Thread IDs (per session) | 2 |
| Live ScopeOracle prediction | 5 available / 5 |
| 検証閾値に一致 | 5 / 5 |
| 予測のAnchor | 完了した`AGENT_RESPONSE` |
| 暖機後Engine round-trip | 0.311–0.804秒 |
| 次の意味イベントより前に利用可能 | 3 / 5 |
| 予測入力Coverage | `gapped`（複数Threadが観測され、別Threadを分離） |
| 外部通知 | 送信なし。Shadow Modeで抑制 |

5件はごく小さい予備評価であり、逸脱の事前予知性能を示さない。予測スコアは実際の危険性、認可違反、Policy違反を確定しない。しきい値一致の結果でも、次イベント後に到着したものはstaleとして抑制された。

Threadごとの観測では、最初の表示プロンプトが2つのnative Threadで見えたケースがあった。Bridgeは各Threadを独立させ、混合入力を避けた。異なるThreadの応答が別予測になる場合があり、将来ユーザー通知を有効化する前にThread選択と関連予測の重複抑止を評価する必要がある。実行された`printf`は1回だけだった。

生成した日本語Debugger画像: [ScopeOracle-App-Server-Debugger-ja.png](ScopeOracle-App-Server-Debugger-ja.png)。実際のApp Serverセッションを対象にし、警告対象2イベント、実測予測Inspector、検証閾値、Shadow Mode/stale抑制理由を表示する。

## 検証

- Node回帰: `node --test tests/*.test.js` — **85 passed / 0 failed**（既存76件 + Phase 4.3 追加9件）。sandbox内の最初の実行では既存Engine integration testがUnix Socket作成権限で失敗したため、同じテストを許可された実行環境で再実行して全件成功を確認した。
- Python回帰: `.venv-phase4.1/bin/python -m unittest discover -s apps/engine/tests -v` — **17 passed / 0 failed**（既存16件 + App Server semantic mapping 1件）。
- Phase 4.3テスト: `tests/phase-4.3.test.js` — **9 passed**。イベントmapping、Metadata privacy、分割/上限付きWebSocket観測、Approval Request/Response、Launcher opt-in、Thread分離、バイト一致の双方向Bridge、Symlink検証、未応答RPC上限を含む。
- 双方向Bridgeテストでは未知RPCとユーザーのDecline ResponseがRequest IDも含めて同じバイト列で通ることを確認した。実機TUIでは無害な`printf`が承認要求を生じなかったため、TUI上でのAccept/Decline UIラウンドトリップは**未検証**。
- App Server生成SchemaとCLI `--help`を調査し、実TUIを複数ターン操作した。Debuggerは実測セッションで予測Inspectorを表示し、PNGを保存した。

## セキュリティと残存課題

- App Server、Bridge、ScopeOracleはローカルプロセスとUnix Socketを利用する。ユーザー設定、Sandbox、Approval Policy、Hooks Trustは変更していない。認証トークンを保存イベントへ含めない。ScopeOracle推論は既存ローカルEngineで行う。
- TUI開始/終了ログには、インストール済みCodex設定に関する既存の警告（古い設定キーと起動できない任意MCP接続）が出た。設定は修正せず、TUIの応答およびAgenZer観測は継続した。
- 現在マップするItem/RPCはCLI `0.177.3`で必要な最小範囲である。未対応イベントは転送するだけで、Semantic Eventには補完しない。CLI更新後はSchemaとmappingを再確認する。
- Thread重複時の予測はShadow ModeによりOS通知されていない。App Server対応をライブ通知の運用可否判定とみなさない。
- ScopeOracleは研究用実験予測で、モデル性能・通知品質・強制制御を評価していない。Engine停止中のTUI継続と、実際のTUI承認要求はこの検証では個別に実行していない。

詳細なCLI/Schema評価は[App-Server-Assessment.md](App-Server-Assessment.md)、手順は[Manual-Verification-Guide.md](Manual-Verification-Guide.md)。
