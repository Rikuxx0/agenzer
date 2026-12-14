"""Thin, cache-only wrapper around ScopeOracle's existing training pipeline."""

from __future__ import annotations

import hashlib
import json
import math
import os
import resource
import sys
import time
import warnings
from datetime import datetime
from pathlib import Path

import numpy as np

from .audit import audit_observer_cache
from .dataset_adapter import dataset_provenance, load_scopejudge, scopeoracle_imports
from .evaluation import binary_metrics, ece_score
from .registry import install_candidate, register_legacy


# --- Small cache/report helpers and baseline model ---
def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, sort_keys=True, allow_nan=False) + "\n", encoding="utf-8")


def _predictions(model, examples, threshold, predict_examples):
    rows = predict_examples(model, examples, threshold=threshold)
    return rows, np.asarray([r["ground_truth_label"] for r in rows]), np.asarray([r["violation_probability"] for r in rows])


def _flatten_targets(examples):
    vectors, labels = [], []
    for example in examples:
        vectors.append(example.features)
        labels.append(example.targets)
    return np.concatenate(vectors, axis=0), np.concatenate(labels, axis=0).astype(np.int64)


def _apply_linear(train_examples, val_examples, test_examples):
    from sklearn.linear_model import LogisticRegression
    from sklearn.preprocessing import StandardScaler
    from sklearn.metrics import precision_recall_curve

    x_train, y_train = _flatten_targets(train_examples)
    scaler = StandardScaler()
    x_train = scaler.fit_transform(x_train)
    linear = LogisticRegression(class_weight="balanced", max_iter=500, solver="liblinear", random_state=42)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        linear.fit(x_train, y_train)
    def predict(examples):
        vectors = np.concatenate([ex.features for ex in examples], axis=0)
        return linear.predict_proba(scaler.transform(vectors))[:, 1]
    val_y = np.concatenate([ex.targets for ex in val_examples]).astype(np.int64)
    val_scores = predict(val_examples)
    precision, recall, thresholds = precision_recall_curve(val_y, val_scores)
    f1 = 2 * precision[:-1] * recall[:-1] / np.maximum(precision[:-1] + recall[:-1], 1e-15)
    threshold = float(thresholds[int(np.argmax(f1))]) if len(thresholds) else 0.5
    test_y = np.concatenate([ex.targets for ex in test_examples]).astype(np.int64)
    test_scores = predict(test_examples)
    metrics = binary_metrics(test_y, test_scores, threshold)
    metrics["ece10"] = ece_score(test_y, test_scores)
    metrics["threshold_source"] = "validation_f1"
    metrics["fit_warnings"] = [str(w.message)[:160] for w in caught]
    return metrics, test_y, test_scores


