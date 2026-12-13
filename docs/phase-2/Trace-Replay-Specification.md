# Trace Replay Specification

Replay is a view over the ordered JSONL observations already on disk. `TraceReplay` exposes `seek`, `stepForward`, `stepBackward`, `reset`, current event/prefix, and an optional observed-time interval to the next event. The GUI implements these controls as recorded-event playback and cursor selection.

At cursor `k`, only `events[0..k]` are supplied to the state reducer. Later events remain in the selected trace and can be inspected after moving the cursor, but are excluded from the current projection. The API accepts an exact stored sequence and converts it to the ordered cursor index.

Replay does not spawn Codex or any child process, invoke a tool, submit a prompt, write a file, access a URL, mutate the operating system, rewind an external system, or restore private model state. Pause/follow controls only change GUI selection and scrolling. Live monitor recording continues while replay is paused or running.

`observed_at` differences are displayed as observed intervals. Replay does not call them execution durations. Missing or invalid timestamps yield no interval. The GUI playback timer currently uses a fixed 400 ms step; observed-timing playback is not implemented.

The synthetic temporal-integrity test confirms that a state projected at `TOOL_REQUESTED` contains the observed input, leaves output absent, and counts the later post-tool event as excluded.
