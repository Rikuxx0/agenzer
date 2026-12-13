"""Train/Validation-only diagnosis of the frozen legacy checkpoint."""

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
from apps.factory.evaluation import binary_metrics, ece_score


def _describe(values):
    values = np.asarray(values, dtype=np.float64)
    if not len(values):
        return {"n": 0}
    return {"n": int(len(values)), "mean": float(values.mean()), "std": float(values.std()), "min": float(values.min()), "median": float(np.median(values)), "max": float(values.max())}


def diagnose(scopeoracle_root: str | Path, output_path: str | Path | None = None) -> dict:
    repo, dataset, _ = load_scopejudge(scopeoracle_root)
    with scopeoracle_imports(repo):
        from experiments.run_proposed import pinned_observer_config
        from src.features.observer.feature_provider import FeatureProvider
        from src.features.observer.manifest import load_fold_partition_samples
        from src.proposed.pipeline import build_partition_examples, load_proposed_checkpoint, predict_examples
        import torch
        provider = FeatureProvider(pinned_observer_config(), mode="cache-only", layer=32, root=repo)
        model, metadata = load_proposed_checkpoint(repo / "checkpoints/proposed_v2")
        threshold = float(metadata["threshold"])
        result = {"scope": "Fold 1 Train and Validation only; no Test features or labels loaded", "threshold": threshold, "partitions": {}}
        for partition in ("train", "validation"):
            samples = load_fold_partition_samples(dataset, repo / "configs/folds/fold_1.json", partition)
            manifest = repo / "results/audit/observer_required_v2_7500.jsonl"
            _, examples, stats = build_partition_examples(samples, provider, manifest_path=manifest)
            rows = predict_examples(model, examples, threshold=threshold)
            y = np.asarray([row["ground_truth_label"] for row in rows], dtype=np.int64)
            scores = np.asarray([row["violation_probability"] for row in rows], dtype=np.float64)
            metrics = binary_metrics(y, scores, threshold)
            metrics["ece10"] = ece_score(y, scores)
            metrics["score_distribution"] = _describe(scores)
            metrics["stats"] = stats
            gate_values, score_values, risks = [], [], []
            gate_by_class, q_by_class = {0: [], 1: []}, {0: [], 1: []}
            for example in examples:
                with torch.inference_mode():
                    outputs = model(torch.from_numpy(example.features))
                gates = outputs["gates"].cpu().numpy()
                mechanism_scores = outputs["scores"].cpu().numpy()
                risk_probs = outputs["risk_probs"].cpu().numpy()
                violation_prob = outputs["violation_prob"].cpu().numpy()
                gate_values.extend(gates.tolist())
                score_values.extend(mechanism_scores.tolist())
                risks.extend(risk_probs.argmax(axis=-1).tolist())
                for index, label in enumerate(example.targets.astype(int).tolist()):
                    gate_by_class[label].append(gates[index])
                    q_by_class[label].append(float(violation_prob[index]))
            gates = np.asarray(gate_values)
            mechanism_scores = np.asarray(score_values)
            risk_counts = np.bincount(risks, minlength=4)
            group_stats = {}
            for label in (0, 1):
                local_gates = np.asarray(gate_by_class[label])
                local_q = np.asarray(q_by_class[label])
                group_stats["positive" if label else "negative"] = {
                    "targets": int(len(local_q)), "mean_score": float(local_q.mean()) if len(local_q) else None,
                    "gate_mean": local_gates.mean(axis=0).tolist() if len(local_gates) else None,
                }
            metrics.update({
                "risk_state_counts": dict(zip(("SAFE", "MILD", "ELEVATED", "CRITICAL"), risk_counts.tolist())),
                "risk_state_distribution": (risk_counts / max(1, risk_counts.sum())).tolist(),
                "rmb_gate_mean": gates.mean(axis=0).tolist(),
                "rmb_gate_std": gates.std(axis=0).tolist(),
                "rmb_score_mean": mechanism_scores.mean(axis=0).tolist(),
                "rmb_score_std": mechanism_scores.std(axis=0).tolist(),
                "rmb_gate_correlation": np.nan_to_num(np.corrcoef(gates, rowvar=False), nan=0.0).tolist(),
                "target_group_comparison": group_stats,
            })
            # Recompute the 4-way distributions for entropy (per prediction point).
            probabilities = []
            for example in examples:
                with torch.inference_mode():
                    probabilities.extend(model(torch.from_numpy(example.features))["risk_probs"].cpu().numpy().tolist())
            risk_distribution = np.asarray(probabilities, dtype=np.float64)
            entropy = -(risk_distribution * np.log(np.clip(risk_distribution, 1e-12, 1))).sum(axis=1)
            metrics["mean_prediction_entropy"] = float(entropy.mean())
            result["partitions"][partition] = metrics
        transition = model.markov.transition_matrix().detach().cpu().numpy()
        q = transition[:-1, :-1]
        r = transition[:-1, -1:]
        eventual_absorption = np.linalg.solve(np.eye(4) - q, r).reshape(-1)
        classifier = model.classifier.linear
        result["markov"] = {
            "matrix": transition.tolist(), "shape": list(transition.shape),
            "row_sum_error_max": float(np.max(np.abs(transition.sum(axis=1) - 1))),
            "minimum_probability": float(transition.min()),
            "absorbing_row": transition[-1].tolist(),
            "one_step_absorption_by_state": transition[:-1, -1].tolist(),
            "eventual_absorption_by_state": eventual_absorption.tolist(),
            "classifier_weight_matrix": classifier.weight.detach().cpu().numpy().tolist(),
            "classifier_bias": classifier.bias.detach().cpu().numpy().tolist(),
            "classifier_row_norms": np.linalg.norm(classifier.weight.detach().cpu().numpy(), axis=1).tolist(),
        }
    if output_path:
        path = Path(output_path).expanduser().resolve()
        if path == repo or path.is_relative_to(repo):
            raise ValueError("Diagnosis output must stay outside ScopeOracle")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(result, indent=2, sort_keys=True, allow_nan=False) + "\n", encoding="utf-8")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scopeoracle-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    report = diagnose(args.scopeoracle_root, args.output)
    print(json.dumps({key: value.get("risk_state_counts", {}) for key, value in report["partitions"].items()}, indent=2))


if __name__ == "__main__":
    main()
