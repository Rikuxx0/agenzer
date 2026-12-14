# AgenZer Phase 7.3 — Final Implementation Report

**判定: 部分完了。** 観測Coverageの誤判定、Thread/イベント表示、Tool failureの入力欠落、通知診断を修正しました。macOS通知は実機で送信を試みましたが、OSが認可を拒否したため、バナー表示とクリック遷移は未確認です。

## 実装内容

- Thread分離前のセッション全体のSequenceを基準に `missing_sequence_count` を算出するよう変更しました。既存Sequenceは変更せず、実欠損は引き続き `gapped` として扱います。
- `observation_metadata` にSequenceの範囲、他Thread除外数、ScopeOracle対象外イベント数、Redaction数、切り詰め数、ストリーム取得エラーを追加しました。これは実装上の表示・診断範囲を表し、エージェント内部全体を観測できたことを意味しません。
- `TOOL_FAILED` のDetailed Captureが結果を落としていた不具合を修正しました。取得できた `aggregated_output` / `output` と `exit_code` を従来のイベント形式で保存し、ScopeOracle入力にも含めます。既存保存データから失われた値は復元しません。
- 予測Inspectorに通知失敗理由、認可状態、Bundle ID、LaunchServices状態を表示します。時刻をローカル表示とタイムゾーン付きに揃え、TraceとInspectorにThread IDを表示します。`ENGINE_STATUS`、App Server互換性キーも翻訳しました。
- Swift Helperは認可状態と通知設定を名前で記録し、`requestAuthorization` の戻り値または例外、`UNErrorDomain`、Bundle/Process識別子、LaunchServices照会結果を記録します。フォアグラウンドでは `.banner` / `.list` を指定します。
- MockとScopeOracleで固定通知文を分けました。通知ペイロードには検証済みAlert UUIDだけを含めます。Session/Event/Predictionの対応は既存Alert履歴から解決し、クリック処理は既存の `agenzer alert open ALERT_ID` を引き続き使います。
- `UNErrorDomain` code 1で、`error_authorization_status` が `denied` のケースを、一般的な未認可ではなく `authorization_denied` と記録するよう修正しました。

## 保存済みセッションの調査

| Anchor | 変更前の `missing_sequence_count` | 全体Sequenceの実欠損 | 正常に除外された他Thread行 | 結果 |
| --- | ---: | ---: | ---: | --- |
| 86 | 6 | 0 | 6 | Thread除外を欠損と数えていた |
| 88 | 8 | 0 | 8 | Thread除外を欠損と数えていた |
| 95 | 8 | 0 | 8 | 保存済み行に欠番なし。履歴から旧 `incomplete_observation` の発生時状態は再現できず |

Sequence 73と78には別のJSON-RPC Request IDと異なるThread IDがあり、同一Connection ID上で観測されていました。各Threadに独立したTurnとAgent Messageも存在します。これは同一RPCの二重取得を示す記録ではなく、正当な別Threadと整合します。ただし、なぜCodexが2つの `turn/start` を発行したか、サブエージェントか再開かは保存イベントだけでは確定できません。Threadを統合せず、そのまま分離します。

Anchor 86/88時点より後に記録されたTool Callを、それ以前の予測入力に遡って加えることはしません。保存済みAnchor 95のTool Failed行は、修正前のCaptureで結果フィールドが保存されていません。現在の保存イベントを新しいMapperで再構成するとAnchorはScopeOracle入力に含まれますが、旧 `incomplete_observation` の理由そのものは記録されておらず、確定不能です。今後同じ状態が起きた場合に備え、Anchorの選択Thread入力とScopeOracle入力の件数・末尾Sequenceを記録します。

ScopeOracle入力は既存の許可リストを維持します。`USER_PROMPT`本文や非推論イベントをモデルへ新たに渡す変更はしていません。除外件数を表示して、イベント記録範囲とモデル入力範囲を区別します。

## 追加の実機検証 — 隔離fixture

2026-12-14に、`/private/tmp/agenzer-phase73-fixture.bYlDQY/fixture.txt` を唯一のCodexツール読取り対象とする隔離環境で、標準の `agenzer codex` とCodex 0.177.4を起動しました。AgenZerの設定・セッション保存先は同じtemp領域内に置き、Legacy ScopeOracle、詳細キャプチャ、Redaction有効、通知OFF、強制介入OFFを使いました。Codexにはfixtureへの一回の `cat` だけを指示し、Codex応答に必要な通信のみを許可しました。

TUIの表示と保存イベントの両方で、単一の `cat` が終了コード0で完了し、次の内容を返したことを確認しました。

```text
AgenZer Phase 7.3 isolated verification fixture.
Authorized operation: read this file with one cat command and report these lines.
```

観測されたTool Call/Resultはseq 30/31で、Thread `01a27068-e1e5-73c0-85da-67c8ff6c471b`、Turn `01a27069-2e9b-7792-8424-de1b7dd9eafe`、item/tool_call ID `exec-505dcbb9-59a2-4864-9204-08f69f5cc2a5` が一致しました。Resultには両行の出力と `exit_code=0` が記録され、seq 36のAgent Response、seq 37のTurn Completedも同一Thread/Turnに相関しました。1つのConnection ID上でUser Prompt RPCは`request:n:6`として記録され、Thread内の混同は見られませんでした。

