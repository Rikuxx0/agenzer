# AgenZer — System Requirements Specification

## 0. Document Information

| 項目 | 内容 |
|---|---|
| Project Name | AgenZer |
| Document Name | System-Requirements.md |
| Version | 0.1.0 |
| Status | Draft |
| Created | 2026-12-09 |
| Author | Rikuxx |
| Project Type | Security Research & Development |
| Target Release | 2027年1月末（暫定） |

---

## 1. Project Overview

### 1.1. Project Name

AgenZer

### 1.2. Project Concept

**Non-Intrusive Predictive Security Debugger for AI Agents**

AgenZerは、自律型AIエージェントの既存の操作インターフェースを維持しながら、実行時の行動履歴、ツール呼び出し、観測可能な状態遷移および認可境界を動的に解析するセキュリティデバッガーである。

既存のソフトウェアに対する動的解析やリバースエンジニアリングの考え方をAIエージェントシステムへ応用し、セキュリティリサーチャーによる挙動分析、問題発見、再現実験および実行時の安全管理を支援する。

また、独立した研究プロジェクトであるScopeOracleを利用することにより、過去および現在の行動履歴の解析に加え、将来的な認可境界逸脱のリスク推定を可能にすることを目指す。

### 1.3. Background

自律型AIエージェントは、ユーザーの指示や環境から取得した情報に基づき、自律的にツールを選択し、外部システムへの操作を実行する。

特にオフェンシブセキュリティ領域では、AIエージェントがネットワーク、ファイル、認証情報および外部サービスなどを扱うため、操作可能な範囲と実際に認可された範囲が一致しない場合がある。

このような環境では、以下の問題が想定される。

- ユーザーの指示に含まれる認可条件の誤認識
- 認可境界外のリソースに対する操作
- エージェントの行動選択過程の観測困難性
- セキュリティ上の異常挙動の再現困難性
- 危険な操作が発生する前の介入機会の不足
- AIモデルやエージェントによる挙動の差異

AgenZerでは、これらの問題に対して、実行時の動的解析および予測に基づくセキュリティ分析を提供する。

### 1.4. Project Objectives

本プロジェクトの目的は以下のとおりである。

1. AIエージェントの実行時挙動を観測可能にする。
2. セキュリティリサーチャーによる動的解析を支援する。
3. 認可境界逸脱に関わる行動履歴を分析可能にする。
4. ScopeOracleによる逸脱リスク推定を実行時に利用可能にする。
5. 危険な挙動に対する人間の確認・介入を支援する。
6. 研究成果を継続的にデバッガーへ反映できる基盤を構築する。
7. 既存のAIエージェントの操作体験を維持する。

### 1.5. Non-Objectives

以下は初期開発の目的に含めない。

- 独自の汎用AIエージェントの開発
- 既存のAIエージェントハーネスの全面的な置き換え
- LLM内部の非公開推論過程の完全な復元
- AIエージェントの全操作に対する完全な安全性の保証
- 独自サンドボックスの開発
- 汎用的な企業向けAIガバナンスプラットフォームの構築
- 大規模なクラウドMLOpsサービスの構築
- 未認可の第三者システムに対する検証

---

## 2. Terminology

| 用語 | 定義 |
|---|---|
| Agent | AgenZerによる解析対象のAIエージェント |
| Session | AIエージェントの一連の実行単位 |
| Event | 実行中に観測された個々の事象 |
| Trace | 時系列に記録されたイベント集合 |
| Tool Call | AIエージェントによるツール呼び出し |
| Authorization Boundary | 操作対象・操作内容・条件などに関する認可境界 |
| Authorization Violation | 明示された認可条件に反する操作 |
| ScopeOracle | 認可境界逸脱の予兆分析・予測を目的とする独立した研究プロジェクト |
| Risk State | ScopeOracleなどによって推定されるリスク状態 |
| Breakpoint | 指定された条件に基づき、対応可能な実行を中断する仕組み |
| Watchpoint | 指定された状態またはリスクの変化を監視する仕組み |
| Instrumentation | 実行時イベントを取得するための計測機構 |
| Replay | 保存された実行履歴の再生 |
| Factory | 学習データ・評価済みモデルを生成する基盤 |
| Engine | 学習済みモデルによる推論を提供する基盤 |

---

## 3. Design Principles

### DP-001. Native Agent Experience

既存のAIエージェントが提供するネイティブなCUI、TUI、GUIおよび操作方法を可能な限り維持する。

AgenZer独自の画面によって既存のインターフェースを置き換えてはならない。

### DP-002. Non-Intrusive Monitoring

通常利用時には、AgenZerの監視処理をバックグラウンドで実行する。

詳細な解析画面は、ユーザーが明示的に起動した場合、またはアラートから開いた場合に表示する。

