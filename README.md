# AgenZer

[日本語ガイド](docs/Getting-Started.ja.md) · [Documentation](docs/README.md) · [Attack Path Graph](docs/Attack-Path-Graph.md) · [Architecture](docs/Architecture.md) · [Security](SECURITY.md)

AgenZer is a dynamic analysis debugger that integrates AI agent behavior monitoring, prediction of dangerous behavior, and visualization of attack paths to proactively prevent AI security incidents.

It records local traces of Codex CLI sessions. Keep working in the native Codex terminal and use the browser Debugger to inspect tool calls, results, optional predictions, and an evidence-grounded Attack Path Graph. Replay lets you review recorded steps without running tools again.

**Research preview.** ScopeOracle estimates risk from completed events. A threshold crossing is experimental evidence. It cannot establish an authorization violation or guarantee that an operation will be stopped.

## Start a session

You need Node.js 20+ and the official Codex CLI on your `PATH`. For the interactive App Server integration, this checkout recognizes Codex CLI `0.177.3`, `0.177.4`, and `0.179.0`. Other versions may record only session and process events.

From the AgenZer checkout, run this once.

```sh
./scripts/install.sh
```

The script links `~/.local/bin/agenzer` to this checkout. Keep the checkout in place and add the link directory to your `PATH` if needed. Set `AGENZER_BIN_DIR` to choose another directory. Run `./scripts/uninstall.sh` from the same checkout to remove the link.

Open two terminals in the **same project directory**.

| Terminal | Command | What to do |
| --- | --- | --- |
| 1 | `agenzer` | Open the local Debugger. Leave it running. Choose **Settings / 設定** if you want predictions. |
| 2 | `agenzer codex` | Use Codex as usual. Select the new session in the Debugger and open **Trace / 実行履歴**. |

A fresh configuration records metadata with prediction disabled. You can start Codex first and inspect the saved session later. Settings changes apply to **new sessions**.

## Explore the Attack Path Graph

In the Debugger, select a session, open **Graph / 行動グラフ**, and choose **Attack paths / 攻撃経路** under **Graph mode / グラフの表示**. Use the Thread and Turn selectors and the evidence filters to inspect recorded actions, reported results, Model B count findings, and observation gaps. Select a node or edge to inspect its supporting events.

The graph is built from saved session events and is read-only. An observed sequence or count finding does not prove a causal attack transition or a successful attack. Resource targets and dependencies without structured evidence remain unresolved. See the [Attack Path Graph guide](docs/Attack-Path-Graph.md) for supported sources, limits, and graph semantics.

## Choose what to record

| Goal | Setup |
| --- | --- |
| Inspect events only | Start with the default configuration. |
| Try the prediction UI | With Python 3 available, select **Mock Engine** and save. Synthetic results appear in the Debugger. Normal Mock sessions cannot trigger automatic interruption or OS alerts. |
| Run ScopeOracle locally | Prepare the [model environment](docs/README.md#scopeoracle-setup). In **Authorization Context / 認可条件**, supply the project's constraints and user intent. Select **ScopeOracle**, consent to Detailed Capture and save. |

The Authorization Context belongs to the exact project directory. Missing inputs can make ScopeOracle unavailable. AgenZer does not silently switch to Mock.

## Understand alerts and interruptions

**Automatic Interruption (Experimental)** defaults to **OFF**. Enabling it requires ScopeOracle and explicit confirmation. Switching predictors clears the opt-in. An eligible prediction can interrupt a running Turn, including legitimate work. Completed actions and partial side effects remain.

**OS Notifications** can send a live ScopeOracle warning even when automatic interruption is off. A separate interruption notice requires a matching interrupted Turn after AgenZer's request. Mock predictions and late results stay local. Use **Settings → Send test notification** to [check macOS delivery](docs/prediction-quality/Native-Notification-Diagnosis.md) independently. OS submission, banner display and click-through are verified separately.

## Data and limits

- Detailed Capture can include prompts and tool output. Redaction is best effort. Review traces before sharing them. Automatic session pruning is not implemented.
- The Debugger uses authenticated loopback access. The Engine uses a private local Unix socket. Other processes running as the same user are outside this isolation boundary.
- Codex sandbox and approval policies still apply. Observation gaps, unsupported inputs and inference latency limit coverage. An unavailable prediction says nothing about safety.

See the [documentation index](docs/README.md) for troubleshooting, storage paths, research results and design documents. [CHANGELOG](CHANGELOG.md) records release history.

## License

AgenZer source is available under the [MIT License](LICENSE). ScopeOracle model assets and datasets are distributed separately. See [third-party notices](THIRD_PARTY_NOTICES.md).
