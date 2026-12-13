# AgenZer Phase 2.1

## GUI と状態管理

旧画面はセッション一覧、グラフ、トレース、Inspector、比較と Watchpoint を同時に表示していた。操作対象を選ぶ前から詳細情報が場所を取り、短い画面ではグラフとイベント列が狭くなっていた。新しい画面は起動時に Sessions を表示し、短縮 ID を選ぶと Trace を開く。左ナビは折りたためる。Graph、Replay、Compare はそれぞれ中央の領域を使う。Inspector は選択時に開き、Close で全幅表示に戻る。

本文は 14 px、補助情報は 12 px、見出しは 26 px。背景と境界にはニュートラルグレー、選択には青を使う。長い識別子と正規化 JSON は詳細内で折り返す。Settings には診断とローカル出力、Trace の Options には絞り込みと Watchpoint を配置した。

既存の Node サーバーがローカル ES Modules を配信する。React へ移行する場合のビルド手順と配布依存を避け、各画面の描画関数とセッション取得・更新を分けた。Graph、Replay の状態計算、Compare は既存 Analysis Core の API を使う。

旧コードではセッション変更前に開始したページ取得とライブポーリングが同じ可変イベント配列に書き込めた。また一覧更新のたびに URL の初期選択を再適用する経路があった。新実装は起動時に URL を一度読み、SessionStore に選択を集約する。切り替え時に通信を中断し、イベント、選択、再生位置を初期化する。ページ単位でセッション ID と要求世代を検証してからイベントを反映する。Graph、Compare、Replay の非同期描画も画面の世代を検証する。

## 検証

- Node の既存 38 件と新しい遅延応答テスト 1 件が成功。詳細10件の A とメタデータ16件の B を交互に選び、逆順で応答を解決した後に B の16件だけが残ることを確認した。旧版での発生頻度は測定していない。
- 一時プロファイルの実 Chrome で、実際の認証付きループバック API と合成 JSONL を利用した。1280×800、1440×900、1920×1080 のすべてで5画面を開き、ページ幅のオーバーフローがないことを確認した。
- イベント選択、Inspector 開閉、検索件数、グラフ選択・パン・ズーム・Fit、Replay の送り、比較表、セッション切り替え、ライブで16件から17件への更新、Tab フォーカス移動を確認した。HTML 風の合成プロンプトが DOM 要素として解釈されないことを検査した。
- Loopback の認証、Host/Origin 検証は既存回帰テストで確認。Replay は既存の読み取り API でカーソルまでの状態を表示する。ScopeOracle 未接続時には unavailable と表示する。

1440×900 の実画面は [Sessions](screenshots/Sessions.png)、[Trace](screenshots/Trace.png)、[Graph](screenshots/Graph.png)、[Replay](screenshots/Replay.png)、[Compare](screenshots/Compare.png) を参照。

## 起動と再現

1. リポジトリで `./bin/agenzer` を起動する。保存済みセッションへ直接移動するには `./bin/agenzer inspect SESSION_ID` を使う。
2. Sessions でキャプチャモードを絞り、セッションを開く。Trace でイベントを選び、Raw JSON と短縮 ID の対応を確認する。Close で一覧を全幅に戻す。
3. Graph の Behavior と All observations を切り替え、集約ノードから個別イベントへ移動する。Replay でツール要求を選び、出力が完了イベント以降に現れることを確認する。
4. Compare で二つのセッションを選び、差分行の両側を展開する。比較上限は片側400イベント。Graph は最新1,000イベントまで表示する。
5. `node --test tests/*.test.js` で回帰テストを実行する。Chrome がある環境では `node tests/phase-2.1-browser.js` で上記のブラウザ検査と5枚の画像取得を再実行できる。macOS の標準配置以外は CHROME_BIN に実行ファイルを指定する。

画面とセッション切り替えの検証範囲では PASS。今回のライブ試験は合成イベントの追記を使った。対話 Codex の Hooks と共有 Daemon は Phase 2 から引き続き別途実機確認が必要。長大なグラフのラベルの読みやすさと描画時間は今回の評価対象外。
