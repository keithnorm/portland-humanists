import type { APIRoute } from 'astro';
import { getDirectory, setDirectory, getRenewal, saveRenewal, diffRecords, logChanges, type ChangeLogEntry } from '../../../../lib/membersStore';
import { pacificDay } from '../../../../lib/memberFields';

export const prerender = false;

// Admin confirms a renewal (sets the renewal date and records the
// contribution) or dismisses it (changes nothing on the member's record).
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const admin = locals.member!;
  const form = await request.formData();
  const by = { at: new Date().toISOString(), byEmail: admin.email, byName: admin.name };
  const back = (msg: string) => redirect(`/members/admin/renewals?msg=${encodeURIComponent(msg)}`, 303);

  const renewal = await getRenewal(String(form.get('id') ?? '').replace(/[^\w-]/g, ''));
  if (!renewal) return back('That renewal was not found.');
  if (renewal.status !== 'pending') return back('That renewal was already handled.');
  const handled = { handledBy: admin.name, handledAt: by.at };

  if (form.get('op') === 'dismiss') {
    await saveRenewal({ ...renewal, status: 'dismissed', ...handled });
    await logChanges([{ ...by, memberId: renewal.memberIds[0]!, memberName: renewal.memberName, action: 'renewal-remove', changes: [] }]);
    return back(`Dismissed the renewal from ${renewal.memberName}. Their record was not changed.`);
  }

  const amount = Math.round(Number(form.get('amount') || 0) * 100) / 100;
  if (!Number.isFinite(amount) || amount < 0) return back('Not confirmed: please check the amount.');
  const directory = await getDirectory();
  const partner = String(form.get('partnerId') ?? '');
  const ids = [...new Set([...renewal.memberIds, ...(partner ? [partner] : [])])];
  const members = directory.filter(m => ids.includes(m.id)).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  if (members[0]?.id !== renewal.memberIds[0]) return back(`Not confirmed: ${renewal.memberName} is no longer on the member list.`);

  const day = pacificDay(new Date(renewal.at));
  const entries: ChangeLogEntry[] = members.map((m, i) => {
    const before = structuredClone(m);
    if (!m.lastRenewed || m.lastRenewed < day) m.lastRenewed = day;
    if (renewal.wantsLifetime && form.get('lifetime') === 'yes') m.lifetime = true;
    // One payment, so one contribution: on the member who paid it.
    if (i === 0 && amount > 0) m.contributions = [...(m.contributions ?? []), { date: day, amount, fund: 'General' }];
    return { ...by, memberId: m.id, memberName: m.name, action: 'edit', changes: diffRecords(before, m, ['lastRenewed', 'lifetime', 'contributions']) };
  });
  await setDirectory(directory);
  await saveRenewal({ ...renewal, amount, memberIds: members.map(m => m.id), status: 'confirmed', ...handled });
  await logChanges(entries);
  return back(`Confirmed. ${members.map(m => m.name).join(' and ')} ${members.length > 1 ? 'are' : 'is'} renewed.`);
};
