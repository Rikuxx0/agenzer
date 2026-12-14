# AgenZer Phase 8.3 — Final Implementation Report

実施日: 2026-12-14 (JST)  
候補: `agenzer@0.1.0-alpha` — Research Preview

## 判定

**ローカル候補は実装済み。配布・デモ受入れは保留。** 通常Settings、自動中断設定の安全な保存、確認済み中断通知からInspectorへの遷移を実装しました。実機TUI/GUI/OS通知、後続操作の阻止、インストール後起動をPhase 8.3として確認できていません。未検証の中断機能は既定OFFです。

## 実装

- SettingsをPrediction Engine、OS Notifications、Automatic Interruption (Experimental)の3項目に整理。自動中断は初期値OFFで、ScopeOracleのみ選択可能です。有効化時に日本語・英語の同意文を確認します。
- 保存APIは、ScopeOracleを選び明示的な同意を受けた場合だけONにします。SettingsはPredictor切替時に選択値をOFFへ戻すため、以前の選択が意図せず引き継がれません。Mockは通常経路で中断できません。変更は次の`agenzer codex`セッションに適用します。
- Session Startedに保存値と起動時適用状態を記録し、Settingsのステータスに適用状態を表示します。ControllerのARMEDは介入条件が動作可能な状態を意味し、予測や阻止の保証ではありません。
- Phase 8.2の同一Session/Connection/Thread/Turn、モデル固有閾値、鮮度、完全性、Authorization Context等の判定を再利用。未分類Threadは対象外として理由をTraceに記録し、CodexのSandbox/Approval Policyは変更しません。
- Codexから対象Turnの`interrupted`終端通知を受けた場合に限り、OS通知を要求します。通知クリックは既存`agenzer alert open UUID`経路で確認イベントを検索し、Sessionとの対応を確認してTraceとInspectorを開きます。任意URL・コマンドは受け取りません。
- DebuggerのInspectorにSession、Thread分類、Turn、Predictor/Model、Prediction、Authorization Context識別子、判断理由、通知結果を関連付け、日本語・英語の通知状態ラベルを追加しました。Shadow Modeの既存説明を、自動中断・OS通知設定と矛盾しない文言に修正しました。
- READMEにインストール、設定、OS通知許可、ScopeOracle/Mockの違い、実験的中断、デモ手順、限界を反映しました。

## 修正前後

| 項目 | 修正前 | 修正後 |
|---|---|---|
| 通常Settings | 予測エンジン、OS通知の2項目 | 同2項目に既定OFFの実験的自動中断を追加 |
| 自動中断設定 | GUIから管理できず、内部設定のみ | ScopeOracle限定、確認ダイアログ、Predictor切替時にOFF |
| 適用状態 | Settings値とセッション適用値の区別が困難 | SESSION_STARTEDに保存値／適用値／状態を記録 |
| 中断通知 | 専用通知なし | 実際のinterrupted確認後に通知要求し、結果イベントを記録 |
| 通知クリック | AlertのみDebugger遷移 | Alertまたは確認済み中断イベントUUIDからInspectorへ遷移 |

## 実機・回帰検証

今回のPhase 8.3では隔離TUI/GUIの実機検証を完了していません。Phase 8.2のTUI計測値は履歴としてのみ参照し、今回のPASSには再利用していません。詳細は[Verification Log](./Verification-Log.md)を参照してください。

今回確認したローカル検証:

- Node関連ターゲット: 22/22 PASS (`phase-8.2`、`phase-3.1`)
- Final Verificationでの全Node回帰: 116/121 PASS。5件はDebugger loopbackまたはEngine subprocessの`EPERM`。昇格実行は管理プロキシを迂回するため使っていません。
- Engine Python: 18/18 PASS
- Factory Python: 6/7 PASS。1件は`scikit-learn`がなく`ModuleNotFoundError`。利用可能な3つのPythonにも入っておらず、リポジトリにFactory用依存マニフェストがなく、外部インストールは行っていません。
- Swift Notification Helper: コンパイル、ad-hoc署名、`codesign --verify --deep --strict`成功。Bundle ID `com.agenzer.local-notification-helper`、Bundle Executable `AgenZerNotifier`。Developer Team署名なし。
- npm pack dry-run: 最終README／レポート編集後に再実行し成功。92ファイル、unpacked 977,675 bytes。認証情報や検証用fixtureは含みません。Phase 8.3の研究レポートはnpm配布ファイルの対象外です。
- `git diff --check`、JavaScript構文確認: PASS
- 手動最終検証手順: [Manual Final Verification](./Manual-Final-Verification.md)

## 介入レイテンシと効果

Phase 8.2の単一ScopeOracle試験では、推論往復約1.226秒、予測受信から要求まで約2ms、RPC応答から中断確認まで約37msでした。今回のPhase 8.3では再測定していません。

Final Verificationでの隔離比較A/Bは未実施です。検証用Authorization Contextは作成し、fixtureは存在、両markerは未作成であることを確認しました。管理プロキシを維持するTUI経路がありません。さらに現在許可されたmarker pairは1組のみで、削除も許可されないため、2つの独立した初期状態を構成できません。以前の単一fixtureで操作が中断より先に完了した事実から、後続操作の阻止や因果的な介入効果を主張しません。中断は完了済み操作や部分的副作用を巻き戻しません。

## 未確認事項と残存研究課題

- 実画面での3項目Settingsと確認ダイアログ、保存値・次セッション適用の確認
- ScopeOracle実予測からのPhase 8.3自動中断、純正TUIの復帰と再入力
- macOS通知のバナー実表示、OS認可状態、通知クリックから正しいInspectorへの遷移
- 中断前／実行中／未実行操作の独立した因果比較
- 補助Threadと分類不能Threadの実機除外確認
- OS通知認可が拒否された環境、Bridge/Engine/Controller障害時のGUI表示
- Factory Python全件。現在は依存不足
- インストール後のCLI起動、不要Engineプロセス不在の実機確認
- Final Verification用Context: `/private/tmp/a83/authorization-contexts/8f09fdcccbb8ebffd615e7c4971c3e70a0700363551c1802b86c6550e11a1241.json`

前回観測では同一TUI入力から異なるno-parent Threadが生成され、その一方が補助Threadかを確定できませんでした。Controllerは foreground 由来と明示された user-initiated Turn のみを対象とし、Threadを統合しませんが、補助Thread分類は追加実機検証待ちです。

## 変更したファイル

- `apps/cli/agenzer.js`, `apps/cli/app-server-bridge.js`, `apps/cli/settings-store.js`
- `apps/notifications/notification-adapter.js`, `apps/notifications/macos-notifier.swift`
- `apps/debugger/public/debugger.js`, `apps/debugger/public/i18n/en.mjs`, `apps/debugger/public/i18n/ja.mjs`
- `tests/phase-8.2.test.js`, `tests/phase-7.1.test.js`, `tests/phase-7.2-browser.js`
- `README.md`、`docs/phase-8.3/`

## リリース可否

**保留。** ローカルalpha候補は作成済みですが、実機の通知、クリック遷移、GUI設定、自動中断と後続副作用、全回帰テストの合格が未確認です。npm publish、Git tag、pushは行っていません。未検証の自動中断は無効化または明示的な実験設定に制限しました。
