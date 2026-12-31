/**
 * The rules for matching the Membership Committee's spreadsheet to the member
 * list. No storage or network here, so they're easy to test.
 */
import type { MemberRecord } from './membersStore';

export interface SheetPerson {
  /** Name and email, normalized. There's no ID column in the sheet. */
  key: string;
  name: string;
  email: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  joined?: string;
  renewed?: string;
  /** Blank when the sheet has something we don't recognize. */
  lifetime?: boolean;
  voting: boolean;
}

export const plainName = (s: string) => s.normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const emails = (m: MemberRecord) => [m.email, ...(m.otherEmails ?? [])].filter(Boolean).map(e => e!.trim().toLowerCase());

/** "4/1/2025", "4/1/25" or "2025-04-01" as YYYY-MM-DD. Null if it isn't a sensible date. */
export function sheetDate(s: string, thisYear = new Date().getUTCFullYear()): string | null {
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/), iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!us && !iso) return null;
  let [y, m, d] = (us ? [us[3], us[1], us[2]] : iso!.slice(1)).map(Number) as [number, number, number];
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (y < 1950 || y > thisYear + 1 || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

/** Throws if a column is missing, so a rearranged sheet can't do any damage. */
export function parseSheet(rows: string[][]): { people: SheetPerson[]; warnings: string[] } {
  const heads = (rows[0] ?? []).map(h => String(h).toLowerCase().replace(/[^a-z0-9]/g, ''));
  const col = (title: string) => {
    const i = heads.indexOf(title.toLowerCase().replace(/[^a-z0-9]/g, ''));
    if (i === -1) throw new Error(`The spreadsheet has no "${title}" column in its first row.`);
    return i;
  };
  const c = {
    first: col('First'), last: col('Last'), vote: col('Vote'), lifetime: col('Lifetime?'), email: col('EMail'), phone: col('Phone'),
    address: col('Address'), city: col('City'), state: col('State'), zip: col('ZIP'), joined: col('JoinDate'), renewed: col('RenDate'),
  };
  const people: SheetPerson[] = [], warnings: string[] = [], seen = new Set<string>();
  rows.slice(1).forEach((row, i) => {
    const cell = (n: number) => String(row[n] ?? '').replace(/\s+/g, ' ').trim();
    const first = cell(c.first), last = cell(c.last), at = `Row ${i + 2}`;
    if (!first && !last) return; // blank rows, and the totals at the bottom
    const name = `${first} ${last}`.trim();
    if (!first || !last) return void warnings.push(`${at}: "${name}" needs both a first and a last name. Skipped.`);
    let email = cell(c.email).toLowerCase();
    if (email && !/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(email)) {
      warnings.push(`${at}: ${name}'s email doesn't look right, so it was ignored.`);
      email = '';
    }
    const key = `${plainName(name)}|${email}`;
    if (seen.has(key)) return void warnings.push(`${at}: ${name} is listed twice with the same email. The second one was skipped.`);
    seen.add(key);
    const date = (n: number, what: string) => {
      const d = cell(n) ? sheetDate(cell(n)) : null;
      if (cell(n) && !d) warnings.push(`${at}: ${name}'s ${what} "${cell(n).slice(0, 30)}" isn't a date we understand, so it was ignored.`);
      return d ?? undefined;
    };
    const life = cell(c.lifetime).toUpperCase();
    people.push({
      key, name, email,
      phone: cell(c.phone) || undefined, address: cell(c.address) || undefined, city: cell(c.city) || undefined,
      state: cell(c.state) || undefined, zip: cell(c.zip) || undefined,
      joined: date(c.joined, 'join date'), renewed: date(c.renewed, 'renewal date'),
      lifetime: life === 'YES' ? true : life === 'NO' || life === 'ELIGIBLE' ? false : undefined,
      voting: cell(c.vote).toUpperCase() === 'V',
    });
  });
  return { people, warnings };
}

/** Copies what the committee owns onto a member. Contact info stays the member's own. */
export function applySheet(m: MemberRecord, p: SheetPerson): void {
  m.sheetKey = p.key;
  if (p.joined) m.memberSince = p.joined;
  if (p.renewed) m.lastRenewed = p.renewed;
  if (p.lifetime) m.lifetime = true;
  else if (p.lifetime === false) delete m.lifetime;
  if (p.voting) m.voting = true;
  else delete m.voting;
}

export const SHEET_FIELDS = ['memberSince', 'lastRenewed', 'lifetime', 'voting'] as const;

const NEW_MEMBER_DAYS = 30;

export interface Comparison {
  linked: { member: MemberRecord; person: SheetPerson }[];
  /** Probably the same person: only the name or only the email matches. */
  unsure: { member: MemberRecord; person: SheetPerson; same: 'name' | 'email' }[];
  /** In the spreadsheet, not on the site. */
  adds: SheetPerson[];
  /** On the site, not in the spreadsheet. */
  missing: MemberRecord[];
}

export const decision = {
  different: (m: MemberRecord, p: SheetPerson) => `different:${m.id}:${p.key}`,
  keep: (m: MemberRecord) => `keep:${m.id}`,
  skip: (p: SheetPerson) => `skip:${p.key}`,
};

export function compare(directory: MemberRecord[], people: SheetPerson[], decided: Set<string>, now = new Date()): Comparison {
  const site = new Set(directory), sheet = new Map(people.map(p => [p.key, p]));
  const linked: Comparison['linked'] = [], unsure: Comparison['unsure'] = [];
  const take = (member: MemberRecord, person: SheetPerson) => { site.delete(member); sheet.delete(person.key); };
  const link = (member: MemberRecord, person: SheetPerson) => { linked.push({ member, person }); take(member, person); };
  const hasEmail = (m: MemberRecord, p: SheetPerson) => !!p.email && emails(m).includes(p.email);
  const hasName = (m: MemberRecord, p: SheetPerson) => plainName(m.name) === p.key.split('|')[0];

  // Linked before, and nothing changed.
  for (const m of [...site]) if (m.sheetKey && sheet.has(m.sheetKey)) link(m, sheet.get(m.sheetKey)!);
  // Same name and same email.
  for (const m of [...site]) {
    const p = [...sheet.values()].find(x => hasName(m, x) && hasEmail(m, x));
    if (p) link(m, p);
  }
  // Linked before, and only the email was changed in the spreadsheet.
  for (const m of [...site].filter(x => x.sheetKey)) {
    const name = m.sheetKey!.split('|')[0];
    const same = [...sheet.values()].filter(p => p.key.split('|')[0] === name);
    if (same.length === 1 && [...site].filter(x => x.sheetKey?.split('|')[0] === name).length === 1) link(m, same[0]!);
  }
  for (const [same, matches] of [['name', hasName], ['email', hasEmail]] as const) {
    for (const p of [...sheet.values()]) {
      const m = [...site].find(x => matches(x, p) && !decided.has(decision.different(x, p)));
      if (m) { unsure.push({ member: m, person: p, same }); take(m, p); }
    }
  }
  // Someone just approved on the site may not be in the spreadsheet yet.
  const recent = new Date(now.getTime() - NEW_MEMBER_DAYS * 86_400_000).toISOString().slice(0, 10);
  return {
    linked, unsure,
    adds: [...sheet.values()].filter(p => !decided.has(decision.skip(p))),
    missing: [...site].filter(m => !decided.has(decision.keep(m)) && !(m.memberSince && m.memberSince.length === 10 && m.memberSince >= recent && !m.sheetKey)),
  };
}
