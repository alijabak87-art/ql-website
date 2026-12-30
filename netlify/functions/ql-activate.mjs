// Opened from the Activate / Renew button in the owner's email. Opening the link only shows a confirm page
// (mail apps open links on their own to scan them); pressing the button there opens the restaurant in Supabase
// and adds one period (a month or a year) to its paid-until date. A link adds its period once only.
import { env, okRid, sign, sameSig, ready, db, getRestaurant, baseOf, nextPaidUntil, fmtDay, choice } from '../lib/ql-shared.mjs';

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (title, body, status = 200) => new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#14110e;color:#f3ece0;font:17px/1.6 system-ui,sans-serif;padding:24px}main{max-width:460px;text-align:center}h1{font-size:28px;margin:0 0 10px;color:#c79a4b}button{font:inherit;font-weight:600;background:transparent;color:#f3ece0;border:1.5px solid #c79a4b;border-radius:10px;padding:12px 22px;cursor:pointer;margin:12px 6px 0}button.pick{background:#c79a4b;color:#14110e}small{display:block;opacity:.75;margin-top:4px}</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
const p = t => `<p>${esc(t)}</p>`;

export default async req => {
  if (!ready()) return page('Not set up', p('Activation is not set up on this site yet.'), 503);
  const q = new URL(req.url).searchParams, rid = q.get('rid') || '', exp = Number(q.get('exp')), b = q.get('b') || '0', sig = q.get('sig') || '';
  if (!okRid(rid) || !exp || !/^\d+$/.test(b) || !sameSig(sig, sign(env('QL_ACTIVATE_SECRET'), rid, exp, b))) return page('Link not valid', p('This activation link is not valid.'), 400);
  let rec; try { rec = await getRestaurant(rid); } catch (e) { return page('Try again', p('Could not reach the QL database. Try again in a minute.'), 502); }
  if (!rec) return page('Account not found', p('No subscription was found for this link.'), 404);
  const ch = choice(rec), first = rec.status === 'pending' && !rec.paid_until;
  if (baseOf(rec) !== b) return page('Already done', p(rec.status === 'active' && rec.paid_until ? `${rec.name} is active (${rec.plan === 'yearly' ? 'yearly' : 'monthly'}) and paid until ${fmtDay(rec.paid_until)}.` : `This link was already used for ${rec.name}.`));
  if (Date.now() > exp) return page('Link expired', p('This link has expired. Renew this restaurant in Supabase: Table Editor > restaurants > status = active and a new paid_until date.'), 410);
  const verb = first ? 'Activate' : 'Renew';
  if (req.method !== 'POST') {
    const btn = (pl, txt) => `<button type="submit" name="period" value="${pl}"${ch.plan === pl ? ' class="pick"' : ''}>${verb} ${txt}<small>until ${fmtDay(nextPaidUntil(rec, pl))}</small></button>`;
    return page(`${verb} ${rec.name}?`, p(`The customer chose ${ch.label}: expect ${ch.amount} on Whish.`) + p('Check the transfer, then press the period it pays for.') + `<form method="post">${btn('monthly', '1 month ($49)')}${btn('yearly', '1 year ($490)')}</form>`);
  }
  let period = 'monthly'; try { const f = await req.formData(); period = f.get('period') === 'yearly' ? 'yearly' : 'monthly'; } catch (e) {}
  const until = nextPaidUntil(rec, period);
  const match = rec.paid_until ? `paid_until=eq.${encodeURIComponent(rec.paid_until)}` : 'paid_until=is.null';
  try { await db(`restaurants?id=eq.${rid}&${match}`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ status: 'active', activated_at: new Date().toISOString(), paid_until: until, last_notice: null, plan: period, plan_next: null }) }); }
  catch (e) { return page('Try again', p('Could not save. Try again in a minute.'), 502); }
  return page(first ? 'Subscription activated' : 'Subscription renewed', p(`${rec.name} is open on the ${period} plan, paid until ${fmtDay(until)}. Their system opens the next time they open it.`));
};