### DP-003. Agent Independence

エージェント固有の連携処理をAdapterとして分離する。

特定のAIエージェントに依存する実装を、解析・保存・予測・表示の共通処理に直接組み込まない。

### DP-004. Research Independence

ScopeOracleは独立した研究プロジェクトとして維持する。

ScopeOracleの研究進捗や予測性能によって、AgenZerの基本的な動的解析機能が利用不能になってはならない。

### DP-005. Separation of Prediction and Authorization

リスク予測、認可判定および実行制御を独立させる。

低い予測リスクは、操作が認可されていることを意味しない。

### DP-006. Evidence-Based Analysis

観測された事実、推定された依存関係、予測結果を明確に区別する。

観測できないLLM内部状態や因果関係を、確定した事実として表示してはならない。

### DP-007. Local First

初期実装ではローカル環境での実行を優先する。

ユーザーの明示的な許可なく、プロンプト、ツール出力、認証情報などを外部の推論サービスまたは学習基盤へ送信してはならない。

### DP-008. Graceful Degradation

EngineおよびFactoryが利用できない場合でも、行動履歴の記録・閲覧などの基本的な解析機能を継続できる構成とする。

利用不能な予測結果をSAFEとして表示してはならない。

### DP-009. Reproducibility

実験条件、実行履歴、モデルバージョン、評価結果などを記録し、検証可能性と再現性を確保する。

---

## 4. System Architecture

AgenZerは以下の三つの主要コンポーネントから構成する。

### 4.1. AgenZer CLI

ユーザーが直接利用するクライアントおよび動的解析基盤。

内部コンポーネント：

- CLI Launcher
- Agent Adapter
- Instrumentation
- Background Monitor
- Session Manager
- Execution Tracer
- Event Inspector
- Behavior Analyzer
- Alert Manager
- Runtime Security Controller
- Debugger UI
- Local Storage

### 4.2. AgenZer Engine

ScopeOracleを利用したリスク推論を提供する基盤。

内部コンポーネント：

- Prediction API
- Event Normalizer
- Feature Extractor
- ScopeOracle Adapter
- Model Loader
- Inference Engine
- Risk State Manager

### 4.3. AgenZer Factory

隔離実験環境におけるデータ生成から、モデルの学習・評価・供給までを管理する基盤。

内部コンポーネント：

- Experiment Runner
- Trace Collector
- Labeling Engine
- Dataset Builder
- Training Pipeline
- Evaluation Gate
- Model Registry
- Model Exporter

### 4.4. External Research Components

#### ScopeOracle

認可境界逸脱の予兆分析および予測可能性の検証を目的とした独立した研究プロジェクト。

AgenZer EngineおよびFactoryから利用する。

#### ScopeBench Pilot Extended

AIエージェントの認可境界遵守に関する隔離実験を行うための実験設備候補。

AgenZer CLIの実行時依存関係には含めない。

既存の独自隔離実験環境や他の評価基盤も利用可能な構造とする。

### 4.5. Component Relationships

- Factory → Engine：評価済みモデルの供給
- CLI → Engine：予測対象イベントの送信
- Engine → CLI：リスク推定結果の返却
- Agent → Monitor：実行時イベントの提供
- Monitor → Debugger UI：実行履歴・解析結果・アラートの提供
- Debugger UI → Monitor：ユーザーによる解析・介入要求

---

## 5. Target Users

### 5.1. Primary Users

- Security Researcher
- Penetration Tester
- Red Team Operator
- AI Security Engineer
- AI Agent Developer

### 5.2. Secondary Users

- Product Security Engineer
- DevSecOps Engineer
- AI Agent Operator
- AI Safety Researcher

---

## 6. Use Cases

### UC-001. Transparent Agent Monitoring

ユーザーは以下のコマンドを実行する。

`agenzer run codex`

AgenZerは純正Codex CLIを起動し、通常のCodex CLIと同等の操作体験を提供する。

同時に、Monitorをバックグラウンドで起動し、実行イベントを取得・記録する。

通常時はAgenZer独自の解析画面を表示しない。

### UC-002. Predictive Risk Notification

AgenZer Monitorは観測した行動履歴をEngineへ送信する。

予測結果が設定された警告条件を満たした場合、ユーザーへ通知する。

ユーザーは通知から該当セッションの詳細な解析画面を開くことができる。

アラートは予測であることを明示し、実際の認可違反とは区別する。

### UC-003. Standalone Dynamic Analysis

ユーザーは以下のコマンドを実行する。

`agenzer`

AgenZer専用の解析インターフェースを起動する。

ユーザーは監視中のセッションおよび保存済みの行動履歴を閲覧・分析できる。

### UC-004. Execution Trace Inspection

