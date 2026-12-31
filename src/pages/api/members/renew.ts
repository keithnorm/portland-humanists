import type { APIRoute } from 'astro';
import { getDirectory, getRenewal, createRenewal, findAllByEmail, type RenewalRecord } from '../../../lib/membersStore';
import { emailCommittee } from '../../../lib/committeeEmail';
import { formatDay, formatMoney, pacificDay, RENEWAL_TYPES } from '../../../lib/memberFields';

export const prerender = false;

const json = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// A member renewed. Nothing on their record changes here: the Membership
// Committee gets an email, checks the payment in PayPal, and updates their
// spreadsheet, which the website then reads. Safe to send twice.
export const POST: APIRoute = async ({ request, locals, url }) => {
  const viewer = locals.member!;
  const form = await request.formData();
  const text = (k: string, max: number) => String(form.get(k) ?? '').trim().slice(0, max);

  const mine = findAllByEmail(await getDirectory(), viewer.email);
  const member = mine.find(m => m.id === form.get('memberId'));
  if (!member) return json(403, { error: 'not-your-record' });

  const type = text('type', 20) as RenewalRecord['type'];
  if (!['individual', 'joint', 'limited'].includes(type)) return json(400, { error: 'type' });

  const orderId = text('paypalOrderId', 40);
  const requestId = text('requestId', 40);
  if (orderId ? !/^[A-Z0-9]{5,40}$/.test(orderId) : !/^[a-f0-9-]{36}$/.test(requestId)) return json(400, { error: 'id' });
  const amount = orderId ? Math.round(Number(text('amount', 12)) * 100) / 100 : 0;
  if (!Number.isFinite(amount) || amount < 0) return json(400, { error: 'amount' });

  const id = orderId || `free-${requestId}`;
  const already = await getRenewal(id);
  if (already) return already.memberIds[0] === member.id ? json(200, { ok: true }) : json(409, { error: 'used' });

  // A couple sharing one login can only mean each other. Otherwise the admin
  // matches the name they typed.
  const partners = type === 'joint' && mine.length === 2 ? mine.filter(m => m !== member) : [];
  const partnerName = type === 'joint' && !partners.length ? text('partnerName', 100) : '';
  const renewal: RenewalRecord = {
    id, at: new Date().toISOString(), memberIds: [member, ...partners].map(m => m.id), memberName: member.name,
    email: viewer.email, type, amount, status: 'received',
    ...(orderId && { paypalOrderId: orderId }),
    ...(partnerName && { partnerName }),
    ...(form.get('wantsLifetime') === 'yes' && !member.lifetime && { wantsLifetime: true }),
  };
  if (!(await createRenewal(renewal))) return json(200, { ok: true }); // sent twice at the same moment
  const names = [member, ...partners].map(m => m.name).concat(partnerName || []);
  await emailCommittee(url.origin, {
    id, at: renewal.at, name: member.name, email: viewer.email,
    subject: `Membership renewal: ${names.join(' and ')}`,
    message: [
      `${names.join(' and ')} renewed on the website on ${formatDay(pacificDay(new Date(renewal.at)))}.`,
      '',
      `Membership: ${RENEWAL_TYPES[type]}`,
      `Payment: ${amount > 0 ? formatMoney(amount) : 'None'}`,
      ...(orderId ? [`PayPal payment number: ${orderId} (please check it arrived)`] : []),
      ...(renewal.wantsLifetime ? ['Asked to become a lifetime member: Yes'] : []),
      ...(type === 'joint' && !partners.length && !partnerName ? ["Joint, but they didn't give the other person's name."] : []),
      '',
      `Email: ${viewer.email}`,
      `Phone: ${member.phone ?? ''}`,
      `Address: ${[member.address, member.city, member.state, member.zip].filter(Boolean).join(', ')}`,
      '',
      "Please update the membership spreadsheet. The website will pick up the new date from there within an hour or so.",
    ].join('\n'),
  });
  return json(200, { ok: true });
};
