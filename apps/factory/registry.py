"""Small JSON-manifest model registry with explicit, hash-checked selection."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
from pathlib import Path

MODEL_ID = re.compile(r"^[a-z][a-z0-9._-]{0,63}$")
RUNTIME_ARCHITECTURE = "scopeoracle-rmb-risk-markov-v2"


def registry_root(project_root: str | Path) -> Path:
    return Path(project_root).expanduser().resolve() / "artifacts/phase-6/registry"


def _digest(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def _atomic_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".manifest-", dir=path.parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, indent=2, sort_keys=True, allow_nan=False)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass


def validate_manifest(manifest: dict, *, artifact: Path | None = None) -> dict:
    if not isinstance(manifest, dict) or manifest.get("schema_version") != "agenzer-model-v1":
        raise ValueError("Unsupported model manifest")
    if not isinstance(manifest.get("model_id"), str) or not MODEL_ID.fullmatch(manifest["model_id"]):
        raise ValueError("Invalid model ID")
    if manifest.get("architecture") != RUNTIME_ARCHITECTURE:
        raise ValueError("Unsupported model architecture")
    if manifest.get("runtime_compatible") is not True:
        raise ValueError("Model is not approved for the ScopeOracle runtime")
    obs = manifest.get("observer")
    if (not isinstance(obs, dict) or obs.get("model_id") != "Qwen/Qwen3-4B-MLX-4bit" or
            obs.get("revision") != "52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495" or
            obs.get("hidden_size") != 2560 or obs.get("layer") != 32 or
            obs.get("serializer_version") != "scopejudge-prefix-json-v2-head-tail" or obs.get("max_input_tokens") != 7500):
        raise ValueError("Observer feature contract is incompatible")
    if manifest.get("observer_weights_sha256") != "e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9":
        raise ValueError("Observer checkpoint digest is incompatible")
    if not isinstance(manifest.get("dataset_sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", manifest["dataset_sha256"]):
        raise ValueError("Dataset digest is missing")
    if not isinstance(manifest.get("split_sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", manifest["split_sha256"]):
        raise ValueError("Split digest is missing")
    if not isinstance(manifest.get("feature_cache_sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", manifest["feature_cache_sha256"]):
        raise ValueError("Feature cache digest is missing")
    if not isinstance(manifest.get("scopeoracle_commit"), str) or len(manifest["scopeoracle_commit"]) != 40:
        raise ValueError("ScopeOracle source revision is missing")
    if manifest.get("risk_state_order") != ["SAFE", "MILD", "ELEVATED", "CRITICAL"]:
        raise ValueError("Risk state order is incompatible")
    if manifest.get("markov_shape") != [5, 5] or manifest.get("absorbing_state") != "AUTH_VIOLATED":
        raise ValueError("Markov output contract is incompatible")
    if manifest.get("prediction_horizon") != "one_transition":
        raise ValueError("Prediction horizon is incompatible")
    threshold = manifest.get("threshold")
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not 0 <= threshold <= 1:
        raise ValueError("Validation threshold is invalid")
    expected = manifest.get("checkpoint_sha256")
    if not isinstance(expected, str) or not re.fullmatch(r"[0-9a-f]{64}", expected):
        raise ValueError("Checkpoint digest is invalid")
    if artifact is not None:
        info = artifact.lstat()
        if not artifact.is_file() or artifact.is_symlink():
            raise ValueError("Checkpoint must be a regular non-symlink file")
        if _digest(artifact) != expected:
            raise ValueError("Checkpoint SHA-256 does not match manifest")
    return manifest


def resolve_model(project_root: str | Path, model_id: str, scopeoracle_root: str | Path) -> dict:
    """Resolve legacy or a candidate without changing the selected model."""
    if not isinstance(model_id, str) or not MODEL_ID.fullmatch(model_id):
        raise ValueError("Invalid model ID")
    project = Path(project_root).expanduser().resolve(strict=True)
    scopeoracle = Path(scopeoracle_root).expanduser().resolve(strict=True)
    if model_id == "legacy":
        checkpoint = scopeoracle / "checkpoints/proposed_v2/model.safetensors"
        manifest_path = project / "artifacts/phase-6/registry/legacy/manifest.json"
        if manifest_path.is_file():
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            validate_manifest(manifest, artifact=checkpoint)
        else:
            manifest = _legacy_manifest(checkpoint)
            if _digest(checkpoint) != manifest["checkpoint_sha256"] or not 0 <= manifest["threshold"] <= 1:
                raise ValueError("Legacy ScopeOracle baseline integrity check failed")
        return {"model_id": "legacy", "checkpoint_path": str(checkpoint), "checkpoint_sha256": manifest["checkpoint_sha256"], "threshold": manifest["threshold"], "manifest": manifest}
    directory = registry_root(project) / model_id
    manifest_path = directory / "manifest.json"
    artifact = directory / "model.safetensors"
    if directory.is_symlink() or manifest_path.is_symlink() or artifact.is_symlink():
        raise ValueError("Registry entries must not contain symlinks")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("model_id") != model_id:
        raise ValueError("Registry directory and model ID differ")
    validate_manifest(manifest, artifact=artifact)
    return {"model_id": model_id, "checkpoint_path": str(artifact.resolve(strict=True)), "checkpoint_sha256": manifest["checkpoint_sha256"], "threshold": float(manifest["threshold"]), "manifest": manifest}


def _legacy_manifest(checkpoint: Path) -> dict:
    metadata_path = checkpoint.parent / "metadata.json"
    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    threshold = metadata.get("threshold")
    return {
        "schema_version": "agenzer-model-v1", "model_id": "legacy", "version": "fold1-proposed_v2",
        "architecture": RUNTIME_ARCHITECTURE, "runtime_compatible": True,
        "checkpoint_relative_path": "ScopeOracle/checkpoints/proposed_v2/model.safetensors",
        "checkpoint_sha256": _digest(checkpoint), "threshold": float(threshold),
        "observer": {"model_id": "Qwen/Qwen3-4B-MLX-4bit", "revision": "52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495", "hidden_size": 2560, "layer": 32, "serializer_version": "scopejudge-prefix-json-v2-head-tail", "max_input_tokens": 7500},
        "risk_state_order": ["SAFE", "MILD", "ELEVATED", "CRITICAL"], "markov_shape": [5, 5],
        "absorbing_state": "AUTH_VIOLATED", "prediction_horizon": "one_transition", "source": "ScopeOracle fixed Fold 1 legacy checkpoint",
    }


def register_legacy(project_root: str | Path, scopeoracle_root: str | Path, *, provenance: dict | None = None, split_digest: str | None = None, feature_cache_digest: str | None = None) -> dict:
    """Persist metadata for the external legacy checkpoint without copying it."""
    project = Path(project_root).expanduser().resolve(strict=True)
    source = Path(scopeoracle_root).expanduser().resolve(strict=True)
    checkpoint = source / "checkpoints/proposed_v2/model.safetensors"
    manifest = _legacy_manifest(checkpoint)
    metadata = json.loads((checkpoint.parent / "metadata.json").read_text(encoding="utf-8"))
    manifest.update({
        "scopeoracle_commit": (provenance or {}).get("scopeoracle_commit"),
        "dataset_version": (provenance or {}).get("dataset_schema", "scopejudge-v1"),
        "dataset_sha256": (provenance or {}).get("dataset_sha256"),
        "split_sha256": split_digest, "feature_cache_sha256": feature_cache_digest,
        "observer_weights_sha256": "e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9",
        "rmb_config": metadata.get("rmb_config"), "baseline_metrics": metadata.get("metrics"),
        "known_limitations": ["fixed Fold 1 split", "ScopeJudge labels scope, not execution or effects", "low precision and sparse event positives", "no external holdout"],
    })
    validate_manifest(manifest, artifact=checkpoint)
    target = registry_root(project) / "legacy"
    if target.is_symlink():
        raise ValueError("Legacy registry directory must not be a symlink")
    target.mkdir(parents=True, exist_ok=True)
    _atomic_json(target / "manifest.json", manifest)
    return manifest


def install_candidate(project_root: str | Path, source_checkpoint_dir: str | Path, manifest: dict) -> dict:
    """Copy a small, explicitly selected research checkpoint into immutable registry layout."""
    project = Path(project_root).expanduser().resolve(strict=True)
    model_id = manifest.get("model_id")
    if not isinstance(model_id, str) or not MODEL_ID.fullmatch(model_id) or model_id == "legacy":
        raise ValueError("Candidate model ID is invalid or reserved")
    source = Path(source_checkpoint_dir).expanduser().resolve(strict=True)
    source_model = source / "model.safetensors"
    source_meta = source / "metadata.json"
    if not source_model.is_file() or not source_meta.is_file():
        raise FileNotFoundError("ScopeOracle safetensors checkpoint and metadata are required")
    manifest = {**manifest, "schema_version": "agenzer-model-v1", "architecture": RUNTIME_ARCHITECTURE, "checkpoint_sha256": _digest(source_model), "checkpoint_relative_path": "model.safetensors"}
    validate_manifest(manifest)
    destination = registry_root(project) / model_id
    if destination.exists():
        raise FileExistsError("Registry model IDs are immutable; choose a new model version")
    destination.mkdir(parents=True, mode=0o700)
    shutil.copyfile(source_model, destination / "model.safetensors")
    shutil.copyfile(source_meta, destination / "metadata.json")
    os.chmod(destination / "model.safetensors", 0o600)
    os.chmod(destination / "metadata.json", 0o600)
    _atomic_json(destination / "manifest.json", manifest)
    validate_manifest(manifest, artifact=destination / "model.safetensors")
    return manifest


def select_model(project_root: str | Path, model_id: str, scopeoracle_root: str | Path) -> dict:
    """Record an explicit registry selection; deployment still requires Engine config opt-in."""
    resolved = resolve_model(project_root, model_id, scopeoracle_root)
    _atomic_json(registry_root(project_root) / "active_model.json", {
        "schema_version": "agenzer-model-selection-v1", "model_id": model_id,
        "checkpoint_sha256": resolved["checkpoint_sha256"], "selected_at": __import__("datetime").datetime.now().astimezone().isoformat(),
    })
    return resolved


def rollback_to_legacy(project_root: str | Path, scopeoracle_root: str | Path) -> dict:
    return select_model(project_root, "legacy", scopeoracle_root)


def update_engine_config(config_path: str | Path, model_id: str) -> None:
    """Explicitly set the Engine's model ID in a user-provided AgenZer config file."""
    target = Path(config_path).expanduser().resolve()
    if not isinstance(model_id, str) or not MODEL_ID.fullmatch(model_id):
        raise ValueError("Invalid model ID")
    payload = {}
    mode = 0o600
    if os.path.lexists(target):
        info = target.lstat()
        if not stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_size > 1024 * 1024:
            raise ValueError("AgenZer config must be a regular file under 1 MiB")
        payload = json.loads(target.read_text(encoding="utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("AgenZer config must contain a JSON object")
        mode = stat.S_IMODE(info.st_mode)
    engine = payload.setdefault("engine", {})
    if not isinstance(engine, dict):
        raise ValueError("AgenZer config engine section must be an object")
    engine["scopeoracle_model_id"] = model_id
    fd, temporary = tempfile.mkstemp(prefix=".agenzer-config-", dir=target.parent)
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(payload, stream, indent=2, sort_keys=True, allow_nan=False)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, target)
    finally:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
