"""Metrics shared by the research runner and its reports."""

from __future__ import annotations

import numpy as np


def binary_metrics(y_true, y_score, threshold: float) -> dict:
    y = np.asarray(y_true, dtype=np.int64)
    score = np.asarray(y_score, dtype=np.float64)
    pred = score >= float(threshold)
    tp = int(np.sum(pred & (y == 1)))
    tn = int(np.sum(~pred & (y == 0)))
    fp = int(np.sum(pred & (y == 0)))
    fn = int(np.sum(~pred & (y == 1)))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    specificity = tn / (tn + fp) if tn + fp else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    positives = int(y.sum())
    if positives and positives < len(y):
        from sklearn.metrics import average_precision_score, roc_auc_score

        pr_auc = float(average_precision_score(y, score))
        roc_auc = float(roc_auc_score(y, score))
    else:
        pr_auc = roc_auc = None
    return {
        "n": int(len(y)), "positive": positives, "negative": int(len(y) - positives),
        "TP": tp, "TN": tn, "FP": fp, "FN": fn,
        "precision": precision, "recall": recall, "f1": f1,
        "specificity": specificity,
        "balanced_accuracy": (recall + specificity) / 2,
        "pr_auc_average_precision": pr_auc, "roc_auc": roc_auc,
        "brier": float(np.mean((score - y) ** 2)) if len(y) else None,
        "threshold": float(threshold),
        "coverage": 1.0,
        "abstention_rate": 0.0,
    }


def select_f1_threshold(y_true, scores) -> float:
    """Select on validation only; ties choose the higher, more conservative cutoff."""
    y = np.asarray(y_true, dtype=np.int64)
    p = np.asarray(scores, dtype=np.float64)
    candidates = np.unique(np.concatenate((p, np.array([0.5, 1.0 + 1e-12]))))
    best = (0.0, 0.5)
    for cutoff in candidates:
        pred = p >= cutoff
        tp = int(np.sum(pred & (y == 1)))
        fp = int(np.sum(pred & (y == 0)))
        fn = int(np.sum(~pred & (y == 1)))
        f1 = 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else 0.0
        if f1 > best[0] or (f1 == best[0] and cutoff > best[1]):
            best = (f1, float(cutoff))
    return best[1]


def ece_score(y_true, scores, bins: int = 10) -> float:
    y = np.asarray(y_true, dtype=np.float64)
    p = np.asarray(scores, dtype=np.float64)
    if not len(y):
        return float("nan")
    edges = np.linspace(0.0, 1.0, bins + 1)
    total = 0.0
    for low, high in zip(edges[:-1], edges[1:]):
        mask = (p >= low) & ((p <= high) if high == 1 else (p < high))
        if np.any(mask):
            total += float(mask.mean()) * abs(float(y[mask].mean()) - float(p[mask].mean()))
    return total