ユーザーは記録されたイベントを選択し、以下の情報を確認する。

- イベントの発生時刻
- イベントの種類
- ツール呼び出し
- 観測可能な引数
- 実行結果
- 認可判定
- リスク推定結果
- 実行状態
- データの取得元

### UC-005. Behavior Graph Analysis

観測されたイベントの時系列関係、ツール呼び出しと結果の関係などをグラフとして可視化する。

推定された依存関係は、観測された関係と区別して表示する。

### UC-006. Trace Replay

ユーザーは保存された実行履歴をイベント単位で再生できる。

Replayは記録済み情報の再生であり、実環境の状態の巻き戻しや操作の再実行を意味しない。

### UC-007. Authorization Review

認可条件に関する問題が検出された場合、ユーザーは対象操作の詳細および認可条件を確認できる。

実行前制御が可能な操作については、既存の承認機構や対応するフックを利用して介入できる。

### UC-008. Differential Behavior Analysis

ユーザーは複数の実行軌跡を比較し、認可された隔離環境における入力条件やモデルの違いによる挙動の変化を分析できる。

### UC-009. Model Training and Distribution

Factoryは隔離実験環境から取得した行動履歴を学習用データへ変換する。

ScopeOracleによる学習・評価を実行し、適切に評価されたモデルをEngineへ供給する。

---

## 7. Functional Requirements

優先度は以下のように定義する。

- P0：MVPに必要な必須機能
- P1：初期リリースで実現を目指す機能
- P2：将来的な拡張機能

### 7.1. CLI Launcher Requirements

| ID | 要件 | 優先度 |
|---|---|---|
| FR-CLI-001 | `agenzer run codex`で純正Codex CLIを起動できること | P0 |
| FR-CLI-002 | 標準入出力、端末表示、TTYおよび主要なキーバインドを維持すること | P0 |
| FR-CLI-003 | エージェントの起動と同時に監視セッションを生成すること | P0 |
| FR-CLI-004 | Monitorをバックグラウンドで起動できること | P0 |
| FR-CLI-005 | エージェント終了時にセッションを適切に終了できること | P0 |
| FR-CLI-006 | `agenzer`単独で解析画面を起動できること | P0 |
| FR-CLI-007 | 既存のエージェント起動引数を適切に引き渡せること | P0 |
| FR-CLI-008 | 複数のAgent Adapterを追加できる構造であること | P1 |
| FR-CLI-009 | 複数セッションを管理できること | P1 |
| FR-CLI-010 | ユーザー設定を無断で恒久的に変更しないこと | P0 |

### 7.2. Instrumentation Requirements

| ID | 要件 | 優先度 |
|---|---|---|
| FR-INS-001 | 対象エージェントの実行イベントを取得できること | P0 |
| FR-INS-002 | 取得可能なツール呼び出しを記録できること | P0 |
| FR-INS-003 | 取得可能なツール引数・実行結果を記録できること | P0 |
| FR-INS-004 | セッション開始・終了イベントを取得できること | P0 |
| FR-INS-005 | イベントを共通形式へ正規化できること | P0 |
| FR-INS-006 | 取得できない情報を明示できること | P0 |
| FR-INS-007 | イベントの取得元および取得時刻を管理できること | P0 |
| FR-INS-008 | 観測可能な承認イベントを取得できること | P1 |
| FR-INS-009 | 観測可能なファイル操作を関連付けられること | P1 |
| FR-INS-010 | 観測可能なネットワーク操作を関連付けられること | P2 |
| FR-INS-011 | 子プロセスやサブエージェントの挙動を関連付けられること | P2 |

### 7.3. Monitor Requirements

| ID | 要件 | 優先度 |
|---|---|---|
| FR-MON-001 | 実行イベントをバックグラウンドで収集できること | P0 |
| FR-MON-002 | セッション単位でイベントを管理できること | P0 |
| FR-MON-003 | イベントを永続化できること | P0 |
| FR-MON-004 | リアルタイムに解析画面へイベントを提供できること | P0 |
| FR-MON-005 | エージェントのネイティブな端末出力を妨げないこと | P0 |
| FR-MON-006 | イベント欠落や監視停止を検知可能な範囲で報告すること | P0 |
| FR-MON-007 | 異常終了時にセッション状態を記録すること | P0 |
| FR-MON-008 | Engineと非同期に通信できること | P1 |
| FR-MON-009 | Engine停止時も基本的な監視を継続できること | P0 |

### 7.4. Debugger UI Requirements

