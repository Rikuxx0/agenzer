"""Reproduce the fixed legacy Fold 1 predictions without training or source writes."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.dont_write_bytecode = True
PROJECT = Path(__file__).resolve().parents[2]
if str(PROJECT) not in sys.path:
    sys.path.insert(0, str(PROJECT))

from apps.factory.dataset_adapter import load_scopejudge, scopeoracle_imports
from apps.factory.evaluation import binary_metrics


def reproduce(scopeoracle_root: str | Path, output_path: str | Path | None = None) -> dict:
    repo, dataset, _ = load_scopejudge(scopeoracle_root)
    if output_path is not None:
        destination = Path(output_path).expanduser().resolve()
        if destination == repo or destination.is_relative_to(repo):
            raise ValueError("Reproduction output must remain outside ScopeOracle")
    with scopeoracle_imports(repo):
        from experiments.run_proposed import pinned_observer_config
        from src.features.observer.feature_provider import FeatureProvider
        from src.features.observer.manifest import load_fold_partition_samples
        from src.proposed.pipeline import build_partition_examples, load_proposed_checkpoint, predict_examples
        root = repo
        provider = FeatureProvider(pinned_observer_config(), mode="cache-only", layer=32, root=root)
        samples = load_fold_partition_samples(dataset, root / "configs/folds/fold_1.json", "test")
        required = root / "results/audit/observer_required_v2_7500.jsonl"
        _, examples, _stats = build_partition_examples(samples, provider, manifest_path=required)
        model, metadata = load_proposed_checkpoint(root / "checkpoints/proposed_v2")
        threshold = float(metadata["threshold"])
        actual = predict_examples(model, examples, threshold=threshold)
    reference = [json.loads(line) for line in (repo / "results/predictions.jsonl").read_text(encoding="utf-8").splitlines() if line]
    if len(actual) != 561 or len(reference) != len(actual):
        raise ValueError("Legacy Fold 1 prediction count differs from the fixed 561-target baseline")
    if [row["target_id"] for row in actual] != [row["target_id"] for row in reference]:
        raise ValueError("Legacy Fold 1 prediction target IDs differ")
    differences = [abs(float(a["violation_probability"]) - float(b["violation_probability"])) for a, b in zip(actual, reference)]
    classification_mismatches = sum(int(a["predicted_label"] != b["predicted_label"]) for a, b in zip(actual, reference))
    y = [int(row["ground_truth_label"]) for row in actual]
    score = [float(row["violation_probability"]) for row in actual]
    report = {
        "checkpoint_sha256": __import__("hashlib").sha256((root / "checkpoints/proposed_v2/model.safetensors").read_bytes()).hexdigest(),
        "threshold": threshold,
        "prediction_count": len(actual),
        "reference_file": str(root / "results/predictions.jsonl"),
        "target_ids_match": True,
        "maximum_absolute_score_difference": max(differences, default=0.0),
        "classification_mismatches": classification_mismatches,
        "metrics": binary_metrics(y, score, threshold),
        "scope": "reproduction only; Test did not select architecture, loss, threshold, or model",
    }
    if output_path is not None:
        target = Path(output_path).expanduser().resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scopeoracle-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(reproduce(args.scopeoracle_root, args.output), indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
