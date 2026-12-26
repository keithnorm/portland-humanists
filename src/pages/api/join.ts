import type { APIRoute } from 'astro';
import { signups, type SignupRecord } from '../../lib/membersStore';

export const prerender = false;

const MAX_WAITING = 300;
const reply = (status: number) => new Response(null, { status });

// Public: queues a signup from the Join form for an admin to approve. It
// creates no member, sends no email and reveals nothing about who has joined.
// Netlify Forms gets the same details separately, as a backup.
export const POST: APIRoute = async ({ request }) => {
  if (Number(request.headers.get('content-length') ?? 0) > 20_000) return reply(413);
  const form = await request.formData();
  const text = (k: string, max = 120) => String(form.get(k) ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

  const name = `${text('firstName', 60)} ${text('lastName', 60)}`.trim();
  const email = text('email', 200).toLowerCase();
  if (!name || !/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(email)) return reply(400);

  const orderId = text('paypalOrderId', 40);
  const paid = /^[A-Z0-9]{5,40}$/.test(orderId);
  const requestId = text('requestId', 40);
  if (!paid && !/^[a-f0-9-]{36}$/.test(requestId)) return reply(400);
  const amount = paid ? Math.round(Number(text('membershipAmount', 12)) * 100) / 100 : 0;
  const type = text('membershipType', 20) as SignupRecord['type'];
  const partner = `${text('jointFirstName', 60)} ${text('jointLastName', 60)}`.trim();

  // Only free signups are capped: a flood of junk mustn't block a real payment.
  if (!paid && (await signups.list()).filter(s => s.status === 'pending').length >= MAX_WAITING) return reply(503);

  const optional = {
    phone: text('phone', 40), address: text('address', 200), city: text('city', 80), state: text('state', 40), zip: text('zip', 12),
    ...(type === 'joint' && { partnerName: partner, partnerPhone: text('jointPhoneNumber', 40) }),
  };
  await signups.create({
    id: paid ? orderId : `free-${requestId}`, at: new Date().toISOString(), name, email,
    type: ['individual', 'joint', 'limited', 'newsletter'].includes(type) ? type : 'individual',
    amount: Number.isFinite(amount) && amount > 0 ? amount : 0,
    ...(paid && { paypalOrderId: orderId }),
    ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v)),
    ...(form.get('lifetimeMember') !== null && { wantsLifetime: true }),
    ...(form.get('volunteer') !== null && { volunteer: true }),
    status: 'pending',
  });
  return reply(204); // Already queued counts as success: it's the same signup.
};
