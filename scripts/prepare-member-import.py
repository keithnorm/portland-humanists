#!/usr/bin/env python3
"""Turn a fresh Drupal database dump into the members-area data files.

Usage:
    python3 scripts/prepare-member-import.py <dump.sql> [<folder with current site data>]

Runs the extract scripts, then:
  - keeps only members whose status is "active"
  - drops old logins that belong only to lapsed / moved / deceased members
  - splits member records that hold several email addresses
  - links a login to its member by first + last name when the emails differ
  - carries over anything entered on the new site (photos, hidden fields,
    lifetime/voting, renewals, contributions, records added there)

Writes .data/*.json (gitignored). Prints only counts, never member details.
"""
import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
from importlib import import_module
extract = import_module('extract-members-from-dump')

NEW_SITE_FIELDS = ['hasPhoto', 'hidden', 'lifetime', 'voting', 'lastRenewed', 'contributions', 'memberSince', 'otherEmails']


def emails_in(text):
    return list(dict.fromkeys(e.lower() for e in re.findall(r'[^\s,;/<>]+@[^\s,;/<>]+\.\w+', text or '')))


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    dump_path = sys.argv[1]
    for script in ('extract-members-from-dump', 'extract-auth-from-dump', 'extract-content-from-dump'):
        subprocess.run([sys.executable, '-W', 'ignore', str(HERE / f'{script}.py'), dump_path], check=True, stdout=subprocess.DEVNULL)
    dump = Path(dump_path).read_text(encoding='utf8', errors='replace')
    data = Path('.data')
    load = lambda folder, key: json.loads((Path(folder) / f'{key}.json').read_text())

    status = {}
    for row in extract.inserts_for(dump, 'field_data_field_status'):
        if row[1] == 'member' and row[2] == '0':
            status['m' + row[3]] = (next((v for v in row[7:] if v), None) or '').lower()

    everyone = load(data, 'directory')
    status_by_email = {}
    for m in everyone:
        for e in emails_in(m.get('email')):
            status_by_email.setdefault(e, set()).add(status.get(m['id']))
    members = [m for m in everyone if status.get(m['id']) == 'active']
    for m in members:
        found = emails_in(m.get('email'))
        m['email'] = found[0] if found else ''
        if found[1:]:
            m['otherEmails'] = found[1:]
    active_emails = {e for m in members for e in [m['email'], *m.get('otherEmails', [])] if e}

    # Real names on Drupal accounts, for logins whose email isn't on a record.
    uid_by_email = {(r[3] or '').lower(): r[0] for r in extract.inserts_for(dump, 'users')}
    real = {}
    for table, key in (('field_first_name', 0), ('field_last_name', 1)):
        for row in extract.inserts_for(dump, f'field_data_{table}'):
            if row[2] == '0':
                real.setdefault(row[3], ['', ''])[key] = (next((v for v in row[7:] if v), None) or '').strip().lower()
    words = lambda name: re.sub(r'[^a-z\s-]', '', name.lower()).split()

    kept, tally = [], Counter()
    for a in load(data, 'auth-bridge'):
        a['email'] = a['email'].strip()
        if a['email'] in active_emails:
            tally['matched by email'] += 1
        else:
            first, last = real.get(uid_by_email.get(a['email'], ''), ['', ''])
            hits = [m for m in members if first and last and first.split()[0] in words(m['name']) and last in words(m['name'])]
            if len(hits) == 1:
                hits[0].setdefault('otherEmails', []).append(a['email'])
                tally['linked by name'] += 1
            elif status_by_email.get(a['email']):
                tally['left out (no longer active)'] += 1
                continue
            else:
                tally['kept, no member record'] += 1
        kept.append(a)

    videos, documents = load(data, 'videos'), load(data, 'documents')
    if len(sys.argv) > 2:
        current = sys.argv[2]
        now = {m['id']: m for m in load(current, 'directory')}
        for m in members:
            for f in NEW_SITE_FIELDS:
                if now.get(m['id'], {}).get(f) and not m.get(f):
                    m[f] = now[m['id']][f]
        # Records created on the new site have ids like "m-1a2b3c4d".
        for key, records in (('directory', members), ('videos', videos), ('documents', documents)):
            added = [r for r in load(current, key) if r['id'][1:2] == '-']
            records.extend(added)
            tally[f'kept from new site: {key}'] = len(added)

    for key, records in (('directory', members), ('auth-bridge', kept), ('videos', videos), ('documents', documents)):
        (data / f'{key}.json').write_text(json.dumps(records, indent=1))
        print(f'{key}: {len(records)}')
    print(dict(tally))


if __name__ == '__main__':
    main()