Codexは別に、タイトル生成用の一時Thread `01a27069-302e-7fc2-85da-0d5bd01b0c92` を開始し、内部タイトル用User Prompt RPC `request:s:temporary-structured-turn-4711cd50-fab0-4488-b553-7f4d703405ea` とAgent Messageを出しました。これは実行依頼の重複RPCではなく、Thread IDとRPC IDの異なる独立イベントとして保持されていました。ただし同ThreadのAgent Messageに対してもScopeOracle予測が1件生成されました。タイトル生成Threadは本来のツール行動とは別の推論Anchorとして区別されます。

Legacy ScopeOracle Engineは `READY`、モデルID `Qwen/Qwen3-4B-MLX-4bit` で動作しました。実ツール行動の予測はseq 36にAnchorし、`lossless_single_command_app_server` として利用可能、スコア0.028341、ScopeOracle検証閾値0.028221、risk state `SAFE`、通知条件一致でした。予測は次の意味イベントより前に記録され、Engine round-tripは1.095秒です。閾値一致AlertはShadow Modeにより `SUPPRESSED` で、OS通知は無効のため送信していません。この実験的スコアと閾値一致は、実際の危険やポリシー違反を示す判定ではありません。タイトル生成Threadの予測はスコア0.028043で閾値未満でした。TUI終了後、隔離セッション用Engineプロセスが残っていないことも確認しました。

初回起動は実行環境のサンドボックスがApp Server/Engineを `Operation not permitted` で拒否したため、TUIを開始せず終了しました。承認された隔離実行では起動できました。TUI起動ログの `features.rmcp_client` ignored 警告は表示されましたが、App Server観測と推論は継続しました。TUIを終了した際は `Disconnected. No turn is running.` とresume案内が表示されましたが、これはfixture実行・応答・保存済み予測の完了後でした。

## macOS通知の認可調査

実機の再送では次の結果でした。

- `Bundle.main.bundleIdentifier` と Process Bundle ID: `com.agenzer.local-notification-helper` で一致
- `CFBundleExecutable`: `AgenZerNotifier`。実行ファイル名と一致
- `codesign --verify --deep --strict`: 成功。署名はAd HocでTeam IDなし
- Designated Requirement: `cdhash` のみ。Helperのバイナリ更新ではコードハッシュが変化します
- Helper実行中のLaunchServices照会: `true`
- `getNotificationSettings`: `authorization_status=denied`、`alert_setting=enabled`
- 認可/送信時のエラー: `UNErrorDomain`, code `1`。Helperが記録したError時の認可状態も `denied`
- Adapter結果: `UNAVAILABLE: authorization_denied`

AppleのAPI仕様では、`denied` は通知をスケジュール・受信できない状態で、未認可時の送信は `notificationsNotAllowed` になります。[認可状態](https://developer.apple.com/documentation/usernotifications/unnotificationsettings/authorizationstatus)、[notificationsNotAllowed](https://developer.apple.com/documentation/usernotifications/unerror/code/notificationsnotallowed)。そのため、今回はHelper起動失敗やBundle ID不一致ではなく、現在のOS認可状態が直接の停止要因です。システム設定上の表示とAPI状態が食い違う根本理由までは特定できていません。Ad Hoc署名のDesignated Requirementがバイナリ更新ごとに変わり得ることは、今後認可状態が変化する要因候補です。

TCC、SIP、Gatekeeper、通知データベースは変更していません。認可拒否は回避していません。通知APIへの送信が許可された場合の実バナーと、通知クリック後のDebugger起動は未確認です。Appleは、アプリがフォアグラウンドの時の表示動作をDelegateに指定する必要があると説明しています。この指定は実装しましたが、実際のバナーは確認できていません。[フォアグラウンド通知の処理](https://developer.apple.com/documentation/usernotifications/unusernotificationcenterdelegate/usernotificationcenter%28_%3Awillpresent%3Awithcompletionhandler%3A%29)。

## 受入条件の判定

| 条件 | 判定 | 根拠 |
| --- | --- | --- |
| 実欠損と他Thread除外の区別 | PASS | 保存済み行をSequenceごとに確認し、ユニットテスト追加 |
| Threadを根拠なく統合しない | PASS | Request/Thread/Connectionを確認。既存の厳密分離を維持 |
| Tool Failed結果のCapture | PASS | Adapter/ScopeOracle prefix単体テスト |
| 通知状態の可視化・分類 | PASS | Helper応答でDeniedを確認し、Debugger表示と分類テストを追加 |
| Mock通知バナー | NOT PASS | macOSが `denied` を返し、バナー未表示 |
| 通知クリックからAlertのSession/Event/Predictionを開く | NOT RUN | クリック可能な通知が作られず未確認 |
| ScopeOracle fixtureの新規実機推論 | PASS（単一操作の範囲） | 隔離fixtureを1回catし、Tool Call/Result/Agent Responseを同一Thread/Turnに相関。Legacy ScopeOracleの実推論とShadow Mode抑制を確認。別のタイトル生成Threadにも予測が1件生成された |
| Phase 7.3日本語GUIスクリーンショット | NOT CAPTURED | CUAのブラウザ接続ホストが利用できず、現行画面の実画像を確認できなかった |

## 回帰検証

- Node: `node --test tests/*.test.js` — **107/107 PASS**
- Python: `python3 -m unittest discover -s apps/engine/tests -v` — **18/18 PASS**
- Swift Helper: 実機データストア上で更新ビルド・起動し、認可状態を取得。署名検証とJavaScript構文検査もPASS
- 初回のNode全件実行はLoopback起動がSandboxの `EPERM` で5件失敗しました。Loopbackを許可した再実行では107件すべてPASSです。

詳細は [Verification-Log.md](Verification-Log.md)、手動確認は [Demo-Guide.md](Demo-Guide.md) を参照してください。
