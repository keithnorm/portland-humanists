#!/usr/bin/env python3
"""Collect active members' photos from the Drupal backups.

Usage:
    python3 scripts/prepare-member-photos.py <dump.sql> <files.tar>

Skips anyone whose old-site account leaves "photo OK" unticked. Writes
.data/photos/<member id> plus <member id>.type (gitignored), the same layout
the site uses in local development. Prints only counts.
"""
import re
import sys
import tarfile
from importlib import import_module
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
extract = import_module('extract-members-from-dump')
TYPES = {b'\xff\xd8\xff': 'image/jpeg', b'\x89PNG': 'image/png'}
MAX_BYTES = 3 * 1024 * 1024


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    dump = Path(sys.argv[1]).read_text(encoding='utf8', errors='replace')
    rows = lambda table, bundle: {r[3]: r[7] for r in extract.inserts_for(dump, f'field_data_{table}')
                                  if r[1] == bundle and r[2] == '0'}
    emails = lambda s: {e.lower() for e in re.findall(r'[^\s,;/<>]+@[^\s,;/<>]+\.\w+', s or '')}

    status, photo, email = rows('field_status', 'member'), rows('field_photo', 'member'), rows('field_email', 'member')
    consent = rows('field_photo_ok', 'user')
    uid = {(r[3] or '').lower(): r[0] for r in extract.inserts_for(dump, 'users')}
    uri = {r[0]: r[3] for r in extract.inserts_for(dump, 'file_managed')}

    out = Path('.data/photos')
    out.mkdir(parents=True, exist_ok=True)
    saved = declined = missing = 0
    with tarfile.open(sys.argv[2]) as tar:
        members = {m.name.split('/', 1)[-1]: m for m in tar.getmembers() if m.isfile()}
        for nid, fid in photo.items():
            if (status.get(nid) or '').lower() != 'active':
                continue
            if any(consent.get(uid.get(e)) == '0' for e in emails(email.get(nid))):
                declined += 1
                continue
            entry = members.get((uri.get(fid) or '').replace('public://', ''))
            data = tar.extractfile(entry).read() if entry and entry.size <= MAX_BYTES else b''
            kind = next((t for magic, t in TYPES.items() if data.startswith(magic)), None)
            if not kind:
                missing += 1
                continue
            (out / f'm{nid}').write_bytes(data)
            (out / f'm{nid}.type').write_text(kind)
            saved += 1
    print(f'Photos saved: {saved}; skipped, "photo OK" unticked: {declined}; missing or unusable: {missing}')


if __name__ == '__main__':
    main()
