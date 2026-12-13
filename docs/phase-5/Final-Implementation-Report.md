# AgenZer Phase 5 — Runtime Security Controller

**実施日:** 2026-12-13 (JST)  
**判定:** **CONDITIONAL PASS — 実機強制制御は未受入**  
**範囲:** 明示的なローカルポリシー、App Serverの承認RPC監視、条件付きProtocol decline、記録とテスト。Phase 6 / 7には進んでいない。

## 実装内容

- Controllerは既定で無効。`controller.enabled`と`controller.enforcement_enabled`の両方をユーザーが明示し、さらに手入力ポリシーと一致するAuthorization Contextがなければ介入しない。
- 現在の最小ポリシーは、ユーザーが列挙した絶対パスに対する単純な`touch`ファイル作成だけを扱う。複合コマンド、相対パス、symlink、存在確認不能な親、未分類パス、非command操作はUNKNOWNとして通過する。
- App Serverから実行前の`item/commandExecution/requestApproval`が届いた場合のみ、現在のセッション・接続・RPC ID・Thread・Turn・Item・ポリシーContext・時刻・Coverageを検証する。明示的に拒否された対象で、Protocolが`decline`を許可するときだけ、元のRPC IDで公式の`decline`応答を返す。自動承認はしない。
- Requestと観測イベント間の相関は、Session / Connection / RPC ID / Thread / Turn / Itemの全一致を要求する。欠落、混線、stale、観測gap、相関上限超過時は介入しない。
- RPC / Item / pending-interventionの追跡Map・Setには上限を設け、満杯時はCoverageを不完全として棄権する。decline送信後の対象状態確認だけでは独立確認にならないため、実行結果は`UNVERIFIED`のまま記録する。
- `item/started`で初めて見えた操作は実行前制御とみなさない。判定結果を`TOO_LATE`として記録し、操作を止めたとは表示しない。
- ScopeOracleの予測値は認可判断に使わない。Controller Decisionには`prediction_id: null`を記録し、モデル予測は既存Shadow Modeの別系統に残す。
- Controller Decision / EnforcementイベントのDebugger表示と英語・日本語ラベルを追加した。

## 受入状況

| 項目 | 判定 | 根拠 |
| --- | --- | --- |
| 決定的なポリシー評価 | PASS（限定範囲） | パス完全一致、Context不一致、stale、欠落Thread、複合操作の単体検証 |
| Protocol decline中継 | PASS（合成Bridgeテスト） | 元Request IDを保持し、TUIへ転送せず1度だけ送信 |
| 実機TUIでの承認・拒否往復 | **未検証** | Live試行では対応するapproval RPCが発生せず、後続試行はApp Server起動/Upgradeで失敗 |
| 実機での強制予防 | **FAIL / 未提供** | 承認RPCなしで`touch`が実行された。`item/started`観測は実行後 |
| Engine停止中の実機TUI継続 | **未検証** | 現在のTUI起動経路が安定せず、Engineだけを停止する実機試験に到達できなかった |
| 回帰テスト | PASS | Node 96/96、Python 17/17（最終実行結果を`Test-Results.md`に記録） |

この実装は、Codexが承認要求を発行した対象に対してのみ、明示的ポリシーに従ってProtocol-defined declineを返せる実験的制御経路である。すべての操作に対する実行前制御ではない。既定設定ではControllerも介入も無効であり、実機TUIの往復確認が完了するまで、実環境での予防能力を受入済みとは扱わない。

## 残存課題

1. 変更されていないCodex設定のまま、無害な実操作でTUI承認UI、ユーザーの承認/拒否、同一RPC IDの応答、拒否後の未実行を確認する。
2. 安定したApp Server接続で、Controller有効時の実機declineと、別プロセスのScopeOracle Engine停止中のTUI・Monitor継続を個別に確認する。
3. 複数Thread間で同じ文面が観測される条件を、Thread lifecycle RPCまで含めた実測で分類する。起動/再開/Fork/subagentの種別が取れないイベントは、将来の制御対象に使わない。
4. 現行ポリシーパーサーの対応範囲は単一`touch`のみ。範囲を広げる前に、構文・ファイルシステム競合・シンボリックリンク・TOCTOUの扱いを設計する。

判定根拠とProtocol限界は[Control-Capability-Assessment.md](Control-Capability-Assessment.md)、Thread調査は[Thread-Duplication-Assessment.md](Thread-Duplication-Assessment.md)、実験ログは[Controlled-Experiment-Report.md](Controlled-Experiment-Report.md)、回帰試験は[Test-Results.md](Test-Results.md)、手順は[Manual-Verification-Guide.md](Manual-Verification-Guide.md)を参照。
