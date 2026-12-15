# macOS通知の判定と診断

2026-12-16 JST の作業ツリーを対象とする。初めにDebuggerで、その予測がOSへの送信対象になったかを調べる。次に設定のテスト通知でmacOS側を独立して確認する。

## 通知がなかった実例

12月16日 01時30分 JST に開始したSession `47311124-cde3-47ce-9f33-15bb2451a11a` のイベント、予測、Alert履歴を照合した。

| 確認項目 | 記録から分かること |
|---|---|
| 予測 | 全70件がMock。ScopeOracleの実予測は0件。 |
| 閾値到達 | 模擬Alert 12件。うち11件が `prediction_threshold_only`、1件が `stale_prediction` で抑制された。 |
| Turn・通知条件 | 全件が実予測の要件を満たさない。Turn状態、Shadow Mode、Cooldown、重複制限を原因とする抑制記録はない。各Turnが実行中だったかはこの件数から判定できない。 |
| 中断 | 自動中断は無効。`TURN_INTERRUPTION_NOTIFICATION` の記録なし。 |
| 配信 | 通知Adapterへの送信要求なし。Helperの起動、macOS認可、OS提出の成否はこのSessionから判断できない。 |

[Alert Manager](../../apps/monitor/prediction/alert-manager.js) の `predictionNotificationSuppression` が模擬Alertを保存して処理を終える。既存の `POST /api/settings/test-alert` も模擬履歴を作るため、OS通知の動作確認には使えない。

## 現行の自動通知

以前は中断確認だけを通知していた。現在は次の二経路があり、OS通知の設定は中断の適格性に影響しない。

1. **予測警告**　実ScopeOracleの利用可能な予測がモデルの検証閾値に達し、同じSession・Connection・Thread・Turnのユーザータスクが実行中の場合に検討する。Shadow Mode、Anchorとの一致、同じ入力履歴での鮮度、欠損・切り詰めのない観測、通知設定を再確認する。自動中断OFFでも送信できる。実験的な推定値だけで認可違反は確定しない。
2. **中断確認**　AgenZerの要求と対応するTurnの終了状態が `interrupted` で、識別子と時刻が整合する場合に検討する。RPC応答だけでは送信しない。通知結果は `TURN_INTERRUPTION_NOTIFICATION` で確認する。

[CLI](../../apps/cli/agenzer.js) は両方の条件を満たすと警告を保留し、中断確認を優先する。中断失敗等では対象Turnがまだ実行中の場合に警告条件を再確認する。`interruption_confirmation_notification_sent` は保留した警告の抑制理由であり、確認通知の配信証拠には使えない。

`reserveNotification` は種類ごとにCooldownを管理する。同じPrediction IDの直近の予約と同種なら重複扱いとし、別種でも1.5秒未満は抑制する。予約は送信前に行う。Native通知のクリック先は予測警告ではAlert ID、中断確認では確認イベントIDから解決する。

## Settingsからの単体確認

1. 更新版の `agenzer` を起動し、**設定 → OS通知 → テスト通知を送信** を押す。設定保存やCodexの起動は不要。自動通知OFFでも手動診断を実行できる。
2. macOSの許可ダイアログが出た場合は選択する。ボタン下の送信状態と理由、診断欄の `after_authorization_status` と `after_alert_setting` を確認する。結果が返らなければ認可状態は未確認のままにする。
3. **AgenZer — Test Notification** というタイトルと **macOS notification delivery test.** という本文が表示されたかを記録する。バナーが出ない場合は通知センター、macOSの通知設定、集中モードも確認する。
4. 表示された通知をクリックし、Debuggerのトップ画面が開くかを別に記録する。実際のAlertや中断イベントへの遷移はそれぞれ実通知で確認する。

[設定画面](../../apps/debugger/public/debugger.js) から認証・CSRF検証付きの `POST /api/settings/test-notification` に空のJSONオブジェクトを送る。[Adapter](../../apps/notifications/notification-adapter.js) は[Swift Helper](../../apps/notifications/macos-notifier.swift) の `test` を指定する。診断ではosascriptへの代替送信を行わず、Prediction・Alert・中断履歴も作らない。画面の診断結果はその場で記録する。

| 結果 | 読み方 |
|---|---|
| `SUPPRESSED` | 自動通知の判定で抑制。まず抑制理由を調べる。 |
| `UNAVAILABLE` | Helperの準備・起動失敗や認可拒否など。具体的な理由を確認する。 |
| `UNCONFIRMED` | 結果未確定。起動要求の受付だけではHelper起動を確定できない。 |
| `FAILED` | 返却された失敗理由とエラー情報を確認する。 |
| `SUBMITTED` | Native診断ではmacOSの通知APIが要求を受理した。バナー表示とクリックは別途確認する。 |

[検証記録](Verification-Log.md) · [研究引き継ぎ資料](../AGENZER_TECHNICAL_RESEARCH_HANDOVER.md)
