"""Research-only explicit Engine model selection and legacy rollback helper."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
PROJECT = Path(__file__).resolve().parents[2]
if str(PROJECT) not in sys.path:
    sys.path.insert(0, str(PROJECT))

from apps.factory.registry import resolve_model, select_model, update_engine_config


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model_id", help="registered model ID; use legacy for rollback")
    parser.add_argument("--scopeoracle-root", type=Path, required=True)
    parser.add_argument("--config", type=Path, required=True, help="AgenZer config path to update explicitly")
    args = parser.parse_args()
    resolved = resolve_model(PROJECT, args.model_id, args.scopeoracle_root)
    select_model(PROJECT, args.model_id, args.scopeoracle_root)
    update_engine_config(args.config, args.model_id)
    print(json.dumps({"selected_model_id": args.model_id, "checkpoint_sha256": resolved["checkpoint_sha256"], "threshold": resolved["threshold"], "restart_required": True, "shadow_mode": True}, indent=2))


if __name__ == "__main__":
    main()
