# Phase 5 — Thread Duplication Assessment

## 実測サンプル

Phase 4.3の最終報告では、2回のTUI Sessionそれぞれで2つのnative Threadが観測され、予測入力は`gapped`になったと記録されている。Phase 5の実機TUI試行では、Session `3ae505e5-5826-48d2-aa45-ea2f74db2595`に以下の2つの`USER_PROMPT`が記録された。

| Event Seq | JSON-RPC ID | Thread ID | Turn ID | Connection ID | 結果 |
| ---: | --- | --- | --- | --- | --- |
| 14 | numeric `6` | `01a26c0f-4f59-7393-86d3-3b45cefb0edb` | 起動Turn `01a26c0f-ab10-70f1-9e82-e388018fe107` | `848833d2-b58f-4183-9865-81222e919c7b` | 後続のTool ItemとAgent Responseを観測 |
| 19 | string `temporary-structured-turn-a342b4b4-6e4b-476a-9712-02cad607ebef` | `01a26c0f-abf3-7810-8ab2-d6d827743cc1` | `01a26c0f-abfa-7f32-b572-a3083d22f3ea` | 同一Connection | 別TurnのAgent Responseを観測 |

`USER_PROMPT`本文は出力せずSHA-256のみで比較した。2つの本文は同一ではなく、RPC IDも異なる。したがってこのPhase 5サンプルは、同一RPCの再観測や同じ文字列を重複取得した証拠ではない。1つのSession/Connectionで複数Threadが使われる事実は確認できた。

## 未確定点

Semantic event logは`thread/started`通知とThread IDを記録するが、`thread/start` / `thread/resume` / `thread/fork`などの要求メソッドを、Request IDと対応付けて保存しない。したがってこのサンプルの2番目のThreadが通常の新規Thread、再開、Fork、subagent、内部のtemporary structured turnのどれに当たるかは確定できない。Phase 4.3の別セッションで同一表示プロンプトが複数Threadに現れた原因も、保存されたraw evidenceがなく再判定できない。

## 原因分類

| 可能性 | 判定 |
| --- | --- |
| 同一イベントの重複取得 | このPhase 5サンプルでは、別のRPC ID / Thread / Turn / 本文のため未確認 |
| 同一JSON-RPCの再観測 | なし。2つのRequest IDが異なる |
| 正当な複数Thread | 確認済み。1 Session/Connectionに別々のThread IDがある |
| Thread resume / fork / subagent | lifecycle要求を保存していないため未確定 |
| App Server配信仕様 | 内部用途の可能性はあるが、このサンプルだけでは断定できない |
| AgenZer内部の相関不具合 | このサンプルでは各Turn / ItemがThread IDで分離している。再相関不具合の証拠なし |

## 制御上の扱い

- 同じprompt文字列だけで重複排除しない。
- Thread ID、Turn ID、Item ID、RPC ID、Connection ID、Monitor Sessionを別々に維持する。
- ScopeOracleの予測Anchorは各イベントのまま維持し、別Thread間を合成しない。
- Controllerは予測値を認可根拠にしない。Approval RPCが保存されたApproval Eventと完全一致する場合のみ検討し、識別子不一致・欠落またはCoverage gapでは介入しない。
- Thread lifecycle分類が必要な将来の制御機能では、起動/再開/Fork要求と対応応答を記録できるまで、曖昧なイベントを対象外にする。
