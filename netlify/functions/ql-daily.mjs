// Runs every morning (06:00 UTC, 9 AM Doha). For each open subscription with a paid-until date:
// - Whish payers, last 5 days before the date: one reminder email a day to the owner to pay via Whish.
//   On the first of those days QL (the site owner) also gets an email with a Renew button for when the transfer arrives.
// - After the date (Whish or card): 3 grace days, still open, with a daily notice.
// - After the grace days: the restaurant is paused (status 'suspended'). Nothing is deleted; Renew opens it again.
import { env, ready, db, mail, ownerOf, renewLink, fmtDay, DAY, choice } from '../lib/ql-shared.mjs';

export const config = { schedule: '0 6 * * *' };
const SITE = 'https://hospitalityql.com', WHISH = '+961 81 994 211', REMIND = 5, GRACE = 3;
const today = () => new Date().toISOString().slice(0, 10);
const daysTo = iso => Math.ceil((Date.parse(iso) - Date.now()) / DAY);

export async function run(now = Date.now()) {
  if (!ready()) return { ok: false, reason: 'not-set-up' };
  const rows = await db('restaurants?status=eq.active&paid_until=not.is.null&select=id,name,plan,plan_next,country,status,paid_until,pay_method,last_notice');
  const out = [];
  for (const r of rows) {
    if (r.last_notice === today()) continue;
    const left = daysTo(r.paid_until), until = fmtDay(r.paid_until), whish = r.pay_method !== 'card';
    const plan = (r.plan_next || r.plan) === 'yearly' ? 'Yearly subscription: $490/year' : 'Monthly subscription: $49/month';
    const ch = choice(r);
    let o; try { o = await ownerOf(r.id); } catch (e) { continue; }
    if (!o) continue;
    const base = { customer_name: o.name, customer_email: o.email, restaurant_name: r.name, phone: o.phone || '-', plan, country: r.country === 'LB' ? 'Lebanon' : 'Qatar' };
    if (left <= -GRACE) {
      await db(`restaurants?id=eq.${r.id}&status=eq.active`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ status: 'suspended', last_notice: today() }) });
      await mail('customer', { ...base, subject: `Your QL subscription for ${r.name} is paused`, message: `Hi ${o.name}, your QL subscription for ${r.name} ended on ${until} and the 3 extra days have passed, so the system is paused. All your data is kept. To open it again, pay via Whish to ${WHISH} and send us the transfer screenshot on WhatsApp, or contact QL.` });
      await mail('owner', { ...base, payment_method: whish ? 'Whish' : 'Card', subject: `Paused: ${r.name} (not renewed)`, message: `${r.name} was paused today: paid until ${until}, 3 grace days passed. Data is kept. They chose ${ch.label} (${ch.amount}). When they pay, press Renew and pick 1 month or 1 year.`, activate_link: renewLink(SITE, r) });
      out.push([r.name, 'paused']); continue;
    }
    if (left <= 0) {
      const g = GRACE + left;
      await mail('customer', { ...base, subject: `Your QL subscription for ${r.name} has ended`, message: `Hi ${o.name}, your QL subscription for ${r.name} ended on ${until}. The system stays open for ${g} more day${g === 1 ? '' : 's'}, then it is paused (your data is kept). ${whish ? `Pay via Whish to ${WHISH} and send us the transfer screenshot on WhatsApp.` : 'Please check the card on your subscription.'}` });
      await db(`restaurants?id=eq.${r.id}`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ last_notice: today() }) });
      out.push([r.name, 'grace', g]); continue;
    }
    if (whish && left <= REMIND) {
      await mail('customer', { ...base, subject: `QL subscription: ${left} day${left === 1 ? '' : 's'} left for ${r.name}`, message: `Hi ${o.name}, your QL subscription for ${r.name} is paid until ${until} (${left} day${left === 1 ? '' : 's'} left). To renew, pay ${ch.amount} (${ch.label.toLowerCase()}) via Whish to ${WHISH} and send us the transfer screenshot on WhatsApp. You can switch plan on Plan & billing.` });
      if (!r.last_notice || left === REMIND) await mail('owner', { ...base, payment_method: 'Whish', subject: `Renewal due: ${r.name}, ${ch.label} ${ch.amount}, ${until}`, message: `${r.name} is paid until ${until}. The customer chose ${ch.label}: expect ${ch.amount} via Whish from ${o.phone || 'their phone'}. Reminders go to them daily. When the transfer arrives, press Renew and pick 1 month or 1 year for what they paid.`, activate_link: renewLink(SITE, r) });
      await db(`restaurants?id=eq.${r.id}`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ last_notice: today() }) });
      out.push([r.name, 'reminder', left]);
    }
  }
  return { ok: true, done: out };
}

export default async () => { try { return new Response(JSON.stringify(await run()), { headers: { 'content-type': 'application/json' } }); } catch (e) { return new Response(JSON.stringify({ ok: false }), { status: 500 }); } };