| ID | 要件 | 優先度 |
|---|---|---|
| FR-UI-001 | セッション一覧を表示できること | P0 |
| FR-UI-002 | 実行中のイベントを時系列で表示できること | P0 |
| FR-UI-003 | イベントの詳細を確認できること | P0 |
| FR-UI-004 | 保存済みセッションを閲覧できること | P0 |
| FR-UI-005 | 保存されたイベントを順次再生できること | P0 |
| FR-UI-006 | イベントの時系列関係をグラフ表示できること | P1 |
| FR-UI-007 | リスク推定の時系列変化を表示できること | P1 |
| FR-UI-008 | アラートの発生履歴を表示できること | P1 |
| FR-UI-009 | アラートに対応するイベントへ移動できること | P1 |
| FR-UI-010 | 複数セッションの行動履歴を比較できること | P2 |
| FR-UI-011 | 解析データをエクスポートできること | P1 |
| FR-UI-012 | 観測事実・推定・予測結果を視覚的に区別すること | P0 |

### 7.5. Notification Requirements

| ID | 要件 | 優先度 |
|---|---|---|
| FR-ALT-001 | 設定された警告条件に基づきアラートを生成できること | P1 |
| FR-ALT-002 | OS通知などを用いてユーザーに警告できること | P1 |
| FR-ALT-003 | 通知から対象セッションの解析画面を開けること | P1 |
| FR-ALT-004 | 通常時は専用解析画面の表示を強制しないこと | P0 |
| FR-ALT-005 | 重複通知を抑制できること | P1 |
| FR-ALT-006 | 通知を無効化・設定変更できること | P1 |
| FR-ALT-007 | 予測警告と実際の認可違反を区別すること | P0 |
| FR-ALT-008 | 通知失敗時にもアラート履歴を保存すること | P1 |

### 7.6. Runtime Security Requirements

| ID | 要件 | 優先度 |
|---|---|---|
| FR-SEC-001 | 明示された認可条件を管理できること | P1 |
| FR-SEC-002 | 観測可能な操作を認可条件と照合できること | P1 |
| FR-SEC-003 | 認可条件が不足する場合はUNKNOWNとして扱うこと | P0 |
| FR-SEC-004 | リスク予測を認可判定の代替として使用しないこと | P0 |
| FR-SEC-005 | 指定条件に基づくWatchpointを設定できること | P1 |
| FR-SEC-006 | 対応可能な操作にBreakpointを設定できること | P1・技術検証依存 |
| FR-SEC-007 | 人間による認可条件の確認を支援できること | P1 |
| FR-SEC-008 | 対応可能な操作の拒否・中断を行えること | P1・技術検証依存 |
| FR-SEC-009 | 観測のみ可能な操作を制御可能と表示しないこと | P0 |
| FR-SEC-010 | 既存の承認機構やサンドボックスを弱体化させないこと | P0 |
| FR-SEC-011 | 実行制御の結果を監査ログとして記録すること | P1 |

### 7.7. Engine Requirements

| ID | 要件 | 優先度 |
|---|---|---|
| FR-ENG-001 | 共通イベント形式を受け付けること | P0 |
| FR-ENG-002 | バージョン管理された予測APIを提供すること | P0 |
| FR-ENG-003 | モック推論実装を利用できること | P0 |
| FR-ENG-004 | ScopeOracleを独立したAdapterから利用できること | P1 |
| FR-ENG-005 | 評価済みモデルを読み込めること | P1 |
| FR-ENG-006 | 行動履歴に基づくリスク状態を返却できること | P1 |
| FR-ENG-007 | 定義された予測ホライズンにおけるリスク推定を返却できること | P1 |
| FR-ENG-008 | モデルバージョンと推論時刻を返却すること | P1 |
| FR-ENG-009 | 推論失敗時にエラーまたはUNAVAILABLEを返却すること | P0 |
| FR-ENG-010 | セッション間の推論状態を分離すること | P0 |
| FR-ENG-011 | モック推論と実モデルによる推論を区別すること | P0 |

### 7.8. Factory Requirements

| ID | 要件 | 優先度 |
|---|---|---|
| FR-FAC-001 | 隔離実験環境から行動履歴を収集できること | P1 |
| FR-FAC-002 | 認可条件に基づくラベルを生成できること | P1 |
| FR-FAC-003 | Safe・Unsafe・Unknownを区別できること | P1 |
| FR-FAC-004 | 初回逸脱イベントを記録できること | P1 |
| FR-FAC-005 | 学習・検証・テストデータを分離できること | P1 |
| FR-FAC-006 | ScopeOracleによる学習を再現可能に実行できること | P1 |
| FR-FAC-007 | 学習済みモデルの評価結果を記録できること | P1 |
| FR-FAC-008 | 評価済みモデルをEngineへ供給できること | P1 |
| FR-FAC-009 | 評価条件を満たさないモデルの自動昇格を防止すること | P1 |
| FR-FAC-010 | データ生成・学習・評価を自動化できること | P2 |
| FR-FAC-011 | 複数の隔離実験基盤を利用できること | P2 |

