// Shared helpers for the QL activation functions. Secrets come only from Netlify environment variables.
// The subscription status lives in Supabase (table restaurants), the same place the system reads it from.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const env = k => (globalThis.Netlify && Netlify.env ? Netlify.env.get(k) : process.env[k]) || '';
export const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export const okRid = rid => typeof rid === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(rid);
export const sign = (secret, rid, exp) => createHmac('sha256', secret).update(`${rid}.${exp}`).digest('base64url');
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
export const getRestaurant = async rid => (await db(`restaurants?id=eq.${rid}&select=id,name,plan,country,status,created_at`))[0] || null;
