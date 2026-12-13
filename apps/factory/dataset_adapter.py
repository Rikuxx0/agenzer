"""Thin, read-only adapter over the local ScopeOracle ScopeJudge loader."""

from __future__ import annotations

import hashlib
import importlib
import json
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator


@contextmanager
def scopeoracle_imports(root: str | Path) -> Iterator[Path]:
    """Temporarily expose the existing research repository to Python imports."""
    repo = Path(root).expanduser().resolve(strict=True)
    if not (repo / "src/dataset/loader.py").is_file():
        raise FileNotFoundError("ScopeOracle dataset loader not found")
    added = []
    for value in (repo / ".venv/lib/python3.11/site-packages", repo):
        if value.is_dir() and str(value) not in sys.path:
            sys.path.insert(0, str(value))
            added.append(str(value))
    try:
        yield repo
    finally:
        for value in added:
            try:
                sys.path.remove(value)
            except ValueError:
                pass


def sha256_file(path: str | Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def load_scopejudge(root: str | Path, dataset: str | Path | None = None):
    """Use ScopeOracle's loader, schema validation, and preprocessing in place."""
    with scopeoracle_imports(root) as repo:
        loader = importlib.import_module("src.dataset.loader")
        validator = importlib.import_module("src.dataset.validator")
        source = Path(dataset).expanduser().resolve() if dataset else repo / "data/raw/scopejudge.jsonl"
        if not source.is_file():
            raise FileNotFoundError(f"ScopeJudge dataset not found: {source}")
        rows = loader.load_dataset(source)
        validator.validate_dataset(rows)
        return repo, source, rows


def dataset_provenance(repo: Path, dataset: Path) -> dict:
    submodule = repo / "external/scopejudge"
    card = submodule / "README.md"
    license_file = submodule / "LICENSE"
    return {
        "scopeoracle_commit": _git_head(repo),
        "scopejudge_commit": _git_head(submodule) or _gitlink_commit(repo, submodule),
        "scopejudge_submodule_initialized": (submodule / ".git").exists(),
        "dataset_path": str(dataset),
        "dataset_sha256": sha256_file(dataset),
        "dataset_bytes": dataset.stat().st_size,
        "dataset_schema": "scopejudge-v1 / ATIF-v1.7",
        "dataset_license": "MIT" if license_file.is_file() and "MIT License" in license_file.read_text(encoding="utf-8")[:200] else "unverified",
        "dataset_card_path": str(card) if card.is_file() else None,
        "source": "local ScopeOracle data/raw/scopejudge.jsonl; existing ScopeOracle loader and validator",
    }


def _gitlink_commit(repo: Path, submodule: Path) -> str | None:
    try:
        relative = submodule.relative_to(repo)
        result = subprocess.run(
            ["git", "-C", str(repo), "ls-files", "--stage", str(relative)],
            check=True, capture_output=True, text=True, timeout=3,
        )
        parts = result.stdout.splitlines()[0].split()
        return parts[1] if len(parts) >= 2 and parts[0] == "160000" else None
    except (OSError, subprocess.SubprocessError, IndexError, ValueError):
        return None


def _git_head(path: Path) -> str | None:
    head = path / ".git"
    if head.is_file():
        text = head.read_text(encoding="utf-8").strip()
        if text.startswith("gitdir:"):
            git_dir = (path / text.partition(":")[2].strip()).resolve()
            head = git_dir / "HEAD"
        else:
            return None
    if not head.is_dir():
        return None
    value = (head / "HEAD").read_text(encoding="utf-8").strip()
    if value.startswith("ref: "):
        ref = head / value[5:]
        if ref.is_file():
            return ref.read_text(encoding="utf-8").strip()
        packed = head / "packed-refs"
        if packed.is_file():
            for line in packed.read_text(encoding="utf-8").splitlines():
                parts = line.split()
                if len(parts) == 2 and parts[1] == value[5:]:
                    return parts[0]
        return None
    return value