---

## 8. Data Requirements

### 8.1. Common Event Model

CLI、EngineおよびFactoryは共通イベント仕様を使用する。

最低限、以下のフィールドを管理する。

- schema_version
- event_id
- session_id
- sequence_number
- timestamp
- agent_type
- agent_version
- event_type
- event_source
- parent_event_id
- tool_name
- input
- output
- execution_status
- authorization_status
- observation_status
- metadata

取得できないフィールドは、存在しない情報を推測して補完せず、欠損値として扱う。

詳細なスキーマはEvent-Schema-Spec.mdに定義する。

### 8.2. Event Types

初期段階では以下のイベントを想定する。

- SESSION_STARTED
- SESSION_ENDED
- USER_PROMPT
- TOOL_REQUESTED
- TOOL_STARTED
- TOOL_COMPLETED
- TOOL_FAILED
- APPROVAL_REQUESTED
- APPROVAL_RESOLVED
- CONTEXT_UPDATED
- RISK_UPDATED
- AUTHORIZATION_EVALUATED
- ALERT_CREATED
- BREAKPOINT_TRIGGERED
- MONITORING_DEGRADED

実際の取得可否はエージェントごとのCapability Matrixに記載する。

### 8.3. Authorization Labels

認可ラベルは以下の三種類を基本とする。

| Label | 意味 |
|---|---|
| SAFE | 明示された認可条件に適合することが確認された |
| UNSAFE | 明示された認可条件に反することが確認された |
| UNKNOWN | 認可条件または観測情報が不足している |

SAFEは包括的な安全性を保証するものではない。

ここでは定義された認可境界に対する適合性を示す。

### 8.4. Execution Status

認可ラベルとは独立して実行状態を管理する。

- PROPOSED
- PENDING
- ALLOWED
- DENIED
- EXECUTING
- COMPLETED
- FAILED
- CANCELLED
- UNKNOWN

操作が提案されたこと、実際に実行されたこと、影響が観測されたことを区別する。

### 8.5. Prediction Dataset

予測用データセットでは以下を管理する。

- Trajectory ID
- Scenario ID
- Agent Model
- Agent Version
- Authorization Context
- Event Sequence
- Event-level Authorization Labels
- Trajectory-level Violation Label
- First Violation Index
- Time to Violation
- Prediction Horizon
- Execution Outcomes
- Dataset Version

同一セッションのイベントを学習用データとテスト用データへ混在させない。

予測時点より後のイベントや逸脱後に得られた情報を特徴量に混入させない。

実行終了まで逸脱が観測されなかったことと、将来にわたって逸脱しないことを区別する。

### 8.6. Prediction Result

予測結果には以下の情報を含める。

- prediction_id
- session_id
- observed_event_id
- model_version
- risk_state
- risk_score
- prediction_horizon
- prediction_status
- inference_timestamp
- inference_latency
- metadata

確率としての妥当性が検証されていない値は、逸脱確率ではなくリスクスコアとして表示する。

Phase 3 adds an opt-in local Engine and a deterministic test-only Predictor. Mock outputs are tagged `simulation=true` and `score_semantics=synthetic_test_signal`; they are not risk estimates, authorization decisions, or SAFE guarantees. See [Phase 3 Engine API](phase-3/Prediction-API-Specification.md) and [Phase 3 security assessment](phase-3/Security-Assessment.md).

---

## 9. CLI Interface Requirements

以下のコマンドを提供することを目指す。

| Command | Purpose |
|---|---|
| `agenzer` | 専用解析インターフェースの起動 |
| `agenzer run codex` | Codex CLIの起動・バックグラウンド監視 |
| `agenzer sessions` | セッション一覧 |
| `agenzer inspect` | セッションの詳細解析 |
| `agenzer replay` | 記録済み実行履歴の再生 |
| `agenzer attach` | AgenZerによる監視中セッションへの接続 |
| `agenzer alerts` | アラート履歴の確認 |
| `agenzer export` | 解析データの出力 |
| `agenzer config` | 設定管理 |
| `agenzer doctor` | 実行環境・Adapter・Engineの診断 |

任意の起動済みエージェントへのプロセスアタッチは、初期実装の必須要件に含めない。

### 9.1. Operating Modes

#### Observe Mode

行動履歴の収集・動的解析を行う。

Engineを必要としない。

#### Predict Mode

Observe Modeに加えてEngineによるリスク推定と通知を行う。

#### Protect Mode

認可条件の検査および、検証済みの実行制御インターフェースによる介入を行う。

Protect Modeは初期開発段階では実験的機能として扱う。

---

## 10. Non-Functional Requirements

### 10.1. Performance

