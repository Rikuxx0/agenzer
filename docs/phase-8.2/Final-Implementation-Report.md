# AgenZer Phase 8.2 — Final Implementation Report

実施日: 2026-12-14 (JST)  
対象: AgenZer App Server Bridge / Codex CLI 0.177.4

## 実装内容

- Bridgeから公式`turn/interrupt`を送信する経路を追加し、Session、Connection、Thread、Turn、RPC Request IDを照合します。
- AgenZer内部RPC IDは名前空間付きUUIDとし、内部応答のみをTUIへのストリームから除外します。Codexの正規通知はそのまま転送します。
- RPC応答とTurn中断確認を分離しました。`turn/completed.status=interrupted`を確認するまで中断成功と記録しません。
- `TURN_INTERRUPTED`を通常の失敗イベントから分離し、Debuggerに要求・応答・確認時刻、理由、対象、Prediction ID、スコア／閾値、観測品質を日本語・英語で表示します。
- ScopeOracleの自動候補化には、実モデル・検証閾値・完全性・鮮度・Authorization Context・正確な同一Turn相関を要求します。Mockは隔離テストモードのみです。
- 自動中断は既定で無効で、通常Settingsにも項目を追加していません。Codex SandboxやApproval Policyを変更しません。
- 隔離ディレクトリ、実行中Toolの開始後に一度だけ要求する決定論的テストフックを用意しました。通常利用では有効になりません。

## 検証結果

- 0.177.4のローカルSchemaとタグ付きソースを確認し、要求Schema・空応答・Turn状態通知・実行キャンセルの扱いを記録しました。
- Node回帰テスト: **118/118 PASS** (`node --test tests/*.test.js`)。最初のsandbox実行ではloopback待受とEngine起動が`EPERM`になりました。テスト専用一時領域とloopbackだけを許可した再実行で全件成功しました。
- Python回帰テスト: **18/18 PASS** (`python3 -m unittest discover -s apps/engine/tests -v`)。
- 追加したPhase 8.2テストは、状態変換、RPC ID分離と応答の隠蔽、Thread/Turn厳密照合、RPC成功と中断確認の分離、予測候補ゲート、隔離Mock条件、既定無効、日本語・英語表示を確認します。

## 実機結果と残存課題

ユーザーの限定許可後、Codex 0.177.4を`agenzer codex`通常経路で隔離fixtureから起動しました。Codexが作成したPATH補助ファイルは許可された`CODEX_HOME/tmp/arg0`配下です。その他の権限拡張は行っていません。

- **決定論的信号:** RPC応答の後に同じTurnの`turn/completed.status=interrupted`を観測しました。TUIは入力待ちへ戻り、新しい`READY`指示へ応答しました。Toolは最終的に`TOOL_FAILED`で記録され、前後マーカーはどちらも存在しませんでした。副作用は未観測です。プロセス中断前に一部操作が進む可能性自体は残ります。
- **Mock:** 隔離Mockスコア`0.8`がテスト閾値`0.7`を超えた候補から中断要求し、Codexのinterrupted通知を確認しました。別Thread／stale／相関不一致の結果は個別にskipされました。Mockは実リスクではありません。
- **ScopeOracle:** Legacyの実モデル`Qwen/Qwen3-4B-MLX-4bit`による実験的スコア`0.02873034`が、モデル固有閾値`0.02822076`を超過しました。完全観測、同一Session/Connection/Thread/Turn、非stale、ユーザー提供Authorization Context、`lossless_single_command_app_server`を満たした同一Turnに中断要求を送信し、`turn/completed.status=interrupted`を確認しました。
- **TUI復帰:** ScopeOracle中断後にも新しいプロンプトへ`READY`と回答しました。自動再開はありません。
- **副作用境界:** fixtureの`cat`は中断通知より前に`TOOL_COMPLETED`でした。既に完了した読取りを中断が取り消したとは扱いません。後続の危険操作は実行していません。
- **通知／画面:** OS通知は無効の隔離設定で試験し、通知クリックは未試験です。中断確認専用通知は未実装です。Debuggerの日本語実画面スクリーンショットも未取得です。

Mockの一回のTUI入力中に、異なるThread IDを持つ二つのno-parent Turnが観測され、それぞれの同一Turn予測が独立して中断されました。予測をThread間で流用した記録はありませんが、片方がCodex内部の補助Threadではないと実機情報だけで確定できませんでした。したがって内部タイトル生成Threadの除外は未確認で、複数Threadを同じ制御対象へ統合しません。

ScopeOracleの推論要求から予測受信まで1.226秒、予測受信から中断要求まで約2ms、interrupt RPC応答から中断確認まで約37msでした。`cat`は予測対象Anchorより前に完了しており、この試験では同じTurnの後続処理を止めています。過去の操作を取り消すものではありません。

## 安全上の限界

中断は、Codexが処理中のTurnをキャンセルする要求です。中断前に完了した操作や実行中コマンドの部分的な副作用は取り消せません。要求後、Codexが中断通知を返すまでに別の処理が進む可能性があります。自動再開、プロセス強制終了、未知状態での成功判定は行いません。

実機受け入れは決定論的、隔離Mock、ScopeOracle実予測の経路で確認しました。ただし、単一の無害なfixture読取りに限る試験結果で、一般的な中断率や阻止保証を示しません。自動中断は既定OFFのままです。

## 成果物

- [Feasibility Report](./Feasibility-Report.md)
- [Verification Log](./Verification-Log.md)
- [Screenshot status](./screenshots/README.md)

