// Called by the sign-up page after a customer subscribes. Checks the new restaurant in Supabase,
// makes a signed Activate link and emails it to the owner through EmailJS (server side).
// Until the environment variables are set it does nothing, and the page sends the owner email itself (without the link).
import { env, json, okRid, clip, ready, getRestaurant, renewLink, choice } from '../lib/ql-shared.mjs';

const DAYS = 14, FRESH_MIN = 60;

export default async req => {
  if (req.method !== 'POST') return json({ ok: false }, 405);
  if (!ready()) return json({ ok: false, reason: 'not-set-up' }, 503);
  let d; try { d = await req.json(); } catch (e) { return json({ ok: false }, 400); }
  if (!okRid(d.rid) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(d.email || ''))) return json({ ok: false }, 400);
  let rec; try { rec = await getRestaurant(d.rid); } catch (e) { return json({ ok: false }, 502); }
  // only a restaurant that was just created and still waits for payment gets an email, so the link can't be used to send mail at will
  if (!rec || rec.status !== 'pending' || Date.now() - Date.parse(rec.created_at) > FRESH_MIN * 6e4) return json({ ok: true, ownerMailed: false });
  const link = renewLink(new URL(req.url).origin, rec, DAYS);
  const svc = env('EMAILJS_SERVICE_ID'), tpl = env('EMAILJS_OWNER_TEMPLATE'), pub = env('EMAILJS_PUBLIC_KEY'), priv = env('EMAILJS_PRIVATE_KEY');
  if (!svc || !tpl || !pub || !priv) return json({ ok: true, ownerMailed: false });
  const phone = clip(d.phone, 40) || '-', name = clip(d.name), email = clip(d.email);
  const plan = rec.plan === 'yearly' ? 'Yearly subscription: $490/year' : 'Monthly subscription: $49/month';
  const country = rec.country === 'LB' ? 'Lebanon' : 'Qatar';
  const params = {
    customer_name: name, customer_email: email, restaurant_name: rec.name, phone, plan, country, payment_method: 'Whish',
    signup_time: new Date().toLocaleString('en-GB', { timeZone: 'Asia/Qatar' }) + ' (Doha time)', activate_link: link,
    subject: `New subscription: ${rec.name}, ${choice(rec).label} ${choice(rec).amount} via Whish from ${phone}`,
    message: `The customer chose ${choice(rec).label}: expect ${choice(rec).amount} via Whish. Match the transfer by the sender's phone number: ${phone}. Restaurant: ${rec.name}. Customer: ${name} (${email}). Plan: ${plan}. Country: ${country}. When the Whish transfer from this number arrives, press Activate and pick 1 month or 1 year for what they paid.`
  };
  try {
    const r = await fetch('https://api.emailjs.com/api/v1.0/email/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service_id: svc, template_id: tpl, user_id: pub, accessToken: priv, template_params: params }) });
    return json({ ok: true, ownerMailed: r.ok });
  } catch (e) { return json({ ok: true, ownerMailed: false }); }
};