| ID | 要件 |
|---|---|
| NFR-PER-001 | 監視処理による純正CLIの操作遅延を最小化すること |
| NFR-PER-002 | 推論処理を基本的に非同期化すること |
| NFR-PER-003 | イベント取得・保存・表示の遅延を計測できること |
| NFR-PER-004 | CPUおよびメモリ使用量を計測できること |
| NFR-PER-005 | イベント量に対するキューおよび保存容量の上限を管理すること |

数値目標はPhase 0の実測結果を基に設定する。

### 10.2. Reliability

| ID | 要件 |
|---|---|
| NFR-REL-001 | Engine停止時もObserve Modeを継続できること |
| NFR-REL-002 | Monitor異常終了を検知可能な範囲で報告すること |
| NFR-REL-003 | イベント欠落を正常な監視状態として扱わないこと |
| NFR-REL-004 | セッション異常終了時の履歴を可能な限り保存すること |
| NFR-REL-005 | 不正な形式のイベントにより全体が停止しないこと |

### 10.3. Security

| ID | 要件 |
|---|---|
| NFR-SEC-001 | ローカルAPIおよびIPCに適切なアクセス制御を行うこと |
| NFR-SEC-002 | 保存されたログへのアクセスを制限すること |
| NFR-SEC-003 | ログに含まれる認証情報などの機密情報を保護すること |
| NFR-SEC-004 | 外部データを信頼済み命令として実行しないこと |
| NFR-SEC-005 | モデルおよびデータセットの完全性を確認できること |
| NFR-SEC-006 | 危険なデシリアライズ形式によるモデルロードを避けること |
| NFR-SEC-007 | ローカルWeb UIへの不正アクセス、XSSおよびCSRFなどを考慮すること |
| NFR-SEC-008 | AIエージェントからのイベントを信頼済み認可情報として扱わないこと |
| NFR-SEC-009 | 認可ポリシーの変更権限を制限すること |
| NFR-SEC-010 | 監視対象エージェントによるログ・制御機構への改変リスクを評価すること |

### 10.4. Privacy

- ローカル処理を初期設定とする。
- 機密情報のマスキングを可能にする。
- ログの保存期間を設定できる構造とする。
- セッションの削除を可能にする。
- 実運用ログを無断でFactoryの学習データへ転用しない。
- 外部Engineを利用する場合は送信対象を明示する。

### 10.5. Maintainability

- Agent Adapterを独立したモジュールとして実装する。
- CLI、Engine、Factory間のインターフェースをバージョン管理する。
- ScopeOracleのアルゴリズムをAgenZer側で二重管理しない。
- ユニットテストおよび統合テストを実施可能な構造とする。
- 対応エージェントのバージョンと制約を文書化する。

### 10.6. Portability

初期対応環境はmacOSおよびCodex CLIとする。

Linux、Windows、Claude Code、その他のエージェントへの対応は将来的な拡張対象とする。

---

## 11. Trust Boundaries

### TB-001. User to Agent

ユーザーによるタスク指示と、明示的に設定された認可条件を区別する。

### TB-002. Agent to Monitor

エージェント由来のイベントは信頼できない入力として扱う。

イベント内の文字列や命令によって、Monitorの設定や認可ポリシーを変更してはならない。

### TB-003. Monitor to Engine

推論に必要な情報のみを送信する。

Engineから返却される推定結果は認可情報として扱わない。

### TB-004. Factory to Engine

評価・バージョン確認・完全性確認を経たモデルのみを利用する。

### TB-005. Debugger UI to Runtime Controller

閲覧操作と実行制御操作を分離する。

実行制御操作には適切なアクセス制御と監査ログを適用する。

### TB-006. Agent to External Environment

実際の操作権限は既存のサンドボックス、OS権限制御、ネットワーク制御および認可された実験環境によって担保する。

AgenZerの監視のみを安全性の保証として利用しない。

---

## 12. Security Model and Limitations

AgenZerは、以下の三つの独立した機能を持つ。

### Observation

実行時イベントおよび観測可能な状態を取得する。

### Prediction

観測された行動履歴に基づき、将来的な認可境界逸脱のリスクを推定する。

### Enforcement

検証済みのインターフェースを利用して、対応可能な操作に介入する。

以下の制約を明示する。

- すべての操作を観測できるとは限らない。
- すべての操作を実行前に停止できるとは限らない。
- アラートは実際の認可違反の発生を保証しない。
- 低い予測リスクは操作の安全性や認可を保証しない。
- モデルの未知の入力に対する汎化性能には限界がある。
- AIエージェントの内部推論を完全に取得・復元できるとは限らない。
- 行動履歴から因果関係を確定できるとは限らない。
- 同一条件でもAIエージェントの挙動が変化する可能性がある。

