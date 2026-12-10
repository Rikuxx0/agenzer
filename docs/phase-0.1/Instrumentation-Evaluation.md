# Instrumentation Evaluation

## Coverage

One actual Codex 0.175.0 noninteractive `exec --json` run was collected through AgenZer. The 9 JSONL lines were normalized and persisted; one `command_execution` start and completion pair shared item ID `item_3` and native thread ID `01a26052-6e1a-7f02-bed2-e947087dffdc`. The event file held 12 records including 3 AgenZer launcher/process lifecycle events. No real Codex Hooks event was captured. This one run is insufficient to estimate general event coverage, latency, duplicate rate, CPU/memory overhead, or missed-event rates. Do not infer metrics from mock tests.

## Implemented capture envelope

The hook adapter supports six documented event names. The `exec --json` adapter records recognized stream event category, source, native thread/turn/item identifiers, observation timestamp, and limited event status metadata. Prompt text, tool command/input, and tool response/output are discarded. The global input cap is 1 MiB; events are capped at 1 MiB. AgenZer JSONL storage remains local with user-only directory/file modes.

## Realistic coverage statement

If manually enabled and trusted, the adapter can observe only events for which Codex invokes the configured hook and supplies the fields. The adapter cannot see tools or actions outside hook coverage, does not infer success from a `PostToolUse` callback, and does not persist the raw event. Hooks are not configured in the current repository or user environment by this agent.
