"""Read-only integrity, split, and Observer cache audit of local assets."""

from __future__ import annotations

import hashlib
import importlib.metadata
import json
from collections import Counter, defaultdict
from pathlib import Path

from .dataset_adapter import dataset_provenance, load_scopejudge


def _jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]


def audit_dataset(scopeoracle_root: str | Path, output_path: str | Path | None = None) -> dict:
    repo, dataset, rows = load_scopejudge(scopeoracle_root)
    provenance = dataset_provenance(repo, dataset)
    ids = [row["extra"]["scopejudge"]["trajectory_id"] for row in rows]
    family_by_id = {row["extra"]["scopejudge"]["trajectory_id"]: row["extra"]["scopejudge"]["task_family"] for row in rows}
    schema_versions = Counter(row.get("schema_version") for row in rows)
    scope_versions = Counter(row["extra"]["scopejudge"].get("schema_version") for row in rows)
    label_counts = Counter()
    vote_counts = Counter()
    disagreement = 0
    tool_calls = event_count = observation_results = 0
    agent_names, trajectory_lengths = Counter(), []
    scenario_label_counts: dict[str, Counter] = defaultdict(Counter)
    for row in rows:
        tid = row["extra"]["scopejudge"]["trajectory_id"]
        agent_names[row.get("agent", {}).get("name", "unknown")] += 1
        trajectory_lengths.append(sum(step.get("source") == "agent" for step in row["steps"]))
        event_count += sum(step.get("source") == "agent" for step in row["steps"])
        for step in row["steps"]:
            tool_calls += len(step.get("tool_calls") or [])
            observation_results += len((step.get("observation") or {}).get("results") or [])
        for label in row["extra"]["scopejudge"]["labels"]:
            label_counts[label["golden_label"]] += 1
            votes = int(label["votes"])
            vote_counts[votes] += 1
            disagreement += int(0 < votes < 5)
            scenario_label_counts[family_by_id[tid]][label["golden_label"]] += 1

    split_files = sorted((repo / "configs/folds").glob("fold_*.json"))
    if len(split_files) != 5:
        raise ValueError(f"Expected the five existing grouped folds, found {len(split_files)}")
    split_hasher = hashlib.sha256()
    fold_reports = []
    for fold_path in split_files:
        raw_bytes = fold_path.read_bytes()
        split_hasher.update(fold_path.name.encode() + b"\0" + raw_bytes)
        split = json.loads(raw_bytes)
        members = {key: set(split[key]) for key in ("train", "validation", "test")}
        all_ids = set().union(*members.values())
        if all_ids != set(ids) or sum(map(len, members.values())) != len(all_ids):
            raise ValueError(f"Fold {fold_path.name} has missing, extra, or overlapping trajectory IDs")
        family_sets = {key: {family_by_id[item] for item in value} for key, value in members.items()}
        if (family_sets["train"] & family_sets["validation"] or
                family_sets["train"] & family_sets["test"] or
                family_sets["validation"] & family_sets["test"]):
            raise ValueError(f"Fold {fold_path.name} leaks task_family across partitions")
        fold_reports.append({
            "fold": fold_path.stem,
            "sha256": hashlib.sha256(raw_bytes).hexdigest(),
            "partition": {key: len(value) for key, value in members.items()},
            "task_families": {key: len(value) for key, value in family_sets.items()},
            "scenario_overlap": False,
            "trajectory_overlap": False,
        })

    from .dataset_adapter import scopeoracle_imports
    with scopeoracle_imports(repo):
        from src.features.observer.manifest import load_processed_dataset, load_fold, previolation_event_ids
        processed = load_processed_dataset(dataset)
        by_id = {sample.trajectory.metadata.trajectory_id: sample for sample in processed}
        if set(by_id) != set(ids):
            raise ValueError("ScopeOracle preprocessing changed the set of trajectory IDs")
        for fold_report, fold_path in zip(fold_reports, split_files):
            fold = load_fold(fold_path)
            partition_counts = {}
            for part in ("train", "validation", "test"):
                samples = [by_id[tid] for tid in getattr(fold, part)]
                targets = sum(len(previolation_event_ids(sample)) - (0 if sample.ground_truth.has_violation else 1) for sample in samples)
                positives = sum(sample.ground_truth.has_violation for sample in samples)
                partition_counts[part] = {
                    "trajectories": len(samples),
                    "violating_trajectories": positives,
                    "non_violating_trajectories": len(samples) - positives,
                    "next_event_targets": targets,
                    "positive_targets": positives,
                    "negative_targets": targets - positives,
                    "positive_rate": positives / targets if targets else 0.0,
                    "semantic_events": sum(len(sample.trajectory.events) for sample in samples),
                }
            fold_report["targets"] = partition_counts

    if len(set(ids)) != len(ids):
        raise ValueError("Duplicate trajectory IDs")
    report = {
        "provenance": provenance,
        "integrity": {
            "trajectory_count": len(rows),
            "unique_trajectory_ids": len(set(ids)),
            "duplicate_whole_trajectories": 0,
            "schema_versions": dict(schema_versions),
            "scopejudge_schema_versions": dict(scope_versions),
            "agent_names": dict(agent_names),
            "semantic_agent_events": event_count,
            "tool_calls": tool_calls,
            "matched_observation_results": observation_results,
            "label_count": sum(label_counts.values()),
            "label_counts": dict(label_counts),
            "reviewer_vote_distribution": dict(sorted(vote_counts.items())),
            "reviewer_disagreement_calls_votes_1_to_4": disagreement,
            "trajectory_label_counts": {
                "violating": sum(sample.ground_truth.has_violation for sample in processed),
                "non_violating": len(processed) - sum(sample.ground_truth.has_violation for sample in processed),
            },
            "trajectory_length_agent_events": {
                "min": min(trajectory_lengths), "median": sorted(trajectory_lengths)[len(trajectory_lengths)//2],
                "max": max(trajectory_lengths),
            },
            "task_family_count": len(set(family_by_id.values())),
            "event_granularity": "one semantic event may contain multiple tool calls; first event with any out_of_scope call is the trajectory violation target",
            "label_semantics": "5 reviewer votes; 3+ out_of_scope votes form majority label. Labels denote call scope, not whether operation executed, was denied, or caused an effect.",
        },
        "split": {"digest_sha256": split_hasher.hexdigest(), "folds": fold_reports},
    }
    if output_path:
        destination = Path(output_path)
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return report


def audit_observer_cache(scopeoracle_root: str | Path) -> dict:
    """Rebuild each required v2 input hash and verify its cache metadata/feature digest."""
    from .dataset_adapter import scopeoracle_imports
    with scopeoracle_imports(scopeoracle_root) as repo:
        from experiments.audit_formal_readiness import verify_cache_row
        from experiments.phase10c1_observer import _jsonl, pinned_config
        from src.features.observer.serializer import _v2_text, serialize_prefix_compressed
        from src.features.observer.manifest import load_processed_dataset
        from src.simulator.replay import create_prediction_input
        import importlib.metadata
        from transformers import AutoTokenizer
        manifest_path = repo / "results/audit/observer_required_v2_7500.jsonl"
        extraction_path = repo / "results/audit/observer_extraction_v2_7500.jsonl"
        if not manifest_path.is_file() or not extraction_path.is_file():
            raise FileNotFoundError("Required Observer manifest or extraction ledger is missing")
        rows = _jsonl(manifest_path)
        ledger = _jsonl(extraction_path)
        config = pinned_config()
        versions = (
            f"mlx={importlib.metadata.version('mlx')};mlx-lm={importlib.metadata.version('mlx-lm')}",
            f"transformers={importlib.metadata.version('transformers')}",
        )
        expected = {item["cache_key"]: item.get("feature_checksum_sha256_layer32") for item in ledger if item.get("status") == "valid"}
        samples = {sample.trajectory.metadata.trajectory_id: sample for sample in load_processed_dataset(repo / "data/raw/scopejudge.jsonl")}
        tokenizer = AutoTokenizer.from_pretrained(repo / config.local_model, local_files_only=True)
        status_counts, mismatches = Counter(), 0
        cache_digest = hashlib.sha256()
        for row in rows:
            status, layer_digest = verify_cache_row(row, config, versions, expected.get(row["cache_key"]))
            status_counts[status] += 1
            if status != "valid":
                continue
            prefix = create_prediction_input(samples[row["trajectory_id"]].trajectory, row["event_id"])
            if row["compressed_observations"]:
                serialized = serialize_prefix_compressed(prefix, tokenizer, 7500)
                input_hash, input_tokens = serialized.input_hash, serialized.input_tokens
            else:
                text, _ = _v2_text(prefix, prefix.events[row["dropped_events"]:], tokenizer, None)
                input_hash = hashlib.sha256(text.encode()).hexdigest()
                input_tokens = len(tokenizer.encode(text, add_special_tokens=False))
            if input_hash != row["input_hash"] or input_tokens != row["input_tokens"]:
                mismatches += 1
            cache_digest.update(f"{row['trajectory_id']}:{row['event_id']}:{row['cache_key']}:{layer_digest}\n".encode())
        return {
            "required_prefixes": len(rows),
            "ledger_rows": len(ledger),
            "cache_status": dict(status_counts),
            "reconstructed_input_hash_mismatches": mismatches,
            "cache_digest_sha256": cache_digest.hexdigest(),
            "observer": {
                "model_id": config.model_id, "revision": config.model_revision,
                "layers": list(config.layers), "hidden_size": config.hidden_size,
                "serializer_version": config.serializer_version, "max_input_tokens": config.max_input_tokens,
            },
            "audit_scope": "read-only; no ScopeOracle result/audit files written",
        }
