import type { APIRoute } from 'astro';
import { getDirectory, findAllByEmail, readings, logChanges } from '../../../lib/membersStore';
import { comingSundays, sundayLabel, isMusicSunday } from '../../../lib/memberFields';

export const prerender = false;

// Members sign up for a Sunday's reading, or cancel. The login decides who
// they are; the form can only pick between people who share that login.
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const viewer = locals.member!;
  const form = await request.formData();
  const action = form.get('action');
  const day = String(form.get('day') ?? '');
  const back = (msg: string) => redirect(`/members/readings?msg=${encodeURIComponent(msg)}`, 303);
  if (!comingSundays().includes(day)) return back('That date isn\'t open for sign-ups.');

  const mine = findAllByEmail(await getDirectory(), viewer.email);
  const at = new Date().toISOString();
  const log = (from: string, to: string) => logChanges([{
    at, byEmail: viewer.email, byName: viewer.name, memberId: day, memberName: sundayLabel(day),
    action: 'reading-edit', changes: [{ field: 'reader', from, to }],
  }]);

  if (action === 'signup') {
    if (isMusicSunday(day)) return back('There\'s music instead of a reading on the first Sunday.');
    const me = mine.find(m => m.id === form.get('memberId')) ?? mine[0];
    const reader = me?.name ?? viewer.name;
    const saved = await readings.create({ id: day, reader, email: viewer.email, at, ...(me && { memberId: me.id }) });
    if (!saved) {
      const taken = await readings.get(day);
      return back(taken?.skipped !== undefined ? 'There\'s no reading that Sunday.' : `Sorry, ${taken?.reader ?? 'someone'} is already signed up for ${sundayLabel(day)}.`);
    }
    await log('', reader);
    return back(`Thank you! ${mine.length > 1 ? `${reader} is` : 'You\'re'} signed up to read on ${sundayLabel(day)}.`);
  }

  if (action === 'cancel') {
    const existing = await readings.get(day);
    const own = existing?.reader && (existing.memberId ? mine.some(m => m.id === existing.memberId) : existing.email === viewer.email);
    if (!own) return back('You aren\'t signed up for that date.');
    await readings.remove(day);
    await log(existing.reader!, '');
    return back(`Your sign-up for ${sundayLabel(day)} was cancelled.`);
  }
  return new Response('Bad request', { status: 400 });
};
