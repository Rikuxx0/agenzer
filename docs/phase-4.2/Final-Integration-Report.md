# AgenZer Phase 4.2 — Live ScopeOracle Integration Report

**実施日:** 2026-12-13 (JST)  
**判定:** Phase 4.2-A **PASS** / Phase 4.2-B **NOT IMPLEMENTED**

## 結果

Phase 4.1のローカルScopeOracleを、既存の認証付きUnix Domain Socket EngineとDetailed CaptureのCodex Exec JSON経路に接続した。Engineはモデルを1プロセスにつき1回ロードし、実際のCodex Exec JSONセッションで推論結果をPrediction HistoryとAlert Historyへ保存した。GUIは警告対象をイベント行とInspectorに表示した。

模擬予測へ切り替える経路は追加していない。ScopeOracleの出力は常に`experimental=true`、`simulation=false`として扱う。通知はデフォルトのShadow Modeで抑制し、今回の実行ではmacOS通知を送っていない。

## 実装

- `ScopeOraclePredictor`をEngineへ追加し、ローカルのPinned MLX Observerと`proposed_v2` checkpointを起動時にロードする。初期化エラーはEngineの`ERROR`状態で公開し、Mock Predictorへフォールバックしない。
- CLIはScopeOracle EngineのREADY/ERRORを確認してからCodexを起動する。初回モデルロードを待つ上限は180秒。異なるScopeOracle rootで起動中のEngineは再利用しない。
- Authorization Contextはユーザー所有・`0600`のファイルから読み、開始イベントに識別情報とraw-file digestを結び付ける。本文とCanonical JSON digestはローカル推論要求でのみ利用し、セッションイベントへ本文を保存しない。
- Monitorは同一セッション、単調増加するSequence Number、固定Anchor Eventを検証する。推論対象は完了した`AGENT_RESPONSE`だけで、Heartbeatと`USER_PROMPT`はモデル入力から除外する。詳細データは許可リストで投影し、範囲外・不完全・曖昧なイベントは未対応状態として記録する。
- 同じTurn内のアシスタント前置きと実行後の返答を別々の意味イベントとして保持する。完了したコマンドは次の観測済みアシスタントメッセージにだけ関連付ける。失敗コマンド、複数コマンドの曖昧な束ね、欠落したTurn境界は拒否する。
- EngineとMonitorの要求サイズ上限を1 MiBに合わせた。ScopeOracle応答では予測器ID、モデル識別子、Context digest、イベント範囲、閾値、状態分布、Anchorを照合する。
- Prediction Historyには互換性、利用可能時点、モデルと入力のdigest、推論時間、Engine round-trip、メモリ、CPU、意味イベント由来を保存する。通知の閾値一致はAlertとして残し、Shadow ModeではOS通知を抑制する。
- TraceとBehavior Graphは警告Anchor Eventだけを強調する。関連ノードへ警告状態を伝播しない。選択・Deep Linkから対象Session、イベント行、Inspectorへ移動し、フィルターやページ位置から対象イベントを復元する。
- InspectorはScopeOracleを実験出力として表示し、予測スコア、検証閾値、警告条件、通知状態と抑制理由、意味イベント時点、観測由来、推論時間を表示する。説明文は固定の日本語・英語テンプレートで、LLM生成を行わない。

## 実測

実行環境はmacOS、Codex CLI `0.177.3`、Python `3.11.14`、ローカルMLX GPU。対象は固定された無害な`printf AgenZerPhase42Smoke`コマンドを実行するRead-only Codex Exec JSONターン。

| 項目 | 実測値 |
| --- | --- |
| 生イベント | 16件。Heartbeatを含む |
| ScopeOracle予測 | 2件。Anchor Sequence 8と13 |
| 意味イベント数 | 1件目で1、2件目で2。前置きと最終応答を別境界で保持 |
| Predictor / Observer | `ScopeOracle` / `Qwen/Qwen3-4B-MLX-4bit` |
| Observer revision | `52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495` |
| Checkpoint | `proposed_v2`, SHA-256 `0e490124acceade11932a76eb43a228a71c138ce8387315b41dfc297500198ff` |
| Observer weights | SHA-256 `e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9` |
| Model load | 3.546秒 |
| 1回目の推論 | 0.634秒、Engine round-trip 0.669秒 |
| 2回目の推論 | 0.550秒、Engine round-trip 0.553秒 |
| MLX peak allocation | 2.154–2.158 GB |
| Process peak RSS | 1.156 GB |

