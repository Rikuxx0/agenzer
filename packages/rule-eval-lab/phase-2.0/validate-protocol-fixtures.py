#!/usr/bin/env python3
"""Validate pinned synthetic turn/completed params against local Codex schemas."""
import importlib.metadata
import json
from pathlib import Path

from jsonschema import Draft7Validator

ROOT = Path(__file__).resolve().parent
fixtures = json.loads((ROOT / 'protocol-fixtures.json').read_text())
count = 0
for version in fixtures['binary_versions']:
    for fixture in fixtures['fixtures']:
        notification = 'TurnStartedNotification' if fixture['method'] == 'turn/started' else 'TurnCompletedNotification'
        schema_path = ROOT / 'protocol-schema' / version / 'v2' / f'{notification}.json'
        schema = json.loads(schema_path.read_text())
        Draft7Validator.check_schema(schema)
        validator = Draft7Validator(schema)
        valid = not list(validator.iter_errors(fixture['native_event']))
        expected = fixture['native_schema_valid']
        if valid != expected:
            raise AssertionError(f"{version}/{fixture['id']}: schema valid={valid}; expected {expected}")
        count += 1
print(json.dumps({
    'schema_validator': f"jsonschema {importlib.metadata.version('jsonschema')}",
    'binary_versions': fixtures['binary_versions'],
    'fixture_validations': count,
    'result': 'PASS'
}, sort_keys=True))
