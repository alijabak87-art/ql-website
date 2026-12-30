// Paddle (card payments) tells the site about each subscription here. Paddle charges the card every month or year
// by itself; each renewal moves paid_until to the end of the new billing period, so the account stays open.
// A failed or cancelled renewal simply stops moving the date: the daily job then gives the 3 grace days and pauses.
// Off until PADDLE_WEBHOOK_SECRET is set (Paddle > Developer tools > Notifications > the endpoint's secret key).
import { createHmac } from 'node:crypto';
import { env, json, okRid, db, sameSig } from '../lib/ql-shared.mjs';

const verify = (raw, header, secret) => {
  const parts = Object.fromEntries(String(header || '').split(';').map(x => x.split('=')));
  if (!parts.ts || !parts.h1 || Math.abs(Date.now() / 1000 - Number(parts.ts)) > 300) return false;
  return sameSig(parts.h1, createHmac('sha256', secret).update(`${parts.ts}:${raw}`).digest('hex'));
};

export default async req => {
  if (req.method !== 'POST') return json({ ok: false }, 405);
  const secret = env('PADDLE_WEBHOOK_SECRET');
  if (!secret) return json({ ok: false, reason: 'not-set-up' }, 503);
  const raw = await req.text();
  if (!verify(raw, req.headers.get('paddle-signature'), secret)) return json({ ok: false }, 401);
  let ev; try { ev = JSON.parse(raw); } catch (e) { return json({ ok: false }, 400); }
  const d = ev.data || {}, rid = d.custom_data && d.custom_data.rid;
  if (!/^subscription\./.test(ev.event_type || '') || !okRid(rid)) return json({ ok: true, ignored: true });
  const end = d.current_billing_period && d.current_billing_period.ends_at;
  const patch = { pay_method: 'card', paddle_sub_id: String(d.id || '').slice(0, 60) };
  if (['active', 'trialing'].includes(d.status) && end) Object.assign(patch, { status: 'active', paid_until: end, last_notice: null });
  try { await db(`restaurants?id=eq.${rid}`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify(patch) }); }
  catch (e) { return json({ ok: false }, 502); }
  return json({ ok: true });
};
