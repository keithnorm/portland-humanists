import type { APIRoute } from 'astro';
import { getDirectory, readings, logChanges, type ReadingRecord } from '../../../../lib/membersStore';
import { comingSundays, sundayLabel } from '../../../../lib/memberFields';

export const prerender = false;

const describe = (r: ReadingRecord | null) =>
  !r ? '' : r.skipped !== undefined ? `No reading${r.skipped && ` (${r.skipped})`}` : r.reader ?? '';

// Admins set or clear a Sunday's reader, or mark it as having no reading.
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const admin = locals.member!;
  const form = await request.formData();
  const op = form.get('op');
  const day = String(form.get('day') ?? '');
  const text = String(form.get('text') ?? '').trim().slice(0, 100);
  const back = (msg: string) => redirect(`/members/readings?msg=${encodeURIComponent(msg)}`, 303);
  if (!comingSundays().includes(day)) return back('That date isn\'t on the sheet.');

  const before = await readings.get(day);
  const at = new Date().toISOString();
  let after: ReadingRecord | null = null;
  if (op === 'reader') {
    if (!text) return back('Not saved: please type the reader\'s name.');
    const matches = (await getDirectory()).filter(m => m.name.toLowerCase() === text.toLowerCase());
    after = { id: day, reader: text, at, ...(matches.length === 1 && { memberId: matches[0]!.id }) };
  } else if (op === 'skip') {
    after = { id: day, skipped: text, at };
  } else if (op !== 'open') {
    return new Response('Bad request', { status: 400 });
  }

  if (after) await readings.save(after);
  else await readings.remove(day);
  await logChanges([{
    at, byEmail: admin.email, byName: admin.name, memberId: day, memberName: sundayLabel(day), action: 'reading-edit',
    changes: describe(before) === describe(after) ? [] : [{ field: 'reader', from: describe(before), to: describe(after) }],
  }]);
  return back(`${sundayLabel(day)} was updated.`);
};
