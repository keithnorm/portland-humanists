import type { APIRoute } from 'astro';
import { updateDirectory, diffRecords, logChanges, type ChangeLogEntry, type MemberRecord } from '../../../../lib/membersStore';
import { compare, applySheet, decision, SHEET_FIELDS } from '../../../../lib/sheetMembers';
import { getSheetState, getDecisions, setDecisions, sheetReady, syncSheet } from '../../../../lib/sheetSync';
import { memberLogin } from '../../../../lib/memberLogins';
import { removeMember } from '../../../../lib/removeMember';
import { SESSION_COOKIE } from '../../../../lib/identity';

export const prerender = false;

// Logins are slow to change, so stop well before the server's time limit.
const TIME_BUDGET_MS = 15_000;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const POST: APIRoute = async ({ request, locals, redirect, cookies, url }) => {
  const admin = locals.member!;
  const token = cookies.get(SESSION_COOKIE)?.value;
  const form = await request.formData();
  const op = String(form.get('op') ?? '');
  const picked = new Set(form.getAll('pick').map(String));
  const started = Date.now(), outOfTime = () => Date.now() - started > TIME_BUDGET_MS;
  const back = (msg: string) => redirect(`/members/admin/spreadsheet?msg=${encodeURIComponent(msg)}`, 303);

  if (op === 'check' || op === 'force') {
    if (!(await sheetReady())) return back("The spreadsheet isn't connected yet.");
    return back((await syncSheet(op === 'force')).message);
  }
  if (op === 'reset') {
    await setDecisions(new Set());
    return back('Showing everyone again, including people you had set aside.');
  }
  if (!picked.size) return back('Nothing was changed. Tick the people you mean first.');

  const { people } = await getSheetState();
  const decided = await getDecisions();
  const by = { at: new Date().toISOString(), byEmail: admin.email, byName: admin.name };
  let entries: ChangeLogEntry[] = [];
  const pairId = (m: MemberRecord, key: string) => `${m.id}:${key}`;

  if (op === 'same') {
    const saved = await updateDirectory(directory => {
      entries = compare(directory, people, decided).unsure.filter(u => picked.has(pairId(u.member, u.person.key))).map(({ member, person }) => {
        const before = structuredClone(member);
        applySheet(member, person);
        return { ...by, memberId: member.id, memberName: member.name, action: 'edit', changes: diffRecords<MemberRecord>(before, member, [...SHEET_FIELDS]) };
      });
      return entries.length > 0;
    });
    if (!saved) return back('Someone else was changing the member list. Please try again.');
    await logChanges(entries);
    return back(`Matched ${count(entries.length, 'person', 'people')}.`);
  }

  if (op === 'add') {
    const added: MemberRecord[] = [];
    const saved = await updateDirectory(directory => {
      added.length = 0;
      entries = [];
      for (const p of compare(directory, people, decided).adds.filter(x => picked.has(x.key))) {
        const m: MemberRecord = { id: `m-${crypto.randomUUID().slice(0, 8)}`, name: p.name, email: p.email };
        for (const k of ['phone', 'address', 'city', 'state', 'zip'] as const) if (p[k]) m[k] = p[k];
        applySheet(m, p);
        added.push(m);
        entries.push({ ...by, memberId: m.id, memberName: m.name, action: 'add', changes: diffRecords<MemberRecord>({}, m, ['name', 'email', 'phone', 'address', 'city', 'state', 'zip', ...SHEET_FIELDS]) });
      }
      directory.push(...added);
      return added.length > 0;
    });
    if (!saved) return back('Someone else was changing the member list. Please try again.');
    await logChanges(entries);
    let msg = `Added ${count(added.length, 'member')}.`;
    if (form.get('invite') !== null) {
      const failed: string[] = [];
      let sent = 0;
      for (const m of added.filter(x => x.email)) {
        const r = outOfTime() ? null : await memberLogin(url.origin, token, { op: 'invite', email: m.email, name: m.name });
        if (!r?.ok) failed.push(m.name);
        else if (r.login !== 'active') sent++;
      }
      msg += ` ${count(sent, 'login link')} sent.`;
      if (failed.length) msg += ` No link was sent to ${failed.join(', ')}. Open their pages under Members and use "Send login invitation".`;
    }
    return back(msg);
  }

  if (op === 'remove') {
    // Only people the page would really list as missing.
    let missing: MemberRecord[] = [];
    await updateDirectory(directory => { missing = compare(directory, people, decided).missing; return false; });
    const targets = missing.filter(m => picked.has(m.id));
    let removed = 0;
    const problems: string[] = [];
    for (const m of targets) {
      if (outOfTime()) { problems.push(`${count(targets.length - removed - problems.length, 'person is', 'people are')} still to do. Tick them and press Remove again.`); break; }
      const r = await removeMember(m.id, admin, url.origin, token);
      if (r.ok) removed++;
      else problems.push(`${m.name}: ${r.message}`);
    }
    return back([`Removed ${count(removed, 'member')}.`, ...problems].join(' '));
  }

  // Set people aside: nothing changes, and they stop being listed.
  await updateDirectory(directory => {
    const c = compare(directory, people, decided);
    if (op === 'different') c.unsure.filter(u => picked.has(pairId(u.member, u.person.key))).forEach(u => decided.add(decision.different(u.member, u.person)));
    if (op === 'skip') c.adds.filter(p => picked.has(p.key)).forEach(p => decided.add(decision.skip(p)));
    if (op === 'keep') c.missing.filter(m => picked.has(m.id)).forEach(m => decided.add(decision.keep(m)));
    return false;
  });
  await setDecisions(decided);
  return back('Done. No member records were changed.');
};
