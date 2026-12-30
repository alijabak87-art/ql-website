// Shared helpers for the QL activation functions. Secrets come only from Netlify environment variables.
// The subscription status lives in Supabase (table restaurants), the same place the system reads it from.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const env = k => (globalThis.Netlify && Netlify.env ? Netlify.env.get(k) : process.env[k]) || '';
export const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export const okRid = rid => typeof rid === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(rid);
// b: the paid-until date the link renews from (0 for a first activation), so one link adds one period only once
export const sign = (secret, rid, exp, b = '0') => createHmac('sha256', secret).update(`${rid}.${exp}.${b}`).digest('base64url');
export const sameSig = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
export const clip = (v, n = 120) => String(v == null ? '' : v).slice(0, n);
export const ready = () => !!(env('QL_ACTIVATE_SECRET') && env('SUPABASE_URL') && env('SUPABASE_SECRET_KEY'));

// Supabase REST with the secret key (server side only, never sent to the browser)
export async function db(path, init = {}) {
  const key = env('SUPABASE_SECRET_KEY');
  const headers = { apikey: key, 'content-type': 'application/json', ...(init.headers || {}) };
  if (!key.startsWith('sb_')) headers.authorization = `Bearer ${key}`; // older service_role keys are JWTs
  const r = await fetch(`${env('SUPABASE_URL').replace(/\/$/, '')}/rest/v1/${path}`, { ...init, headers });
  if (!r.ok) throw new Error(`db ${r.status}`);
  return r.status === 204 ? null : r.json();
}
export const getRestaurant = async rid => (await db(`restaurants?id=eq.${rid}&select=id,name,plan,country,status,created_at,paid_until,pay_method,last_notice,plan_next`))[0] || null;

// ---------- subscription dates ----------
export const DAY = 864e5;
export const baseOf = rec => rec && rec.paid_until ? String(Date.parse(rec.paid_until)) : '0';
// one period from the later of today and the current paid-until date
// one period (plan 'monthly' or 'yearly') from the later of today and the current paid-until date
export const nextPaidUntil = (rec, plan) => { const from = new Date(Math.max(Date.now(), rec && rec.paid_until ? Date.parse(rec.paid_until) : 0)); if ((plan || (rec && (rec.plan_next || rec.plan))) === 'yearly') from.setUTCFullYear(from.getUTCFullYear() + 1); else from.setUTCMonth(from.getUTCMonth() + 1); return from.toISOString(); };
// what the customer chose, and what QL should see arrive on Whish
export const choice = rec => (rec.plan_next || rec.plan) === 'yearly' ? { plan: 'yearly', label: 'Yearly', amount: '$490' } : { plan: 'monthly', label: 'Monthly', amount: '$49' };
export const renewLink = (origin, rec, days = 30) => { const exp = Date.now() + days * DAY, b = baseOf(rec); return `${origin}/.netlify/functions/ql-activate?rid=${rec.id}&exp=${exp}&b=${b}&sig=${sign(env('QL_ACTIVATE_SECRET'), rec.id, exp, b)}`; };
export const ownerOf = async rid => (await db(`members?restaurant_id=eq.${rid}&role=eq.owner&select=email,name,phone`))[0] || null;
export const fmtDay = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Qatar' });

// EmailJS from the server (needs the private key); template 'customer' or 'owner'
export async function mail(kind, params) {
  const svc = env('EMAILJS_SERVICE_ID'), pub = env('EMAILJS_PUBLIC_KEY'), priv = env('EMAILJS_PRIVATE_KEY');
  const tpl = kind === 'owner' ? env('EMAILJS_OWNER_TEMPLATE') : (env('EMAILJS_CUSTOMER_TEMPLATE') || 'template_eynk5cm');
  if (!svc || !tpl || !pub || !priv) return false;
  try { const r = await fetch('https://api.emailjs.com/api/v1.0/email/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service_id: svc, template_id: tpl, user_id: pub, accessToken: priv, template_params: params }) }); return r.ok; }
  catch (e) { return false; }
}
