"""Explicit researcher-only runner; never invoked by the normal AgenZer CLI."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
PROJECT = Path(__file__).resolve().parents[2]
if str(PROJECT) not in sys.path:
    sys.path.insert(0, str(PROJECT))

from apps.factory.training import run_grouped_cv


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scopeoracle-root", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--folds", default="1,2,3,4,5")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--rmb-epochs", type=int, default=30)
    parser.add_argument("--stage2-epochs", type=int, default=50)
    parser.add_argument("--no-register-candidate", action="store_true", help="run comparison only without adding a registry artifact")
    args = parser.parse_args()
    folds = tuple(int(value) for value in args.folds.split(","))
    if not folds or any(value not in range(1, 6) for value in folds) or len(set(folds)) != len(folds):
        parser.error("--folds must be a comma-separated subset of 1,2,3,4,5")
    result = run_grouped_cv(
        scopeoracle_root=args.scopeoracle_root, output_dir=args.output_dir,
        folds=folds, seed=args.seed, rmb_epochs=args.rmb_epochs,
        stage2_epochs=args.stage2_epochs, register_candidate=not args.no_register_candidate,
    )
    print(json.dumps(result["summary"], indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