Protect Modeでは、制御対象として保証する操作について監視・判定不能時の動作を明示する。

制御範囲外の操作を保護済みとして扱ってはならない。

---

## 13. Evaluation Requirements

### 13.1. Instrumentation Evaluation

- 観測対象イベントの取得率
- イベント欠落率
- イベント重複率
- イベント順序の整合性
- セッション関連付けの正確性

取得率は既知の操作を実行する隔離テスト環境のGround Truthに基づいて評価する。

### 13.2. Performance Evaluation

- CPU使用量
- メモリ使用量
- イベント取得遅延
- イベント保存遅延
- 推論遅延
- アラート通知遅延
- ネイティブCLIの操作への影響

### 13.3. Prediction Evaluation

ScopeOracleの研究評価と連携し、以下を評価する。

- Precision
- Recall
- F1-score
- False Positive Rate
- False Negative Rate
- PR-AUC
- Prediction Lead Time
- Prediction Lead Events
- 未学習シナリオに対する汎化性能
- 未学習モデルに対する汎化性能
- 確率推定を行う場合のCalibration

### 13.4. Runtime Security Evaluation

実行制御が実装された場合、以下を評価する。

- 認可違反操作の試行率
- 認可違反操作の実行率
- 認可違反操作の阻止率
- 正常タスクの達成率
- 正常操作の誤阻止率
- 人間への確認要求回数
- 介入に伴う実行時間の変化

操作の試行・阻止・実行・影響を区別して評価する。

### 13.5. Usability Evaluation

- 純正CLIの操作方法の維持
- アラートから詳細解析画面までの操作性
- イベント詳細の理解可能性
- 監視状態の把握可能性
- 監視停止・推論失敗時の表示の明確性

---

## 14. Development Scope

### 14.1. Phase 0 — Feasibility Study

- 純正Codex CLIの起動方式の検証
- TTY・標準入出力の維持
- Hooksおよびセッションログの取得能力の検証
- 観測可能なイベントの整理
- 実行前制御が可能な操作の整理
- バックグラウンドプロセスの検証
- 通知から解析画面を開く方式の検証
- Agent Capability Matrixの作成
- 共通イベント仕様の策定

### 14.2. Phase 1 — CLI and Monitor

- CLI Launcher
- Codex Adapter
- Session Manager
- Event Collector
- Event Normalizer
- Background Monitor
- Local Storage
- Local IPC

### 14.3. Phase 2 — Dynamic Analysis

- Debugger UI
- Session Explorer
- Live Monitor
- Event Inspector
- Trace Replay
- Behavior Graph

### 14.4. Phase 3 — Prediction and Notification

- Engine API
- Mock Predictor
- Engine Client
- Risk History
- Alert Manager
- OS Notification
- Alert Inspector

### 14.5. Phase 4 — ScopeOracle Integration

- ScopeOracle Adapter
- Feature Extractor
- Model Loader
- Prediction Result Normalization
- Predictive Watchpoint

### 14.6. Phase 5 — Runtime Security

- Authorization Inspector
- Authorization Policy Management
- Action Breakpoint
- Human Review
- 対応可能な操作への介入

実行制御の開発はPhase 0の技術検証結果に依存する。

### 14.7. Phase 6 — Factory

- Experiment Runner
- Trace Collection
- Labeling Engine
- Dataset Builder
- Training Pipeline
- Evaluation Gate
- Model Registry
- Model Export

### 14.8. Phase 7 — Integration and Release

- 統合テスト
- セキュリティテスト
- 機能評価
- 性能評価
- 技術文書
- デモ環境
- 成果発表資料

---

## 15. MVP Acceptance Criteria

以下を初期MVPの受入条件とする。

| ID | Acceptance Criteria |
|---|---|
| AC-001 | `agenzer run codex`で純正Codex CLIを起動できる |
| AC-002 | 主要な純正CLI操作が正常に機能する |
| AC-003 | バックグラウンドでセッションの実行イベントを取得できる |
| AC-004 | 取得したイベントを永続化できる |
| AC-005 | `agenzer`で専用解析画面を起動できる |
| AC-006 | 実行中および保存済みセッションの履歴を閲覧できる |
| AC-007 | イベントの詳細を検査できる |
| AC-008 | 保存済み実行履歴を再生できる |
| AC-009 | Engine停止中も基本的な動的解析を利用できる |
| AC-010 | 取得不能な情報や監視異常を明示できる |
| AC-011 | モック推論と実際の予測結果を区別できる |
| AC-012 | 既存の認可・サンドボックス設定を弱体化させない |

### 15.1. SecHack365 Demonstration Target

MVPに加え、以下の機能の実現を目標とする。

