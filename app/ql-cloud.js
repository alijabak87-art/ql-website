/* QL System cloud: logins and shared data on Supabase.
   Off until ql-config.js sets window.QL_CLOUD = {url, key} (the project URL and its anon / publishable key).
   With it off, or in the demo, everything stays in this browser as before.
   The workspace is saved in parts (core, pl, labour, one per department) so the database itself
   decides who reads what. A part saved by two people at once is merged record by record. */
(function () {
'use strict';
const QL = window.QL;
const CFG = window.QL_CLOUD || {};
const on = !!(CFG.url && CFG.key);
const C = QL.cloud = {on, me: null, ready: Promise.resolve(), status: ''};
if (!on) return;

const LIB = CFG.lib || 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js';
const DK = ['items', 'mains', 'subs', 'sales', 'comps', 'purchases', 'waste', 'orders', 'grn', 'credits', 'batches'];
const PART_OF = {pl: 'pl', staff: 'labour', extras: 'labour'};
const ALL = ['owner', 'gm', 'exec'];
const J = v => JSON.stringify(v === undefined ? null : v);
let sb = null, W = null, rev = {}, base = {}, timer = null, saving = null, again = false, pollT = null;
const local = {current: QL.current, session: QL.session, setSession: QL.setSession};

function loadLib() {
 if (window.supabase && window.supabase.createClient) return Promise.resolve();
 return new Promise((ok, no) => { const s = document.createElement('script'); s.src = LIB; s.onload = ok; s.onerror = () => no(new Error('offline')); document.head.appendChild(s); });
}
const mkClient = persist => window.supabase.createClient(CFG.url, CFG.key, persist ? {auth: {persistSession: true, autoRefreshToken: true, storageKey: 'qls-cloud-auth'}} : {auth: {persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'qls-cloud-tmp'}});
const fail = (e, fb) => { const m = (e && (e.message || e.msg)) || fb || 'error'; return new Error(/already registered|already exists/i.test(m) ? 'exists' : m); };

/* ---------- who is logged in ---------- */
const allDept = () => C.me && ALL.includes(C.me.u.role);
const myDept = () => C.me ? (C.me.u.role === 'bar' ? 'Bar' : C.me.u.dept || 'Main Kitchen') : '';
const canPart = p => p === 'core' || (allDept() ? true : p === 'dept:' + myDept());

/* a small note in this browser so the public pages (homepage, Knowledge, articles) know a subscriber is signed in:
   restaurant name, the name under it and the status. No secrets; cleared on log out. */
const ME_KEY = 'qls-me-v1';
const meNote = () => { try { if (C.me && C.me.r) localStorage.setItem(ME_KEY, JSON.stringify({rid: C.me.r.id, rn: C.me.r.name, on: (C.me.r.owner && C.me.r.owner.name) || C.me.u.name || '', st: C.me.r.status, at: Date.now()})); else localStorage.removeItem(ME_KEY); } catch (e) {} };
async function loadMe() { const m = await loadMe0(); meNote(); return m; }
async function loadMe0() {
 const {data: s} = await sb.auth.getSession();
 const user = s && s.session && s.session.user;
 if (!user) { C.me = null; return null; }
 const {data: m, error} = await sb.from('members').select('*').eq('user_id', user.id).maybeSingle();
 if (error) throw fail(error);
 if (!m) { C.me = null; return null; }
 const {data: rr, error: e2} = await sb.from('restaurants').select('*').eq('id', m.restaurant_id).single();
 if (e2) throw fail(e2);
 let users = [], logins = [], owner = {id: 'owner', name: m.name, email: m.email, phone: m.phone, role: 'owner', login: m.login || ''};
 if (m.role === 'owner') {
  const [{data: mm}, {data: ll}] = await Promise.all([sb.from('members').select('*').eq('restaurant_id', rr.id).order('created_at'), sb.from('logins').select('*').eq('restaurant_id', rr.id).order('at', {ascending: false}).limit(300)]);
  users = (mm || []).filter(x => x.role !== 'owner').map(x => ({id: x.user_id, name: x.name, email: x.email, login: x.login || '', role: x.role, dept: x.dept}));
  logins = (ll || []).map(l => ({uid: l.user_id, name: l.name, role: l.role, at: l.at}));
 } else owner = {id: 'owner', name: '', email: '', role: 'owner'};
 const r = {id: rr.id, handle: rr.handle || '', name: rr.name, plan: rr.plan, cuisine: rr.cuisine, country: rr.country, status: rr.status, activatedAt: rr.activated_at, paidUntil: rr.paid_until || null, planNext: rr.plan_next || '', paidClaimAt: rr.paid_claim_at || null, payMethod: rr.pay_method || 'whish', created: Date.parse(rr.created_at), cloud: true, owner, users, logins, outbox: []};
 const u = m.role === 'owner' ? owner : {id: m.user_id, name: m.name, email: m.email, login: m.login || '', role: m.role, dept: m.role === 'bar' ? 'Bar' : m.dept};
 C.me = {r, u};
 return C.me;
}
C.refresh = () => loadMe().catch(() => C.me);

/* the demo keeps running in this browser; everything else comes from the database */
const isDemo = () => { const s = local.session(); return !!(s && s.rid === 'demo'); };
QL.current = () => isDemo() ? local.current() : C.me;
QL.session = () => isDemo() ? local.session() : (C.me ? {rid: C.me.r.id, uid: C.me.u.id, dept: (QL.LS.get('qls-cloud-dept') || {})[C.me.u.id] || ''} : null);
QL.setSession = s => {
 if (s && s.rid === 'demo') return local.setSession(s);
 if (!s) { local.setSession(null); if (C.me) { C.logout(); } return; }
 if (C.me && 'dept' in s) { const d = QL.LS.get('qls-cloud-dept') || {}; d[C.me.u.id] = s.dept; QL.LS.set('qls-cloud-dept', d); }
};

C.ready = (async () => {
 try { await loadLib(); sb = mkClient(true); await loadMe(); C.status = 'ok'; }
 catch (e) { C.status = 'offline'; }
})();

C.signup = async ({name, restaurant, phone, email, pass, plan, cuisine, country, login}) => {
 await C.ready; if (!sb) throw new Error('offline');
 const {data, error} = await sb.auth.signUp({email: email.trim(), password: pass, options: {data: {name}}});
 if (error) throw fail(error);
 if (data.user && Array.isArray(data.user.identities) && !data.user.identities.length) throw new Error('exists');
 if (!data.session) throw new Error('confirm');
 const args = {p_name: restaurant, p_owner: name, p_phone: phone || '', p_plan: plan || 'monthly', p_cuisine: cuisine || 'lebanese', p_country: country === 'LB' ? 'LB' : 'QA'};
 let {error: e2} = await sb.rpc('create_restaurant', Object.assign({p_login: login || ''}, args));
 if (e2 && /function|schema cache/i.test(e2.message || '')) ({error: e2} = await sb.rpc('create_restaurant', args));
 if (e2) throw fail(e2);
 await loadMe(); await sb.rpc('record_login');
 W = null; rev = {}; base = {};
 return C.me.r.id;
};
C.login = async (email, pass) => {
 await C.ready; if (!sb) throw new Error('offline');
 local.setSession(null);
 /* a username (ali@aliis): the database gives back the login address, only when the password is right */
 if (!QL.isMail(email)) { const {data: em, error: e0} = await sb.rpc('login_email', {p_login: String(email).trim().toLowerCase(), p_pass: pass}); if (e0 || !em) throw new Error('bad'); email = em; }
 const {error} = await sb.auth.signInWithPassword({email: email.trim(), password: pass});
 if (error) throw new Error('bad');
 if (!await loadMe()) { await sb.auth.signOut(); throw new Error('bad'); }
 sb.rpc('record_login').then(() => {}, () => {});
 W = null; rev = {}; base = {};
 return C.me;
};
C.logout = async () => { try { await C.flush(); } catch (e) {} stopPoll(); C.me = null; meNote(); W = null; rev = {}; base = {}; if (sb) await sb.auth.signOut(); };

/* ---------- the owner's user list ---------- */
C.addUser = async ({name, email, role, dept, pass}) => {
 const {error} = await sb.rpc('add_invite', {p_email: email, p_name: name, p_role: role, p_dept: dept || ''});
 if (error) throw fail(error);
 const tmp = mkClient(false);
 const {data, error: e2} = await tmp.auth.signUp({email: email.trim(), password: pass, options: {data: {name}}});
 if (e2 || (data.user && Array.isArray(data.user.identities) && !data.user.identities.length)) { await sb.rpc('drop_invite', {p_email: email}); throw fail(e2, 'exists'); }
 try { await tmp.auth.signOut(); } catch (e) {}
 await loadMe();
};
C.setMyLogin = async login => { const {error} = await sb.rpc('set_my_login', {p_login: login}); if (error) throw fail(error); await loadMe(); };
/* the owner starts again in a new place: the database checks the login and password, then wipes the working data */
C.resetWorkspace = async ({login, pass, confirm}) => {
 const {error} = await sb.rpc('reset_workspace', {p_login: String(login || '').trim().toLowerCase(), p_pass: pass, p_confirm: confirm});
 if (error) throw new Error(/bad login/.test(error.message) ? 'bad' : /confirm/.test(error.message) ? 'confirm' : 'error');
 stopPoll(); W = null; rev = {}; base = {}; await loadMe();
};
/* the owner asks for another plan; QL sees it in its emails and the next Renew uses it */
C.requestPlan = async (plan, pay) => {
 const {error} = await sb.rpc('request_plan', {p_plan: plan}); if (error) throw fail(error);
 const r = C.me && C.me.r, y = plan === 'yearly';
 if (r && pay && plan !== r.plan && window.QL_MAIL) window.QL_MAIL({subject: `Plan change: ${r.name} wants ${y ? 'yearly ($490)' : 'monthly ($49)'}, paid via Whish from ${pay.phone}`, message: `${r.name} asked to move to the ${y ? 'yearly' : 'monthly'} plan and says they paid ${y ? '$490' : '$49'} via Whish from ${pay.phone}${pay.ref ? ' (reference: ' + pay.ref + ')' : ''}. Owner: ${r.owner.name} (${r.owner.email}). Paid until: ${r.paidUntil || 'not set'}. Check Whish, then press Renew in the next renewal email and pick ${y ? '1 year' : '1 month'}.`, restaurant_name: r.name, customer_name: r.owner.name, customer_email: r.owner.email, phone: pay.phone, plan: y ? 'Yearly subscription: $490/year' : 'Monthly subscription: $49/month', payment_method: 'Whish'});
 await loadMe();
};
/* "Already paid?": the owner says the transfer is done; the page shows Under review until QL activates */
C.claimPaid = async () => { const {error} = await sb.rpc('claim_paid'); if (error) throw fail(error); await loadMe(); };
C.removeUser = async id => { const {error} = await sb.rpc('remove_member', {p_user: id}); if (error) throw fail(error); await loadMe(); };
C.setPassword = async (id, pass) => { const {error} = await sb.rpc('set_member_password', {p_user: id, p_pass: pass}); if (error) throw fail(error); };
C.setDept = async (id, dept) => { const {error} = await sb.rpc('set_member_dept', {p_user: id, p_dept: dept}); if (error) throw fail(error); await loadMe(); };
C.updateRestaurant = async ({name, cuisine, owner}) => { const {error} = await sb.rpc('update_restaurant', {p_name: name || '', p_cuisine: cuisine || '', p_owner: owner || ''}); if (error) throw fail(error); await loadMe(); };

/* ---------- the workspace in parts ---------- */
function split(w) {
 const parts = {core: {}, pl: {}, labour: {}};
 Object.keys(w).forEach(k => { if (DK.includes(k) || k === 'deptOf') return; parts[PART_OF[k] || 'core'][k] = w[k]; });
 const locs = (w.settings && w.settings.locations && w.settings.locations.length) ? w.settings.locations : ['Main Kitchen'];
 if (!allDept()) { const p = parts['dept:' + myDept()] = {}; DK.forEach(k => { p[k] = w[k] || []; }); return parts; }
 const views = locs.map(l => QL.deptView(w, l));
 locs.forEach(l => { parts['dept:' + l] = {}; });
 DK.forEach(k => {
  const sets = views.map(v => new Set(v[k] || [])), out = locs.map(() => []);
  (w[k] || []).forEach(o => { let i = sets.findIndex(s => s.has(o)); if (i < 0) i = 0; out[i].push(o); });
  locs.forEach((l, i) => { parts['dept:' + l][k] = out[i]; });
 });
 return parts;
}
function join(parts) {
 const w = Object.assign({}, parts.core || {}, parts.pl || {}, parts.labour || {});
 const order = ((w.settings && w.settings.locations) || []).map(l => 'dept:' + l);
 const dps = [...order.filter(p => parts[p]), ...Object.keys(parts).filter(p => p.startsWith('dept:') && !order.includes(p))];
 DK.forEach(k => { const seen = new Set(); w[k] = []; dps.forEach(p => ((parts[p] || {})[k] || []).forEach(o => { const id = o && o.id; if (id && seen.has(id)) return; if (id) seen.add(id); w[k].push(o); })); });
 return w;
}
/* three-way merge: what this browser changed wins, everything else takes the other person's newer copy */
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const idList = a => Array.isArray(a) && a.length > 0 && a.every(x => isObj(x) && x.id != null);
function merge(b, l, r) {
 if (J(l) === J(b)) return r;
 if (J(r) === J(b) || J(l) === J(r)) return l;
 if ((idList(l) || idList(r) || idList(b)) && [b, l, r].every(x => x == null || Array.isArray(x))) {
  const B = new Map((b || []).map(x => [x.id, x])), L = new Map((l || []).map(x => [x.id, x])), R = new Map((r || []).map(x => [x.id, x]));
  const out = [];
  (r || []).forEach(x => { const id = x.id; if (!L.has(id)) { if (B.has(id) && J(B.get(id)) === J(x)) return; out.push(x); return; } out.push(B.has(id) ? merge(B.get(id), L.get(id), x) : L.get(id)); });
  (l || []).forEach(x => { const id = x.id; if (R.has(id)) return; if (B.has(id)) { if (J(B.get(id)) !== J(x)) out.push(x); return; } out.push(x); });
  return out;
 }
 if (isObj(l) && isObj(r)) {
  const o = {}, bb = isObj(b) ? b : {};
  new Set([...Object.keys(l), ...Object.keys(r)]).forEach(k => {
   const inL = k in l, inR = k in r, inB = k in bb;
   if (inL && inR) o[k] = merge(bb[k], l[k], r[k]);
   else if (inL) { if (!inB || J(bb[k]) !== J(l[k])) o[k] = l[k]; }
   else if (inR) { if (!inB || J(bb[k]) !== J(r[k])) o[k] = r[k]; }
  });
  return o;
 }
 return l;
}

C.loadWS = async () => {
 await C.ready;
 if (!C.me) return null;
 const {data, error} = await sb.from('ws_parts').select('part,data,rev').eq('restaurant_id', C.me.r.id);
 if (error) throw fail(error);
 rev = {}; base = {};
 if (!data || !data.length) { W = null; return null; }
 const parts = {};
 data.forEach(p => { parts[p.part] = p.data; rev[p.part] = p.rev; base[p.part] = J(p.data); });
 W = join(parts);
 startPoll();
 return W;
};
/* called on every save: the parts that changed go up a moment later */
C.queue = w => { if (!C.me || C.me.r.status !== 'active') return; W = w; clearTimeout(timer); timer = setTimeout(() => C.flush(), 1200); };
C.flush = async () => {
 clearTimeout(timer);
 if (!W || !C.me) return;
 if (saving) { again = true; return saving; }
 saving = (async () => {
  let changed = false;
  const parts = split(W);
  for (const p of Object.keys(parts)) {
   if (!canPart(p)) continue;
   let mine = parts[p];
   if (J(mine) === (base[p] || (rev[p] ? null : J({})))) continue;
   for (let tries = 0; tries < 4; tries++) {
    const {data, error} = await sb.rpc('save_part', {p_part: p, p_data: mine, p_rev: rev[p] || 0});
    if (error) { C.status = 'error'; emit('error', error.message); break; }
    if (data.ok) { rev[p] = data.rev; base[p] = J(mine); C.status = 'ok'; break; }
    const theirs = data.data || {};
    mine = merge(base[p] ? JSON.parse(base[p]) : {}, mine, theirs);
    base[p] = J(theirs); rev[p] = data.rev; parts[p] = mine; changed = true;
   }
  }
  if (changed) { Object.assign(W, join(Object.assign(split(W), parts))); emit('remote'); }
 })();
 try { await saving; } finally { saving = null; }
 if (again) { again = false; return C.flush(); }
};
/* other people's saves come in every 20 seconds and when the window comes back */
async function pull() {
 if (!W || !C.me || document.hidden) return;
 const {data, error} = await sb.from('ws_parts').select('part,rev').eq('restaurant_id', C.me.r.id);
 if (error || !data) return;
 const newer = data.filter(p => (rev[p.part] || 0) < p.rev).map(p => p.part);
 if (!newer.length) return;
 await C.flush();
 const {data: got} = await sb.from('ws_parts').select('part,data,rev').eq('restaurant_id', C.me.r.id).in('part', newer);
 if (!got || !got.length) return;
 const parts = split(W);
 got.forEach(p => { parts[p.part] = p.data; rev[p.part] = p.rev; base[p.part] = J(p.data); });
 Object.assign(W, join(parts));
 emit('remote');
}
function startPoll() { stopPoll(); pollT = setInterval(pull, 20000); }
function stopPoll() { clearInterval(pollT); pollT = null; }
document.addEventListener('visibilitychange', () => { if (!document.hidden) { pull(); C.refresh(); } else C.flush(); });
addEventListener('pagehide', () => { C.flush(); });
const emit = (type, msg) => document.dispatchEvent(new CustomEvent('ql-cloud', {detail: {type, msg}}));
C._test = {split, join, merge};
})();