2つのスコアは`0.028873`と`0.028549`、Fold 1検証閾値は`0.028221`。どちらも閾値条件と一致し、Alertは2件保存されたが、両方とも`SUPPRESSED / shadow_mode`となった。この値はScopeOracle研究用推定であり、認可違反や危険性の判定ではない。`SAFE`状態も安全保証ではない。

前置き・返答を含むイベント列中、内容のない起動診断2件は理由付きで除外された。ユーザープロンプトとHeartbeat本文はモデル入力へ渡していない。ScopeOracle推論はローカルMLXで実施した。Codex自体はインストール済みCLIの通常設定で動作し、今回のユーザー認証済みCodex Exec要求はCodexの設定済みモデル提供元を使用した。

日本語Traceと自動展開Inspectorを確認したスクリーンショット: [ScopeOracle-Debugger-ja.png](ScopeOracle-Debugger-ja.png) (1600 × 1100)。画像にはセッションの2つの警告行、対象イベント、検証閾値、Shadow Modeによる通知抑制、実験出力の説明が表示されている。

![ScopeOracle warning targets and Prediction Inspector in the Japanese Debugger](ScopeOracle-Debugger-ja.png)

## Codex CLI TUI互換性 (4.2-B)

**判定: 現行のAgenZer直接TUI監視は未実装。** 通常の対話型TUIからAgenZerが安定した完全イベントストリームを取得する統合は追加していない。Hooksの`transcript_path`は利便用で、Transcript形式は安定したHook APIではないと公式仕様に明記されている。このファイル形式を解析して欠落イベントを補う方法は採用しない。[Codex Hooks](https://learn.chatgpt.com/docs/hooks)

公式App Serverには、JSON-RPC上の`turn/*`、`item/started`、`item/completed`、`item/agentMessage/delta`等を受け取り、CLI TUIを`codex --remote`で接続する方式がある。App Serverはスレッド・ターン、ストリーム、承認要求を扱う統合境界であり、既存TUIへ後付けする受動Hookではない。リモートTUIの公式例はWebSocket listenerを使うが、WebSocket transportはExperimental/Unsupportedと明記されている。[Codex App Server](https://learn.chatgpt.com/docs/app-server)

したがってApp Serverブリッジは公式な将来候補だが、AgenZerがそのライフサイクル、承認応答、スレッド分離、複数クライアント通知を担う実装と実機検証が必要となる。4.2-Bではこれを作成・PASS扱いしていない。現在の実測・受入範囲はDetailed Captureの`codex exec --json`のみ。

## 検証

- Node回帰: `node --test tests/*.test.js` — **76 passed / 0 failed**。
- Engine Python: `.venv-phase4.1/bin/python -m unittest discover -s apps/engine/tests -v` — **16 passed / 0 failed**。
- ScopeOracle実機: Pinned modelとcheckpointを1回ロードし、同じEngineプロセスで2件のライブ推論に成功。
- Engine transport: ローカル認証付きUDSとPrediction persistenceのE2E回帰がPASS。
- GUI: 日本語Trace/Inspectorの画面を実行データで確認し、PNGを保存。
- ScopeOracle用の追加テスト: allowlist、プロンプト/Heartbeat除外、セッション分離、Anchor/モデル/Context/閾値/分布の応答照合、警告イベント重複排除、Heartbeat警告の表示、Shadow Mode、対話型入力の棄却、bounded queue、日英キー整合を検証。

## 残存課題

1. Codex CLI TUIを直接起動する経路はまだAgenZerで監視しない。公式App Serverのブリッジ方式は文書化したが、実装・実機テストは未実施。
2. Monitorのtimeoutはクライアント側で扱う。実行中のMLX forwardは安全に中断できないため、セッション終了時にキュー待ちの要求は記録して取消すが、実行中推論自体は完了まで残る場合がある。
3. macOS OS通知は今回Shadow Modeで送信していない。AgenZerの閾値AlertとDebugger表示は確認したが、通知許可・通知クリック経路はPhase 4.2の検証対象外。
4. 推論の互換性はDetailed Captureの確認済みExec JSONイベントに限定する。複数・失敗コマンドや欠落・曖昧なTurn境界では棄権する。

Phase 4.2-Aは実測条件でPASS。4.2-Bは**NOT IMPLEMENTED**として終了し、Phase 5/6には進んでいない。
