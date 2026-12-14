# AgenZer Phase 8.1 — Verification Log

検証日: 2026-12-14 (JST)  
対象: インストール済みCodex CLI 0.177.4  
検証範囲: 読み取り専用のソース・Schema・既存実装レビュー

## 実施した確認

| 項目 | 結果 | 証跡 |
|---|---|---|
| インストール済みCodexバージョン | PASS | `codex --version` → `codex-cli 0.177.4` |
| ローカルApp Server Schema | PASS | 既存の生成Schema `/private/tmp/agenzer-phase81-schema/v2/TurnStartParams.ts`、`AskForApproval.ts`を確認。`turn/start.approvalPolicy`と`untrusted`値を含む |
| App ServerでのTurn設定適用時期 | PASS (source review) | 0.177.4 `turn_processor.rs`: `turn/start`で`approvalPolicy`をThread settings overrideへ渡す。TurnStartParamsの文書は現在ターンと後続ターンへ適用と記載 |
| Thread設定の適用範囲 | PASS (source review) | `thread/settings/update.approvalPolicy`は後続ターン向け。Thread単位の永続設定である |
| `untrusted`時のコマンド承認動作 | PASS (source review) | 0.177.4 `exec_policy.rs`: 明示的なexec policy許可に一致しないコマンドを`Prompt`とする。Sandbox、Forbidden等は別判定 |
| 管理要件の場所と優先順位 | PASS (source review) | `managed_requirements.rs`、`macos.rs`、`loader/mod.rs`でsystem/cloud/legacy/adminの順を確認 |
| 管理要件からの`humanCommand` | PASS (source review) | `requirements_exec_policy.rs`で`prompt-user`を確認。AgenZer予測から要求を発行するAPIではない |
| PreToolUse `ask` | PASS (source review) | 0.177.4 Hook parserのテストは`permissionDecision: "ask"`をunsupportedとして扱い、BlockせずHook失敗を記録する |
| AgenZer現行Bridgeの介入点 | PASS (source review) | `apps/cli/app-server-bridge.js`はCodexから届く`item/commandExecution/requestApproval`を扱う。クライアントの`turn/start`を書き換える機能はない |
| AgenZer現行Prediction起動時点 | PASS (source review) | `apps/monitor/prediction/connector.js`は`AGENT_RESPONSE`をAnchorに非同期ScopeOracle推論を開始する |

## 実施していない確認

| 項目 | 状態 | 理由 |
|---|---|---|
| 現端末の実効`requirements.toml`・MDM内容 | NOT RUN | 管理ポリシーや組織設定を読み取らず、優先順位と制約仕様のみをソースで確認した。ファイル・MDMは変更していない |
| App Serverへ`turn/start.approvalPolicy`を実送信 | NOT RUN | 実効管理要件による許可可否が未確認。ターン単位で設定が残る影響も伴うため、接続確認を実行していない |
| 動的ポリシーによる純正TUI承認画面 | NOT RUN | 上記のAPI送信が未実施。ソース上のフィールド定義や既存Phase 8.0の承認UI確認を、この経路のPASSへ転用していない |
| 新規fixtureの通常操作 | NOT RUN | 予測連動の介入経路を実装・有効化していない |
| 承認前保留・ユーザー承認後の実行 | NOT RUN | 動的上書き経路のTUI実機試験は未実施 |
| ユーザー拒否後の未実行 | NOT RUN | 動的上書き経路の手動拒否試験は未実施 |
| Mock/ScopeOracleの信号による制御 | NOT RUN | 未検証Controllerを起動していない。既存Shadow Modeの予測結果は制御に使用していない |
| Thread混入・古い予測・Engine/Controller障害 | NOT RUN | Phase 8.1の制御経路がないため、その受入試験は未実施。既存のThread分離テスト・Phase 7.3実機結果を今回の制御検証扱いにしていない |
| 回帰テスト | NOT RUN | 今回コード変更なし。Phase 8.0報告の109 Node / 18 Python成功は過去結果であり、この検証で再実行した結果ではない |

## 既存結果との区別

Phase 8.0では、Codex自身が既存Sandbox/Approval Policyに基づき発行した承認要求について、純正TUIでユーザー承認後にfixture markerが生成された記録があります。これは既存要求の中継テストであり、ScopeOracle予測から`turn/start.approvalPolicy`を変えて新たな承認を発生させた証拠ではありません。Phase 8.0の拒否ケースも実機では未確認です。[Phase 8.0 Verification Log](../phase-8.0/Verification-Log.md)

Phase 7.3では、標準`agenzer codex`によるScopeOracle実予測1件が次の意味イベントより前に記録された実機ログがあります。今回の制御テストではないため、動的承認や予測鮮度の保証として扱っていません。[Phase 7.3 Verification Log](../phase-7.3/Verification-Log.md)

## 作業ツリー

今回追加したのは本レポートと`Feasibility-Report.md`のみです。AgenZer Bridge、Controller、設定、組織管理ポリシー、OS全体設定、fixture、既存セッションは変更していません。開始前の作業ツリーにはPhase 7.x/8.0由来の変更ファイルが既に存在していたため、それらは編集していません。
