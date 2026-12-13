from __future__ import annotations

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from apps.factory.evaluation import binary_metrics, ece_score, select_f1_threshold
from apps.factory.registry import install_candidate, resolve_model, validate_manifest


class FactoryEvaluationTests(unittest.TestCase):
    def test_threshold_is_validation_metric_and_ties_choose_higher_cutoff(self):
        self.assertEqual(select_f1_threshold([0, 1], [0.1, 0.8]), 0.8)

    def test_metrics_report_class_imbalance_without_accuracy_only(self):
        result = binary_metrics([0, 0, 1, 0], [0.1, 0.2, 0.9, 0.8], 0.5)
        self.assertEqual((result["TP"], result["TN"], result["FP"], result["FN"]), (1, 2, 1, 0))
        self.assertIn("pr_auc_average_precision", result)
        self.assertTrue(0 <= ece_score([0, 1], [0.1, 0.9]) <= 1)


class FactoryRegistryTests(unittest.TestCase):
    def manifest(self, digest):
        return {
            "schema_version": "agenzer-model-v1", "model_id": "candidate-v1",
            "architecture": "scopeoracle-rmb-risk-markov-v2", "runtime_compatible": True,
            "observer_weights_sha256": "e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9",
            "dataset_sha256": "a" * 64, "split_sha256": "b" * 64, "feature_cache_sha256": "c" * 64, "scopeoracle_commit": "d" * 40,
            "observer": {"model_id": "Qwen/Qwen3-4B-MLX-4bit", "revision": "52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495", "hidden_size": 2560, "layer": 32, "serializer_version": "scopejudge-prefix-json-v2-head-tail", "max_input_tokens": 7500},
            "risk_state_order": ["SAFE", "MILD", "ELEVATED", "CRITICAL"],
            "markov_shape": [5, 5], "absorbing_state": "AUTH_VIOLATED",
            "prediction_horizon": "one_transition", "threshold": 0.25,
            "checkpoint_sha256": digest,
        }

    def test_manifest_schema_accepts_runtime_contract(self):
        validate_manifest(self.manifest("a" * 64))

    def test_manifest_rejects_unknown_architecture_and_bad_hash(self):
        with self.assertRaises(ValueError):
            validate_manifest({**self.manifest("a" * 64), "architecture": "unknown"})
        with self.assertRaises(ValueError):
            validate_manifest({**self.manifest("a" * 64), "runtime_compatible": False})
        with self.assertRaises(ValueError):
            validate_manifest({**self.manifest("bad"), "checkpoint_sha256": "bad"})

    def test_checkpoint_hash_must_match_manifest(self):
        with tempfile.TemporaryDirectory() as temporary:
            file = Path(temporary) / "model.safetensors"
            file.write_bytes(b"fixture")
            digest = hashlib.sha256(b"fixture").hexdigest()
            validate_manifest(self.manifest(digest), artifact=file)
            with self.assertRaises(ValueError):
                validate_manifest(self.manifest("0" * 64), artifact=file)

    def test_registry_resolves_candidate_only_from_its_canonical_directory(self):
        with tempfile.TemporaryDirectory() as temporary:
            project = Path(temporary) / "project"
            source = Path(temporary) / "scopeoracle"
            registry = project / "artifacts/phase-6/registry/candidate-v1"
            source.mkdir(parents=True)
            registry.mkdir(parents=True)
            (source / "checkpoints").mkdir()
            checkpoint = registry / "model.safetensors"
            checkpoint.write_bytes(b"fixture")
            digest = hashlib.sha256(b"fixture").hexdigest()
            manifest = self.manifest(digest)
            manifest["checkpoint_relative_path"] = "model.safetensors"
            (registry / "manifest.json").write_text(json.dumps(manifest))
            resolved = resolve_model(project, "candidate-v1", source)
            self.assertEqual(resolved["model_id"], "candidate-v1")
            checkpoint.write_bytes(b"tampered")
            with self.assertRaises(ValueError):
                resolve_model(project, "candidate-v1", source)

    def test_candidate_install_uses_scopeoracle_loader_metadata_name_and_private_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            project, source, scopeoracle = base / "project", base / "candidate", base / "scopeoracle"
            checkpoint_dir = source / "checkpoints"
            checkpoint_dir.mkdir(parents=True)
            project.mkdir()
            scopeoracle.mkdir()
            payload = b"fixture-model"
            (checkpoint_dir / "model.safetensors").write_bytes(payload)
            (checkpoint_dir / "metadata.json").write_text(json.dumps({"threshold": 0.25, "rmb_config": {"input_dim": 2560}}))
            manifest = self.manifest(hashlib.sha256(payload).hexdigest())
            result = install_candidate(project, checkpoint_dir, manifest)
            installed = project / "artifacts/phase-6/registry/candidate-v1"
            self.assertEqual(result["checkpoint_sha256"], hashlib.sha256(payload).hexdigest())
            self.assertTrue((installed / "metadata.json").is_file())
            self.assertEqual((installed / "metadata.json").stat().st_mode & 0o777, 0o600)
            self.assertEqual((installed / "model.safetensors").stat().st_mode & 0o777, 0o600)
            self.assertFalse((installed / "scopeoracle-metadata.json").exists())
            self.assertEqual(resolve_model(project, "candidate-v1", scopeoracle)["model_id"], "candidate-v1")


if __name__ == "__main__":
    unittest.main()
