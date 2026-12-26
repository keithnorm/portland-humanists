#!/usr/bin/env python3
"""Collect past newsletters from the Drupal backups.

Usage:
    python3 scripts/prepare-newsletters.py <dump.sql> <files.tar>

Writes .data/newsletters.json and .data/newsletters/<id> (gitignored), the
layout the site uses in local development. Other PDFs are left out.
"""
import json
import re
import sys
import tarfile
from importlib import import_module
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
extract = import_module('extract-members-from-dump')
MONTHS = 'january february march april may june july august september october november december'.split()
TITLE = re.compile(rf"^({'|'.join(MONTHS)})\W*(20\d\d)\W*(extra)?\W*(?:newsletter|pdf)$", re.I)


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    dump = Path(sys.argv[1]).read_text(encoding='utf8', errors='replace')
    nodes = [r for r in extract.inserts_for(dump, 'node') if r[2] == 'protectedpdf' and r[6] == '1']
    fid = {r[3]: r[7] for r in extract.inserts_for(dump, 'field_data_field_apdf')}
    uri = {r[0]: r[3] for r in extract.inserts_for(dump, 'file_managed')}
    out = Path('.data/newsletters')
    out.mkdir(parents=True, exist_ok=True)
    issues, problems = [], []
    with tarfile.open(sys.argv[2]) as tar:
        files = {m.name.split('/', 1)[-1]: m for m in tar.getmembers() if m.isfile()}
        for r in nodes:
            m = TITLE.match(r[4].strip())
            if not m:
                continue
            entry = files.get((uri.get(fid.get(r[0])) or '').replace('public://', ''))
            data = tar.extractfile(entry).read() if entry else b''
            if b'%PDF-' not in data[:1024]:
                problems.append(r[4])
                continue
            issue = {'id': f'n{r[0]}', 'month': f'{m[2]}-{MONTHS.index(m[1].lower()) + 1:02}'}
            if m[3]:
                issue['note'] = 'Extra issue'
            (out / issue['id']).write_bytes(data)
            issues.append(issue)
    issues.sort(key=lambda n: n['month'])
    Path('.data/newsletters.json').write_text(json.dumps(issues, indent=1))
    print(f"Newsletters: {len(issues)}, {issues[0]['month']} to {issues[-1]['month']}; months covered: {len({n['month'] for n in issues})}; problems: {problems}")


if __name__ == '__main__':
    main()