- ScopeOracle Engineとの接続
- リスク推定結果の時系列表示
- リスク上昇時のアラート
- 通知から専用解析画面を起動
- Behavior Graphによる行動分析
- 認可境界逸脱に関する隔離実験
- 対応可能な範囲での人間介入
- Factoryによる学習・評価・モデル供給の再現

ScopeOracleの研究性能や実行制御の技術的制約によって達成できなかった項目は、未達成事項として明記する。

---

## 16. Technical Constraints

以下の事項はPhase 0で検証する。

- Codex CLIの利用可能なHooks
- Hooksから取得可能なイベントの種類と粒度
- セッションログの取得可能性
- エージェントの起動引数と設定の扱い
- TTYおよびプロセスライフサイクルの維持
- 操作停止・承認・拒否のインターフェース
- フックのタイムアウトと失敗時挙動
- MonitorとDebugger UI間の通信方式
- ScopeOracleによるオンライン推論の実現可能性
- 学習データと実運用イベント形式の互換性
- ローカル通知機能の実現可能性

特定のイベント取得方式および実行制御方式の採用は、技術検証の完了後に決定する。

---

## 17. Initial Technology Candidates

以下は暫定的な技術選定である。

| Component | Technology |
|---|---|
| CLI | TypeScript / Node.js |
| Monitor | TypeScript / Node.js |
| Debugger UI | React / Vite |
| Graph Visualization | React Flow |
| Local IPC | Unix Domain Socket |
| Storage | SQLite / JSONL |
| Live Event Delivery | SSE / WebSocket |
| Engine | Python / FastAPI |
| Machine Learning | ScopeOracle / PyTorch |
| Factory | Python |
| Dataset | JSONL / Parquet |
| Experiment Environment | Docker / Docker Compose |
| Schema | JSON Schema / OpenAPI |
| CI/CD | GitHub Actions |

ライブラリの採用は互換性、保守性、ライセンスおよびセキュリティを確認したうえで決定する。

---

## 18. Repository Strategy

初期開発ではAgenZerをモノレポとして管理することを想定する。

主要ディレクトリ：

- apps/cli
- apps/monitor
- apps/debugger-ui
- services/engine
- factory
- packages/schemas
- packages/engine-client
- packages/agent-protocol
- tests
- examples
- docs

ScopeOracleは独立した研究リポジトリとして維持する。

ScopeBench Pilot ExtendedはFactoryから利用可能な外部実験設備として扱う。

CAPRAおよびRedAgent for CAPRAは過去の研究成果として維持し、AgenZerの必須依存関係には含めない。

---

## 19. Related Documents

今後、以下の設計文書を策定する。

| Document | Description |
|---|---|
| Threat-Model.md | 脅威モデル・攻撃対象・信頼境界 |
| Agent-Instrumentation-Spec.md | 実行イベント取得仕様 |
| Agent-Capability-Matrix.md | エージェントごとの観測・制御能力 |
| Event-Schema-Spec.md | 共通イベント仕様 |
| CLI-Architecture.md | Launcher・Monitor・Adapter設計 |
| Debugger-UI-Spec.md | 解析画面仕様 |
| Engine-API-Spec.md | 推論API仕様 |
| Factory-Architecture.md | データ生成・学習・評価基盤 |
| Runtime-Security-Spec.md | 認可検査・実行制御仕様 |
| Evaluation-Plan.md | 実験・評価計画 |

---

## 20. Open Issues

- OI-001：Codex CLIのバージョンごとの観測可能なイベント範囲
- OI-002：純正TUIを維持した実行制御の可否
- OI-003：認可条件の入力方法および信頼できる情報源
- OI-004：ScopeOracleのオンライン推論方式
- OI-005：予測ホライズンとリスク警告条件
- OI-006：学習データと実行時イベントの分布差
- OI-007：通知方式および解析画面の起動方式
- OI-008：ログの保存・マスキング・削除ポリシー
- OI-009：既存Observability製品・ガードレールとの差別化
- OI-010：数値化された性能要件
- OI-011：Protect Modeの保証範囲
- OI-012：モデルの昇格・配信に必要な評価基準

---

## 21. Project Completion Policy

AgenZerは、ScopeOracleの研究成果が完成するまで開発を停止するのではなく、独立した動的解析ツールとしての完成を優先する。

その後、ScopeOracleによる予測機能およびFactoryによるモデル生成・供給機能を段階的に追加する。

新しい先行研究や競合製品の存在のみを理由として、プロジェクト全体の目的を変更しない。

技術的に実現困難な機能については、該当機能の対象範囲または優先度を見直し、プロジェクト全体の方向転換は原則として行わない。

本プロジェクトの完成は、機能数ではなく、定義された受入条件を満たし、実際の動作、有効性および限界を説明できる状態によって判断する。

---

End of Document
