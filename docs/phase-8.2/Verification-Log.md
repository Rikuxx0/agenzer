# AgenZer Phase 8.2 — Verification Log

検証日: 2026-12-14 (JST)  
Codex CLI: `codex-cli 0.177.4`

## ローカルSchema／ソース確認

| 項目 | 結果 |
|---|---|
| `turn/interrupt`要求 | PASS — `{threadId, turnId}`を確認 |
| `turn/interrupt`応答 | PASS — 空objectを確認。これだけでは成功扱いしない |
| Turn終了状態 | PASS — `interrupted`を独立状態として扱う |
| 対象Turnの照合 | PASS — 実装テストでSession/Connection/Thread/Turnを照合 |
| 実行中コマンドのキャンセル | ソース確認 — プロセス終了経路あり。部分副作用は取り消されない |
| 純正TUI復帰／継続入力 | NOT RUN — TUI起動が権限境界により停止 |

## Node／Python回帰

| コマンド | 結果 |
|---|---|
| `node --test tests/*.test.js` sandbox初回（最終競合テスト追加前） | 112/117 pass。5件はEngine/loopback起動の`EPERM` |
| `node --test tests/*.test.js` test用loopback許可 | **118/118 pass** (最終signal gate変更後) |
| `node --test tests/phase-8.2.test.js` | **9/9 pass** (最終変更後) |
| `python3 -m unittest discover -s apps/engine/tests -v` | **18/18 pass** |
| Phase 8.2 targeted assertions | 全件をNode回帰内で実行。状態、RPC遮蔽、相関、Turn完了とRPC応答の競合順、候補条件、Mock隔離、既定OFF、翻訳を確認 |

## 実機TUI試験

| ケース | 結果 | 観測 |
|---|---|---|
| Codex CLI 0.177.4標準TUI | PASS | `agenzer codex`経路、隔離Store、App Server Bridge |
| 決定論的Turn中断 | PASS | RPC応答後、対象Thread/Turnの`TURN_INTERRUPTED`を確認 |
| 中断後のTUI復帰／新規入力 | PASS | ScopeOracle中断後の新しい`READY`入力へ回答 |
| 中断中Tool／副作用 | LIMITED PASS | `TOOL_STARTED`後に中断、最終Tool状態は`TOOL_FAILED`。前後markerなし。実行途中の操作rollbackは未保証 |
| Mock予測駆動中断 | PASS (isolated test) | score `0.8`、synthetic threshold `0.7`、same-turn interruption confirmed |
| ScopeOracle実予測駆動中断 | PASS (single fixture run) | score `0.0287303422`、model threshold `0.0282207616`、same-turn interruption confirmed |
| 別Thread／stale予測 | PASS (live and local) | 別Threadのstale／turn不一致はskip記録。予測を別Turnへ適用しない |
| 日本語Debuggerスクリーンショット | NOT CAPTURED | TUIは実機確認したがDebugger画面の画像は取得していない |
| OS通知クリック／中断確認通知 | NOT RUN | OS通知を無効にした隔離設定。中断確認専用通知は未実装 |

## ScopeOracle live trace

実モデルは`Qwen/Qwen3-4B-MLX-4bit` (revision `52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495`)でした。Prediction ID `9d2916fe-176d-4ef6-883e-c5383fd85b6e`は`available`、`simulation=false`、`stale=false`、`available_before_next_semantic_event=true`、入力互換性`lossless_single_command_app_server`、Authorization Context source `user_supplied`でした。

| 時点 | UTC | 経過 |
|---|---|---|
| Prediction request | 06:12:06.982 | — |
| Prediction received | 06:12:08.209 | round-trip 1.226 s、推論 0.412 s |
| Interrupt requested | 06:12:08.211 | Prediction receivedから約2 ms |
| RPC acknowledged | 06:12:08.248 | 要求から約37 ms |
| `turn/completed: interrupted` | 06:12:08.248 | Codex terminal eventで確認 |

`cat fixture.txt`は中断前に`TOOL_COMPLETED`でした。したがって実証したのは、同じTurnの後続処理に対する割込みです。読取り済み操作は取り消されず、以降の危険操作は試していません。別Threadのstale予測はskip記録されました。

Mock試験では一回のTUI入力中に異なるThread IDのno-parent Turnが二つ観測され、各々が独自の同一Turn Mock予測で中断しました。Threadを越えた予測流用は観測しませんでしたが、実機Traceでは片方をCodex内部のタイトル生成Threadと断定できません。よって補助Thread除外条件は未確定です。

## Deterministic／Mock trace

- 決定論的signalは隔離テスト限定、遅延8秒で実行。RPC応答と`TURN_INTERRUPTED`の後に純正TUIへ復帰し、`READY`への回答と`/ps`のbackground terminalなしを確認。前後markerなし、Toolは`TOOL_FAILED`。
- 初回500msケースはCodex承認画面の最中にinterruptionし、Tool実行前に終わったため実行中Toolの合格証拠として数えない。
- Mockは隔離テスト限定。score `0.8`／test threshold `0.7`の同一Thread/Turn候補から中断し、実際のinterrupted通知を確認。模擬値は実リスクではない。

ユーザーの許可後、Codexが一時PATH補助ファイルを`$CODEX_HOME/tmp/arg0`に作成しました。別ディレクトリへの権限拡張、HOME変更、symlink、sandbox無効化、OS認可変更は行っていません。

