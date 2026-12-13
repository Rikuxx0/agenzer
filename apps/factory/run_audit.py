"""Read-only local ScopeJudge and Observer-cache audit runner."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
PROJECT = Path(__file__).resolve().parents[2]
if str(PROJECT) not in sys.path:
    sys.path.insert(0, str(PROJECT))

from apps.factory.audit import audit_dataset, audit_observer_cache


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scopeoracle-root", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--skip-feature-reconstruction", action="store_true")
    args = parser.parse_args()
    destination = args.output_dir.resolve()
    if destination == args.scopeoracle_root.resolve() or destination.is_relative_to(args.scopeoracle_root.resolve()):
        parser.error("--output-dir must be outside ScopeOracle")
    dataset = audit_dataset(args.scopeoracle_root, destination / "dataset-integrity.json")
    cache = None if args.skip_feature_reconstruction else audit_observer_cache(args.scopeoracle_root)
    if cache is not None:
        (destination / "observer-cache-integrity.json").write_text(json.dumps(cache, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps({"integrity": dataset["integrity"], "split_digest": dataset["split"]["digest_sha256"], "observer_cache": cache}, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