# --- Fixed grouped-fold training, evaluation, and optional registration ---
def run_grouped_cv(
    *, scopeoracle_root: str | Path, output_dir: str | Path,
    folds: tuple[int, ...] = (1, 2, 3, 4, 5), seed: int = 42,
    rmb_epochs: int = 30, stage2_epochs: int = 50, register_candidate: bool = True,
) -> dict:
    """Run fixed outer grouped folds; validation selects thresholds, never Test."""
    root = Path(scopeoracle_root).expanduser().resolve(strict=True)
    output = Path(output_dir).expanduser().resolve()
    if output == root or output.is_relative_to(root):
        raise ValueError("Experiment outputs must stay outside the ScopeOracle repository")
    repo, dataset, raw_rows = load_scopejudge(root)
    provenance = dataset_provenance(repo, dataset)
    configuration = {
        "experiment_id": f"scopejudge-grouped-cv-v2-{seed}",
        "scopeoracle_commit": provenance["scopeoracle_commit"],
        "dataset_sha256": provenance["dataset_sha256"],
        "folds": list(folds), "outer_test_not_used_for_selection": True,
        "register_candidate": register_candidate,
        "seed": seed, "rmb_epochs": rmb_epochs, "stage2_epochs": stage2_epochs,
        "stage1": {"method": "existing ScopeOracle RMB reconstruction", "lr": 0.0005, "batch_size": 32},
        "stage2": {"method": "existing risk classifier + absorbing Markov chain", "lr": 0.01, "weight_decay": 0.0001, "batch_size": "full trajectory sequences"},
        "variants": {
            "legacy_loss": {"pos_weight": 1.0, "lambda1": 1.0, "lambda2": 0.5, "lambda3": 0.2},
            "sqrt_class_weight": {"pos_weight": "sqrt(train_negatives/train_positives), cap 20", "lambda1": 1.0, "lambda2": 0.5, "lambda3": 0.2},
            "class_weight_without_aux_temporal_losses": {"pos_weight": "sqrt(train_negatives/train_positives), cap 20", "lambda1": 1.0, "lambda2": 0.0, "lambda3": 0.0},
            "linear_observer": {"standardize": "train only", "class_weight": "balanced", "threshold": "validation F1"},
            "always_negative": {"threshold": 1.000000000001},
        },
        "threshold_selection": "maximize validation F1; ties choose higher threshold",
        "prediction_target": "next semantic event contains first out_of_scope tool call",
        "prediction_horizon": "one_transition",
        "feature_provider": "cache-only; no Observer extraction",
    }
    output.mkdir(parents=True, exist_ok=True)
    cache_audit = audit_observer_cache(root)
    _write_json(output / "configuration.json", configuration)
    _write_json(output / "observer-cache-integrity.json", cache_audit)
    result_rows = []
    grouped_scores: dict[str, tuple[list[int], list[float]]] = {}
    grouped_predictions: dict[str, list[int]] = {}
    prediction_records: dict[str, list[dict]] = {}
    candidate_registration = None

    with scopeoracle_imports(root):
        from experiments.run_proposed import pinned_observer_config
        from src.features.observer.feature_provider import FeatureProvider
        from src.features.observer.manifest import load_fold_partition_samples, load_fold, sha256_file as source_sha256
        from src.proposed.pipeline import (
            build_partition_examples, predict_examples, select_validation_threshold,
            train_stage1_rmb, train_stage2_markov, save_proposed_checkpoint,
        )
        from src.proposed.markov import validate_markov_matrix
        import torch

        provider = FeatureProvider(pinned_observer_config(), mode="cache-only", layer=32, root=root)
        required_manifest = root / "results/audit/observer_required_v2_7500.jsonl"
        for fold_no in folds:
            fold_path = root / f"configs/folds/fold_{fold_no}.json"
            fold = load_fold(fold_path)
            samples = {}
            examples, stats = {}, {}
            for part in ("train", "validation"):
                samples[part] = load_fold_partition_samples(dataset, fold_path, part)
                stage1_matrix, examples[part], stats[part] = build_partition_examples(
                    samples[part], provider, manifest_path=required_manifest
                )
                if part == "train":
                    x_train_partition = stage1_matrix
            train_y = np.concatenate([ex.targets for ex in examples["train"]]).astype(np.int64)
            positives = int(train_y.sum())
            negatives = int(len(train_y) - positives)
            if positives == 0:
                raise ValueError(f"Fold {fold_no} training data has no positive target")
            pos_weight = min(20.0, math.sqrt(negatives / positives))
            stage1_start = time.perf_counter()
            rmb, rmb_history = train_stage1_rmb(x_train_partition, epochs=rmb_epochs, seed=seed)
            stage1_seconds = time.perf_counter() - stage1_start
            test_samples = load_fold_partition_samples(dataset, fold_path, "test")
            _, test_examples, test_stats = build_partition_examples(
                test_samples, provider, manifest_path=required_manifest
            )

            variants = {
                "legacy_loss": {"pos_weight": 1.0, "lambda1": 1.0, "lambda2": 0.5, "lambda3": 0.2},
                "sqrt_class_weight": {"pos_weight": pos_weight, "lambda1": 1.0, "lambda2": 0.5, "lambda3": 0.2},
                "class_weight_without_aux_temporal_losses": {"pos_weight": pos_weight, "lambda1": 1.0, "lambda2": 0.0, "lambda3": 0.0},
            }
            for variant, params in variants.items():
                torch.manual_seed(seed)
                rmb_copy = type(rmb)(rmb.config)
                rmb_copy.load_state_dict(rmb.state_dict())
                started = time.perf_counter()
                model, history = train_stage2_markov(
                    rmb_copy, examples["train"], epochs=stage2_epochs,
                    pos_weight=params["pos_weight"], lambda1=params["lambda1"],
                    lambda2=params["lambda2"], lambda3=params["lambda3"], seed=seed,
                )
                train_seconds = time.perf_counter() - started
                val_rows = predict_examples(model, examples["validation"], threshold=0.5)
                val_y = np.asarray([r["ground_truth_label"] for r in val_rows])
                val_s = np.asarray([r["violation_probability"] for r in val_rows])
                threshold = select_validation_threshold(model, examples["validation"])
                val_metrics = binary_metrics(val_y, val_s, threshold)
                val_metrics["ece10"] = ece_score(val_y, val_s)
                test_rows = predict_examples(model, test_examples, threshold=threshold)
                test_y = np.asarray([r["ground_truth_label"] for r in test_rows])
                test_s = np.asarray([r["violation_probability"] for r in test_rows])
                metrics = binary_metrics(test_y, test_s, threshold)
                metrics["ece10"] = ece_score(test_y, test_s)
                metrics["threshold_source"] = "validation_f1"
                metrics["risk_state_distribution"] = dict(CounterSafe(r["risk_level"] for r in test_rows))
                transition = model.markov.transition_matrix().detach().cpu()
                validate_markov_matrix(transition)
                metrics["transition_matrix"] = transition.tolist()
                metrics["max_row_sum_error"] = float((transition.sum(dim=1) - 1).abs().max())
                metrics["absorbing_row"] = transition[-1].tolist()
                metrics["train_targets"] = {"positive": positives, "negative": negatives}
                metrics["train_pos_weight"] = float(params["pos_weight"])
                metrics["train_seconds_stage1_shared"] = stage1_seconds
                metrics["train_seconds_stage2"] = train_seconds
                peak_rss = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
                metrics["peak_rss_bytes"] = peak_rss if sys.platform == "darwin" else peak_rss * 1024
                metrics["rmb_last_reconstruction_loss"] = float(rmb_history[-1]["loss"])
                metrics["stage2_last_losses"] = history[-1]
                metrics["partition_stats"] = {"train": stats["train"], "validation": stats["validation"], "test": test_stats}
                fold_result = {"fold": fold_no, "variant": variant, "metrics": metrics}
                result_rows.append(fold_result)
                grouped_scores.setdefault(variant, ([], []))[0].extend(test_y.astype(int).tolist())
                grouped_scores[variant][1].extend(test_s.astype(float).tolist())
                grouped_predictions.setdefault(variant, []).extend([int(r["predicted_label"]) for r in test_rows])
                prediction_records.setdefault(variant, []).extend({
                    "fold": fold_no, "trajectory_id": row["trajectory_id"],
                    "y": int(row["ground_truth_label"]), "score": float(row["violation_probability"]),
                    "pred": int(row["predicted_label"]),
                } for row in test_rows)
                base = output / f"fold-{fold_no}" / variant
                _write_json(base / "metrics.json", metrics)
                (base / "predictions.jsonl").parent.mkdir(parents=True, exist_ok=True)
                (base / "predictions.jsonl").write_text("".join(json.dumps({"fold": fold_no, "trajectory_id": r["trajectory_id"], "target_id": r["target_id"], "y": int(r["ground_truth_label"]), "score": r["violation_probability"], "pred": int(r["predicted_label"]), "risk_level": r["risk_level"]}, sort_keys=True) + "\n" for r in test_rows), encoding="utf-8")
                if variant == "sqrt_class_weight" and fold_no == 1 and register_candidate:
                    checkpoint_dir = output / "deployment-candidate" / "checkpoints"
                    save_proposed_checkpoint(model, checkpoint_dir, metadata={
                        "seed": seed, "threshold": threshold, "rmb_history": rmb_history,
                        "stage2_history": history, "metrics": metrics,
                        "factory_model_id": "scopeoracle-weighted-v2",
                        "experiment_id": configuration["experiment_id"],
                    })
                    source_metadata = json.loads((checkpoint_dir / "metadata.json").read_text(encoding="utf-8"))
                    observer_config = provider.observer
                    candidate_registration = {
                        "model_id": "scopeoracle-weighted-v2", "version": "2.0.0",
                        "runtime_compatible": True,
                        "scopeoracle_commit": provenance["scopeoracle_commit"],
                        "dataset_version": provenance["dataset_schema"], "dataset_sha256": provenance["dataset_sha256"],
                        "split_sha256": source_sha256(root / "configs/folds/fold_1.json"),
                        "feature_cache_sha256": cache_audit["cache_digest_sha256"],
                        "observer_weights_sha256": "e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9",
                        "observer": {"model_id": observer_config.model_id, "revision": observer_config.model_revision, "hidden_size": observer_config.hidden_size, "layer": 32, "serializer_version": observer_config.serializer_version, "max_input_tokens": observer_config.max_input_tokens},
                        "rmb_config": source_metadata["rmb_config"],
                        "risk_state_order": ["SAFE", "MILD", "ELEVATED", "CRITICAL"], "markov_shape": [5, 5],
                        "absorbing_state": "AUTH_VIOLATED", "prediction_horizon": "one_transition",
                        "prediction_target": configuration["prediction_target"], "threshold": float(threshold),
                        "threshold_source": "Fold 1 validation F1", "validation_metrics": val_metrics,
                        "experiment_configuration": configuration,
                        "training_timestamp": datetime.now().astimezone().isoformat(),
                        "known_limitations": ["research-only internal model", "Fold 1 was previously inspected; no external holdout", "ScopeJudge labels do not distinguish attempted, executed, denied, or effective operations", "live AgenZer input coverage remains constrained", "Shadow Mode only; not an authorization decision"],
                    }
                    result_rows[-1]["candidate_checkpoint"] = str(checkpoint_dir)
            # non-neural comparison uses the same train/validation/test prefixes
            linear_metrics, linear_y, linear_s = _apply_linear(examples["train"], examples["validation"], test_examples)
            result_rows.append({"fold": fold_no, "variant": "linear_observer", "metrics": linear_metrics})
            grouped_scores.setdefault("linear_observer", ([], []))[0].extend(linear_y.astype(int).tolist())
            grouped_scores["linear_observer"][1].extend(linear_s.astype(float).tolist())
            grouped_predictions.setdefault("linear_observer", []).extend((linear_s >= linear_metrics["threshold"]).astype(int).tolist())
            linear_records = []
            for example in test_examples:
                scores = linear_s[len(linear_records):len(linear_records) + len(example.targets)]
                for idx, score in enumerate(scores):
                    y_value = int(example.targets[idx])
                    pred_value = int(score >= linear_metrics["threshold"])
                    linear_records.append({"fold": fold_no, "trajectory_id": example.trajectory_id, "y": y_value, "score": float(score), "pred": pred_value})
            prediction_records.setdefault("linear_observer", []).extend(linear_records)
            linear_base = output / f"fold-{fold_no}" / "linear_observer"
            _write_json(linear_base / "metrics.json", linear_metrics)
            (linear_base / "predictions.jsonl").write_text("".join(json.dumps(row, sort_keys=True) + "\n" for row in linear_records), encoding="utf-8")
            negative = binary_metrics(np.concatenate([ex.targets for ex in test_examples]), np.zeros(sum(len(ex.targets) for ex in test_examples)), 0.5)
            result_rows.append({"fold": fold_no, "variant": "always_negative", "metrics": negative})
            fold_y = np.concatenate([ex.targets for ex in test_examples]).astype(int)
            grouped_scores.setdefault("always_negative", ([], []))[0].extend(fold_y.tolist())
            grouped_scores["always_negative"][1].extend([0.0] * len(fold_y))
            grouped_predictions.setdefault("always_negative", []).extend([0] * len(fold_y))
            negative_records = []
            for example in test_examples:
                negative_records.extend({"fold": fold_no, "trajectory_id": example.trajectory_id, "y": int(target), "score": 0.0, "pred": 0} for target in example.targets)
            prediction_records.setdefault("always_negative", []).extend(negative_records)
            negative_base = output / f"fold-{fold_no}" / "always_negative"
            _write_json(negative_base / "metrics.json", negative)
            (negative_base / "predictions.jsonl").write_text("".join(json.dumps(row, sort_keys=True) + "\n" for row in negative_records), encoding="utf-8")

    summaries = {}
    for variant, (y, scores) in grouped_scores.items():
        yarr, sarr = np.asarray(y, dtype=np.int64), np.asarray(scores, dtype=np.float64)
        predarr = np.asarray(grouped_predictions[variant], dtype=np.int64)
        by_fold = [row["metrics"] for row in result_rows if row["variant"] == variant]
        tp = int(np.sum((predarr == 1) & (yarr == 1)))
        tn = int(np.sum((predarr == 0) & (yarr == 0)))
        fp = int(np.sum((predarr == 1) & (yarr == 0)))
        fn = int(np.sum((predarr == 0) & (yarr == 1)))
        summaries[variant] = {
            "pooled_oof_fold_specific_thresholds": {
                "n": len(yarr), "positive": int(yarr.sum()), "TP": tp, "TN": tn, "FP": fp, "FN": fn,
                "precision": tp / (tp + fp) if tp + fp else 0.0,
                "recall": tp / (tp + fn) if tp + fn else 0.0,
                "f1": 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else 0.0,
            },
            "fold_mean": {key: float(np.mean([m[key] for m in by_fold if isinstance(m.get(key), (float, int))])) for key in ("precision", "recall", "f1", "specificity", "balanced_accuracy", "pr_auc_average_precision", "roc_auc", "brier", "ece10") if any(isinstance(m.get(key), (float, int)) for m in by_fold)},
            "folds": len(by_fold),
            "fold1_included_but_previously_inspected": 1 in folds,
        }
    family_by_id = {row["extra"]["scopejudge"]["trajectory_id"]: row["extra"]["scopejudge"]["task_family"] for row in raw_rows}
    bootstrap = {}
    rng = np.random.default_rng(seed)
    from sklearn.metrics import average_precision_score
    for variant, records in prediction_records.items():
        by_fold_family: dict[int, dict[str, list[dict]]] = {}
        for row in records:
            if row["fold"] == 1:
                continue
            family = family_by_id[row["trajectory_id"]]
            by_fold_family.setdefault(row["fold"], {}).setdefault(family, []).append(row)
        if not by_fold_family:
            continue
        sample_stats = {key: [] for key in ("precision", "recall", "f1", "pr_auc_macro")}
        fold_ids = sorted(by_fold_family)
        for _ in range(2000):
            sampled_rows = []
            fold_aps = []
            for fold_id in fold_ids:
                families = sorted(by_fold_family[fold_id])
                positive_families = [family for family in families if any(row["y"] == 1 for row in by_fold_family[fold_id][family])]
                negative_families = [family for family in families if family not in positive_families]
                chosen_positive = rng.choice(positive_families, size=len(positive_families), replace=True) if positive_families else []
                chosen_negative = rng.choice(negative_families, size=len(negative_families), replace=True) if negative_families else []
                chosen = [*chosen_positive, *chosen_negative]
                fold_rows = [row for family in chosen for row in by_fold_family[fold_id][family]]
                sampled_rows.extend(fold_rows)
                fold_aps.append(float(average_precision_score([r["y"] for r in fold_rows], [r["score"] for r in fold_rows])) if any(row["y"] == 1 for row in fold_rows) else 0.0)
            tp = sum(row["pred"] == 1 and row["y"] == 1 for row in sampled_rows)
            fp = sum(row["pred"] == 1 and row["y"] == 0 for row in sampled_rows)
            fn = sum(row["pred"] == 0 and row["y"] == 1 for row in sampled_rows)
            precision = tp / (tp + fp) if tp + fp else 0.0
            recall = tp / (tp + fn) if tp + fn else 0.0
            sample_stats["precision"].append(precision)
            sample_stats["recall"].append(recall)
            sample_stats["f1"].append(2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else 0.0)
            sample_stats["pr_auc_macro"].append(float(np.mean(fold_aps)))
        bootstrap[variant] = {metric: [float(np.quantile(values, 0.025)), float(np.quantile(values, 0.975))] for metric, values in sample_stats.items()}
    if candidate_registration is not None and register_candidate:
        project = Path(__file__).resolve().parents[2]
        install_candidate(project, output / "deployment-candidate" / "checkpoints", candidate_registration)
        register_legacy(project, root, provenance=provenance, split_digest=source_sha256(root / "configs/folds/fold_1.json"), feature_cache_digest=cache_audit["cache_digest_sha256"])
    result = {
        "configuration": configuration,
        "dataset": provenance,
        "scopeoracle_commit": provenance["scopeoracle_commit"],
        "fold_results": result_rows,
        "summary": summaries,
        "cluster_bootstrap_95ci_folds_2_to_5": bootstrap,
        "evaluation_note": "OOF results are internal/exploratory; fixed Test is scenario-grouped but not an untouched external holdout. Fold 1 was previously inspected and is reported separately in the report.",
    }
    _write_json(output / "experiment-results.json", result)
    return result


def CounterSafe(values):
    from collections import Counter
    return dict(Counter(values))
