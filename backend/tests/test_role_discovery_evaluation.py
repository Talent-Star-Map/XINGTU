"""Evaluation isolation and input-integrity checks; not accuracy claims."""
from pathlib import Path
import copy
import json
import sys

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
from scripts.run_role_discovery_evaluation import evaluate, quantile95


assert abs(quantile95([0, 10]) - 9.5) < 1e-12
path = BASE.parent / 'data/external/xingtu/internet_technical_observations.json'
if not path.exists():
    path = BASE.parent / 'data/observations.json'
if path.exists():
    rows = json.loads(path.read_text(encoding='utf-8'))
    print(f'Using local observations: {path.name}')
else:
    # The observation export lives outside version control. The fixture checks
    # split isolation and validation only, never discovery quality.
    print('Using synthetic records for evaluation protocol checks only')
    rows = []
    for role, skill in [('数据工程', 'SQL'), ('前端开发', 'Vue'), ('运维', 'Linux')]:
        for split, n in [('train', 3), ('validation', 2), ('test', 2)]:
            for _ in range(n):
                i = len(rows)
                rows.append(dict(id=i, source='fixture', role=role, split=split,
                                 title=f'{role}示例{i}', job_description=f'需要 {skill} 经验',
                                 skills_required=[skill]))
first, _ = evaluate(rows)
changed = copy.deepcopy(rows)
for row in changed:
    if row['split'] == 'test':
        # Vary the suffix so equal titles don't trigger the duplicate guard.
        row['job_description'] = f"test_only_unknown_token_987 No training vocabulary. {row['id']}"
        row['skills_required'] = []
second, _ = evaluate(changed)
assert len(first['folds']) == len(second['folds']) > 0
assert [r['threshold'] for r in first['folds']] == [r['threshold'] for r in second['folds']]
for corrupted in [rows + [copy.deepcopy(rows[0])], [{**rows[0], 'split': 'invalid'}]]:
    try:
        evaluate(corrupted)
    except ValueError:
        pass
    else:
        raise AssertionError('Invalid input accepted')
assert first['is_future_forecast'] is False and first['gold_labels'] is False
print('PASS: validation quantile; frozen calibration under test-text changes; duplicate rejection; split validation; honest task flags')
