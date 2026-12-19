// Máximus Acadêmico: servidor do gerador (Cloudflare Workers, plano gratuito).
// Tenta as IAs gratuitas na ordem de PROVIDERS e passa para a próxima se uma falhar ou estourar o limite.
// As chaves ficam em segredos do Worker, nunca no site.

const DEFAULT_ORDER = 'gemini,groq,openrouter,mistral,cerebras';
const MAX_PROMPT = 14000;

const cors = (origin, env) => {
  const ok = (env.ALLOWED_ORIGIN || '*').split(',').map(s => s.trim());
  const allow = ok.includes('*') || ok.includes(origin) ? (origin || '*') : ok[0];
  return {
    'access-control-allow-origin': allow,
    'access-control-allow-headers': 'content-type,x-access-code,authorization',
    'access-control-allow-methods': 'POST,GET,OPTIONS',
    'vary': 'origin',
  };
};
const json = (obj, status, h) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...h } });

const SYSTEM = 'Você é redator acadêmico brasileiro. Escreva apenas o texto pedido, em português do Brasil, sem markdown, sem saudações, sem comentários sobre você e sem oferecer ajuda ao final.';

async function openaiCompat(url, key, model, prompt, extraHeaders = {}) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key, ...extraHeaders },
    body: JSON.stringify({ model, temperature: 0.7, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }] }),
  });
  if (!r.ok) throw new Error('http ' + r.status);
  const j = await r.json();
  const t = j.choices?.[0]?.message?.content;
  if (!t) throw new Error('vazio');
  return t;
}

const PROVIDERS = {
  async anthropic(env, prompt) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
        max_tokens: 3000,
        system: SYSTEM,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!r.ok) throw new Error('anthropic http ' + r.status);
    const j = await r.json();
    const t = (j.content || []).map(p => p.text || '').join('');
    if (!t) throw new Error('anthropic vazio');
    return t;
  },
  async gemini(env, prompt) {
    // Cada modelo tem limite próprio no plano grátis: se um estourar, tenta o próximo.
    const models = (env.GEMINI_MODEL || 'gemini-flash-latest,gemini-2.5-flash,gemini-2.5-flash-lite,gemini-flash-lite-latest').split(',').map(s => s.trim()).filter(Boolean);
    let last = 'sem modelo';
    for (const model of models) {
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM }] },
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.7 },
          }),
        });
        if (!r.ok) { last = model + ' http ' + r.status; continue; }
        const j = await r.json();
        const t = j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('');
        if (t) return t;
        last = model + ' vazio';
      } catch (e) { last = model + ' ' + e.message; }
    }
    throw new Error(last);
  },
  groq: (env, p) => openaiCompat('https://api.groq.com/openai/v1/chat/completions', env.GROQ_API_KEY, env.GROQ_MODEL || 'openai/gpt-oss-120b', p),
  async openrouter(env, p) {
    let model = env.OPENROUTER_MODEL;
    if (!model) {
      // escolhe automaticamente um modelo gratuito disponível agora
      const r = await fetch('https://openrouter.ai/api/v1/models');
      const list = (await r.json()).data || [];
      const free = list.filter(m => m.id.endsWith(':free') && (m.context_length || 0) >= 32000)
        .sort((a, b) => (b.context_length || 0) - (a.context_length || 0));
      if (!free.length) throw new Error('sem modelo gratis');
      model = free[0].id;
    }
    return openaiCompat('https://openrouter.ai/api/v1/chat/completions', env.OPENROUTER_API_KEY, model, p);
  },
  mistral: (env, p) => openaiCompat('https://api.mistral.ai/v1/chat/completions', env.MISTRAL_API_KEY, env.MISTRAL_MODEL || 'mistral-small-latest', p),
  cerebras: (env, p) => openaiCompat('https://api.cerebras.ai/v1/chat/completions', env.CEREBRAS_API_KEY, env.CEREBRAS_MODEL || 'gpt-oss-120b', p),
};
const KEYS = { anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY', groq: 'GROQ_API_KEY', openrouter: 'OPENROUTER_API_KEY', mistral: 'MISTRAL_API_KEY', cerebras: 'CEREBRAS_API_KEY' };

async function withTimeout(p, ms) {
  let t; const to = new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); });
  try { return await Promise.race([p, to]); } finally { clearTimeout(t); }
}

async function quota(env, code) {
  if (!env.QUOTA) return true; // sem KV: sem limite por código
  const limit = parseInt(env.DAILY_LIMIT || '60', 10);
  const k = 'q:' + code + ':' + new Date().toISOString().slice(0, 10);
  const n = parseInt((await env.QUOTA.get(k)) || '0', 10);
  if (n >= limit) return false;
  await env.QUOTA.put(k, String(n + 1), { expirationTtl: 90000 });
  return true;
}

// ---------- contas, créditos, Pix, suporte e painel do desenvolvedor ----------
const b64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const b64e = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const LABEL = { tcc: 'TCC', estagio: 'Estágio', portfolio: 'Portfólio', extensao: 'Projeto de extensão' };
// serviço avulso (não gera crédito): a escola assina o estágio ou o projeto de extensão do aluno
const SERV = { assinatura: 'Assinatura da escola' };
const pricesBase = env => ({ tcc: 590, estagio: 290, portfolio: 290, extensao: 250, assinatura: 200, ...JSON.parse(env.PRICES || '{}') });
let jwksCache = { at: 0, keys: null };
async function verifyFirebase(env, token) {
  const [h, p, sig] = String(token || '').split('.');
  if (!sig) throw new Error('token');
  const head = JSON.parse(new TextDecoder().decode(b64u(h)));
  const pay = JSON.parse(new TextDecoder().decode(b64u(p)));
  const pid = env.FIREBASE_PROJECT_ID, now = Math.floor(Date.now() / 1000);
  if (head.alg !== 'RS256' || pay.aud !== pid || pay.iss !== 'https://securetoken.google.com/' + pid || !pay.sub || pay.exp < now || pay.iat > now + 300) throw new Error('token');
  if (!jwksCache.keys || Date.now() - jwksCache.at > 3600e3) {
    const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
    jwksCache = { at: Date.now(), keys: (await r.json()).keys };
  }
  const jwk = jwksCache.keys.find(k => k.kid === head.kid);
  if (!jwk) throw new Error('token');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(sig), new TextEncoder().encode(h + '.' + p)))) throw new Error('token');
  return { uid: pay.sub, email: pay.email || '', verified: !!pay.email_verified };
}

const pricesOf = async env => { let o = {}; try { o = JSON.parse((await env.DB.get('cfg:prices')) || '{}'); } catch {} return { ...pricesBase(env), ...o }; };
// registro de eventos: a chave ordena do mais novo para o mais antigo e os dados vão nos metadados (listagem barata)
async function evAdd(env, t, data = {}) {
  try {
    const at = Date.now();
    await env.DB.put('ev:' + String(9e12 - at).padStart(13, '0') + ':' + Math.random().toString(36).slice(2, 6), '1', { metadata: { t, at, ...data }, expirationTtl: 86400 * 400 });
  } catch {}
}
async function evList(env, max = 1000) {
  const seen = new Set();
  return (await env.DB.list({ prefix: 'ev:', limit: max })).keys.map(k => k.metadata).filter(e => { if (!e) return false; if (e.t === 'pay' && e.payId) { if (seen.has(e.payId)) return false; seen.add(e.payId); } return true; });
}
const isAdmin = (env, u) => (env.ADMIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean).includes(u.email.toLowerCase());
const getN = async (env, k) => parseInt((await env.DB.get(k)) || '0', 10);
const credKey = (uid, prod) => 'cred:' + uid + ':' + prod;
const addCred = async (env, uid, prod, n) => env.DB.put(credKey(uid, prod), String(Math.max(0, (await getN(env, credKey(uid, prod))) + n)));
async function credits(env, uid) { const o = {}; for (const p of Object.keys(LABEL)) o[p] = await getN(env, credKey(uid, p)); return o; }

// pagamento: confere no Mercado Pago (fonte da verdade) e libera 1 crédito do produto, uma única vez
async function settle(env, payId) {
  if (await env.DB.get('paid:' + payId)) return true;
  const r = await fetch('https://api.mercadopago.com/v1/payments/' + payId, { headers: { authorization: 'Bearer ' + env.MP_ACCESS_TOKEN } });
  if (!r.ok) return false;
  const p = await r.json();
  const [uid, prod] = String(p.external_reference || '').split('|');
  if (p.status !== 'approved' || !uid || (!LABEL[prod] && !SERV[prod]) || Number(p.transaction_amount) < (await pricesOf(env))[prod]) return false;
  // trava simples contra execuções simultâneas (webhook e conferência do app ao mesmo tempo)
  const tok = crypto.randomUUID();
  await env.DB.put('lock:' + payId, tok, { expirationTtl: 120 });
  await new Promise(r => setTimeout(r, 700));
  if ((await env.DB.get('lock:' + payId)) !== tok) return true;
  if (await env.DB.get('paid:' + payId)) return true;
  await env.DB.put('paid:' + payId, '1');
  const ur = JSON.parse((await env.DB.get('user:' + uid)) || '{}');
  if (SERV[prod]) {
    const ak = 'assin:' + uid, lst = JSON.parse((await env.DB.get(ak)) || '[]'); lst.push({ payId: String(payId), at: Date.now() });
    await env.DB.put(ak, JSON.stringify(lst.slice(-20)));
    await evAdd(env, 'pay', { uid, email: ur.email || '', prod, amount: Number(p.transaction_amount), credits: 0, payId: String(payId) });
    await pushMsg(env, uid, 'aluno', 'Contratei a assinatura da escola (pagamento confirmado). Aguardo o contato para combinar os detalhes do meu trabalho.');
    await env.DB.put('user:' + uid, JSON.stringify({ ...ur, unread: true }));
    return true;
  }
  const pack = parseInt(env.PACK_CREDITS || '5', 10);
  await addCred(env, uid, prod, pack);
  await evAdd(env, 'pay', { uid, email: ur.email || '', prod, amount: Number(p.transaction_amount), credits: pack, payId: String(payId) });
  return true;
}
async function reconcile(env, uid) {
  const pend = JSON.parse((await env.DB.get('pend:' + uid)) || '[]'), keep = [];
  for (const id of pend) { if (!(await settle(env, id))) keep.push(id); }
  if (keep.length !== pend.length) await env.DB.put('pend:' + uid, JSON.stringify(keep), { expirationTtl: 86400 * 3 });
}

// Firebase Admin via REST (conta de serviço)
let saCache = { at: 0, tok: '' };
async function saToken(env) {
  if (saCache.tok && Date.now() - saCache.at < 3000e3) return saCache.tok;
  const sa = JSON.parse(env.FIREBASE_SA), now = Math.floor(Date.now() / 1000);
  const enc = o => b64e(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = enc({ alg: 'RS256', typ: 'JWT' }) + '.' + enc({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/cloud-platform', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const pem = sa.private_key.replace(/-----[A-Z ]+-----/g, '').replace(/\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', b64u(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = b64e(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + unsigned + '.' + sig });
  const j = await r.json(); if (!j.access_token) throw new Error('sa');
  saCache = { at: Date.now(), tok: j.access_token }; return j.access_token;
}
async function fbAdmin(env, op, body) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/accounts:${op}`, { method: 'POST', headers: { authorization: 'Bearer ' + (await saToken(env)), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('firebase ' + r.status);
}

const msgs = async (env, uid) => JSON.parse((await env.DB.get('msg:' + uid)) || '[]');
async function pushMsg(env, uid, from, text) {
  const m = await msgs(env, uid); m.push({ from, text: String(text).slice(0, 1500), at: Date.now() });
  await env.DB.put('msg:' + uid, JSON.stringify(m.slice(-100)));
}
async function touchUser(env, u, patch = {}) {
  const k = 'user:' + u.uid, cur = JSON.parse((await env.DB.get(k)) || 'null') || { email: u.email, at: Date.now() };
  const nu = { ...cur, email: u.email, ...patch };
  if (!(await env.DB.get(k))) await evAdd(env, 'signup', { uid: u.uid, email: u.email });
  if (JSON.stringify(nu) !== JSON.stringify(cur) || !(await env.DB.get(k))) await env.DB.put(k, JSON.stringify(nu)); // evita gravações à toa (limite do plano grátis)
  return nu;
}

async function account(request, env, path, h) {
  let u; try { u = await verifyFirebase(env, (request.headers.get('authorization') || '').replace(/^Bearer /i, '')); }
  catch { return json({ error: 'Faça login para continuar.' }, 401, h); }
  const admin = isAdmin(env, u) && u.verified;
  let body = {}; try { body = await request.json(); } catch {}
  const pr = await pricesOf(env);

  if (!admin) { const br = JSON.parse((await env.DB.get('user:' + u.uid)) || '{}'); if (br.blocked) return json({ error: 'Conta bloqueada. Fale com o suporte.' }, 403, h); }
  if (path === '/me') {
    if (env.MP_ACCESS_TOKEN) await reconcile(env, u.uid);
    const rec = await touchUser(env, u);
    return json({ email: u.email, credits: await credits(env, u.uid), prices: pr, pack: parseInt(env.PACK_CREDITS || '5', 10), labels: LABEL, assin: JSON.parse((await env.DB.get('assin:' + u.uid)) || '[]').length, notice: (await env.DB.get('cfg:notice')) || '', admin, mustChange: !!(await env.DB.get('must:' + u.uid)), unread: !!(await env.DB.get('unreadu:' + u.uid)) }, 200, h);
  }
  if (path === '/me/pwchanged') { await env.DB.delete('must:' + u.uid); return json({ ok: true }, 200, h); }

  if (path === '/pay/create') {
    const prod = body.produto;
    if (!LABEL[prod] && !SERV[prod]) return json({ error: 'Produto inválido.' }, 400, h);
    if (!env.MP_ACCESS_TOKEN) return json({ error: 'Pagamento ainda não configurado.' }, 500, h);
    const payload = { transaction_amount: pr[prod], description: 'Máximus Assessoria Acadêmica: ' + (LABEL[prod] || SERV[prod]), payment_method_id: 'pix', payer: { email: u.email }, external_reference: u.uid + '|' + prod, notification_url: new URL(request.url).origin + '/webhook' };
    const r = await fetch('https://api.mercadopago.com/v1/payments', { method: 'POST', headers: { authorization: 'Bearer ' + env.MP_ACCESS_TOKEN, 'content-type': 'application/json', 'x-idempotency-key': crypto.randomUUID() }, body: JSON.stringify(payload) });
    const p = await r.json(), td = p.point_of_interaction?.transaction_data;
    if (!r.ok || !td) return json({ error: 'Não foi possível criar o Pix agora.' }, 502, h);
    const pend = JSON.parse((await env.DB.get('pend:' + u.uid)) || '[]'); pend.push(String(p.id));
    await env.DB.put('pend:' + u.uid, JSON.stringify(pend.slice(-10)), { expirationTtl: 86400 * 3 });
    return json({ id: p.id, qr: td.qr_code, qrImage: td.qr_code_base64, price: pr[prod], produto: prod }, 200, h);
  }
  if (path === '/job/start') {
    const prod = body.produto;
    if (!LABEL[prod]) return json({ error: 'Produto inválido.' }, 400, h);
    if (!admin) {
      if ((await getN(env, credKey(u.uid, prod))) < 1) return json({ error: 'Sem crédito. Pague o trabalho para gerar.', needPay: true }, 402, h);
      await addCred(env, u.uid, prod, -1);
    }
    const jobId = crypto.randomUUID();
    await evAdd(env, 'job', { uid: u.uid, email: u.email, prod, admin, inst: String(body.inst || '').slice(0, 40) });
    await env.DB.put('job:' + jobId, JSON.stringify({ uid: u.uid, left: parseInt(env.JOB_CALLS || '40', 10) }), { expirationTtl: 21600 });
    return json({ jobId }, 200, h);
  }
  if (path === '/') {
    const job = JSON.parse((await env.DB.get('job:' + body.jobId)) || 'null');
    if (!job || job.uid !== u.uid || job.left < 1) return json({ error: 'Trabalho não autorizado ou expirado. Gere de novo.' }, 403, h);
    job.left--; await env.DB.put('job:' + body.jobId, JSON.stringify(job), { expirationTtl: 21600 });
    return generate(env, String(body.prompt || ''), h);
  }


  // ----- trabalhos salvos do aluno -----
  if (path.startsWith('/works/')) {
    const wk = id => 'work:' + u.uid + ':' + id;
    if (path === '/works/list') {
      const ks = (await env.DB.list({ prefix: 'work:' + u.uid + ':', limit: 200 })).keys;
      return json({ works: ks.map(k => ({ id: k.name.split(':')[2], ...(k.metadata || {}) })).sort((a, b) => (b.upd || 0) - (a.upd || 0)) }, 200, h);
    }
    if (path === '/works/get') {
      const v = await env.DB.get(wk(String(body.id || '')));
      return v ? json({ work: JSON.parse(v) }, 200, h) : json({ error: 'Trabalho não encontrado.' }, 404, h);
    }
    if (path === '/works/delete') { await env.DB.delete(wk(String(body.id || ''))); return json({ ok: true }, 200, h); }
    if (path === '/works/save') {
      const secs = Array.isArray(body.secs) ? body.secs.slice(0, 30).map(s => ({ title: String(s.title || '').slice(0, 200), num: String(s.num || '').slice(0, 10), text: String(s.text || '').slice(0, 30000) })) : [];
      if (!secs.length) return json({ error: 'Nada para salvar.' }, 400, h);
      const id = /^[a-z0-9]{6,20}$/.test(String(body.id || '')) ? body.id : Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const old = JSON.parse((await env.DB.get(wk(id))) || 'null');
      const rec = { id, title: String(body.title || 'Trabalho').slice(0, 160), tipo: String(body.tipo || '').slice(0, 60), inst: String(body.inst || '').slice(0, 60), form: body.form && typeof body.form === 'object' ? Object.fromEntries(Object.entries(body.form).slice(0, 30).map(([k, v]) => [String(k).slice(0, 20), String(v).slice(0, 4000)])) : {}, ctx: body.ctx && typeof body.ctx === 'object' && JSON.stringify(body.ctx).length < 12000 ? body.ctx : {}, secs, at: old ? old.at : Date.now(), upd: Date.now() };
      await env.DB.put(wk(id), JSON.stringify(rec), { metadata: { title: rec.title, tipo: rec.tipo, inst: rec.inst, at: rec.at, upd: rec.upd, words: secs.reduce((n, s) => n + s.text.split(/\s+/).length, 0) } });
      return json({ id }, 200, h);
    }
  }
  if (path === '/job/resume') {
    const v = await env.DB.get('work:' + u.uid + ':' + String(body.workId || ''));
    if (!v) return json({ error: 'Trabalho não encontrado.' }, 404, h);
    const jobId = crypto.randomUUID();
    await env.DB.put('job:' + jobId, JSON.stringify({ uid: u.uid, left: 15 }), { expirationTtl: 21600 });
    return json({ jobId }, 200, h);
  }

  // suporte (aluno)
  if (path === '/support/thread') { await env.DB.delete('unreadu:' + u.uid); return json({ messages: await msgs(env, u.uid) }, 200, h); }
  if (path === '/support/send') {
    const t = String(body.text || '').trim(); if (!t) return json({ error: 'Mensagem vazia.' }, 400, h);
    await pushMsg(env, u.uid, 'aluno', t); await touchUser(env, u, { unread: true });
    return json({ messages: await msgs(env, u.uid) }, 200, h);
  }

  // ----- painel do desenvolvedor (somente ADMIN_EMAILS com e-mail verificado) -----
  if (path.startsWith('/admin/')) {
    if (!admin) return json({ error: 'Acesso negado.' }, 403, h);
    if (path === '/admin/users') {
      const ks = (await env.DB.list({ prefix: 'user:', limit: 500 })).keys, out = [];
      for (const k of ks) { const uid = k.name.slice(5), rec = JSON.parse((await env.DB.get(k.name)) || '{}'); out.push({ uid, email: rec.email, at: rec.at, unread: !!rec.unread, blocked: !!rec.blocked, credits: await credits(env, uid) }); }
      return json({ users: out }, 200, h);
    }
    if (path === '/admin/overview') {
      const evs = await evList(env, 1000), now = Date.now(), DAY = 864e5, off = -4 * 36e5;
      const dkey = t => new Date(t + off).toISOString().slice(0, 10), today = dkey(now), month = today.slice(0, 7);
      const keys = (await env.DB.list({ prefix: 'user:', limit: 1000 })).keys;
      let unread = 0, blocked = 0;
      for (const k of keys) { const r = JSON.parse((await env.DB.get(k.name)) || '{}'); if (r.unread) unread++; if (r.blocked) blocked++; }
      const pays = evs.filter(e => e.t === 'pay'), jobs = evs.filter(e => e.t === 'job');
      const sum = a => a.reduce((s, e) => s + (e.amount || 0), 0);
      const days = []; for (let i = 13; i >= 0; i--) { const d = dkey(now - i * DAY); days.push({ d, works: jobs.filter(e => dkey(e.at) === d).length, pays: pays.filter(e => dkey(e.at) === d).length, rev: sum(pays.filter(e => dkey(e.at) === d)), signups: evs.filter(e => e.t === 'signup' && dkey(e.at) === d).length }); }
      const by = (a, f) => { const o = {}; a.forEach(e => { const k = f(e) || '-'; o[k] = (o[k] || 0) + 1; }); return Object.entries(o).sort((x, y) => y[1] - x[1]).slice(0, 8); };
      const cfg = { order: (env.PROVIDERS || DEFAULT_ORDER).split(',').map(s => s.trim()), anthropic: !!env.ANTHROPIC_API_KEY, gemini: !!env.GEMINI_API_KEY, groq: !!env.GROQ_API_KEY, openrouter: !!env.OPENROUTER_API_KEY, mercadopago: !!env.MP_ACCESS_TOKEN, firebase: !!env.FIREBASE_SA, senhaPadrao: !!env.DEFAULT_PASSWORD };
      return json({ students: keys.length, unread, blocked, revenue: { byProd: Object.entries(pays.reduce((o, e) => { const k = LABEL[e.prod] || SERV[e.prod] || e.prod || '-'; o[k] = (o[k] || 0) + (e.amount || 0); return o; }, {})).sort((x, y) => y[1] - x[1]), total: sum(pays), month: sum(pays.filter(e => dkey(e.at).startsWith(month))), today: sum(pays.filter(e => dkey(e.at) === today)), count: pays.length }, works: { total: jobs.length, paying: jobs.filter(e => !e.admin).length, byProd: by(jobs, e => LABEL[e.prod] || e.prod), byInst: by(jobs, e => e.inst) }, days, recent: evs.slice(0, 15), cfg, prices: await pricesOf(env), notice: (await env.DB.get('cfg:notice')) || '', truncated: evs.length >= 1000 }, 200, h);
    }
    if (path === '/admin/events') {
      let evs = await evList(env, 1000);
      if (body.type) evs = evs.filter(e => e.t === body.type);
      if (body.uid) evs = evs.filter(e => e.uid === body.uid);
      return json({ events: evs.slice(0, Math.min(parseInt(body.limit || 100, 10), 300)) }, 200, h);
    }
    if (path === '/admin/prices') {
      const cur = JSON.parse((await env.DB.get('cfg:prices')) || '{}'), np = body.prices || {};
      for (const p of [...Object.keys(LABEL), ...Object.keys(SERV)]) { const v = Number(np[p]); if (np[p] != null && v >= 1 && v <= 5000) cur[p] = Math.round(v * 100) / 100; }
      await env.DB.put('cfg:prices', JSON.stringify(cur)); await evAdd(env, 'adm', { act: 'preços', by: u.email });
      return json({ prices: await pricesOf(env) }, 200, h);
    }
    if (path === '/admin/notice') {
      const t = String(body.text || '').trim().slice(0, 300);
      if (t) await env.DB.put('cfg:notice', t); else await env.DB.delete('cfg:notice');
      return json({ notice: t }, 200, h);
    }
    if (path === '/admin/aitest') {
      const order = (env.PROVIDERS || DEFAULT_ORDER).split(',').map(s => s.trim()).filter(n => PROVIDERS[n] && env[KEYS[n]]), out = [];
      for (const name of order) { const t0 = Date.now(); try { const r = await withTimeout(PROVIDERS[name](env, 'Responda apenas: ok'), 30000); out.push({ name, ok: !!r, ms: Date.now() - t0 }); } catch (e) { out.push({ name, ok: false, ms: Date.now() - t0, erro: String(e.message).slice(0, 60) }); } }
      return json({ results: out }, 200, h);
    }
    const uid = String(body.uid || '');
    if (!uid) return json({ error: 'Aluno não informado.' }, 400, h);
    if (path === '/admin/user') {
      const rec = JSON.parse((await env.DB.get('user:' + uid)) || '{}');
      return json({ uid, email: rec.email, at: rec.at, blocked: !!rec.blocked, credits: await credits(env, uid), messages: await msgs(env, uid), works: (await env.DB.list({ prefix: 'work:' + uid + ':', limit: 100 })).keys.map(k => ({ id: k.name.split(':')[2], ...(k.metadata || {}) })), events: (await evList(env, 1000)).filter(e => e.uid === uid).slice(0, 40) }, 200, h);
    }
    if (path === '/admin/block') {
      if (uid === u.uid) return json({ error: 'Você não pode bloquear a própria conta.' }, 400, h);
      const rec = JSON.parse((await env.DB.get('user:' + uid)) || '{}'); rec.blocked = !!body.block; await env.DB.put('user:' + uid, JSON.stringify(rec));
      try { if (env.FIREBASE_SA) await fbAdmin(env, 'update', { localId: uid, disableUser: !!body.block }); } catch {}
      await evAdd(env, 'adm', { act: body.block ? 'bloqueio' : 'desbloqueio', uid, email: rec.email, by: u.email });
      return json({ ok: true, blocked: !!body.block }, 200, h);
    }
    if (path === '/admin/grant') {
      const prod = body.produto, n = Math.min(Math.max(parseInt(body.n || 1, 10), -20), 20);
      if (!LABEL[prod]) return json({ error: 'Produto inválido.' }, 400, h);
      await addCred(env, uid, prod, n); { const gr = JSON.parse((await env.DB.get('user:' + uid)) || '{}'); await evAdd(env, 'adm', { act: 'crédito ' + (n > 0 ? '+' : '') + n + ' ' + (LABEL[prod] || prod), uid, email: gr.email, by: u.email }); }
      return json({ credits: await credits(env, uid) }, 200, h);
    }
    if (path === '/admin/reset') {
      if (!env.FIREBASE_SA || !env.DEFAULT_PASSWORD) return json({ error: 'Conta de serviço ou senha padrão não configuradas.' }, 500, h);
      await fbAdmin(env, 'update', { localId: uid, password: env.DEFAULT_PASSWORD });
      await env.DB.put('must:' + uid, '1'); { const rr = JSON.parse((await env.DB.get('user:' + uid)) || '{}'); await evAdd(env, 'adm', { act: 'senha redefinida', uid, email: rr.email, by: u.email }); }
      return json({ ok: true }, 200, h);
    }
    if (path === '/admin/delete') {
      if (!env.FIREBASE_SA) return json({ error: 'Conta de serviço não configurada.' }, 500, h);
      if (uid === u.uid) return json({ error: 'Você não pode excluir a própria conta.' }, 400, h);
      { const dr = JSON.parse((await env.DB.get('user:' + uid)) || '{}'); await evAdd(env, 'adm', { act: 'aluno excluído', uid, email: dr.email, by: u.email }); }
      await fbAdmin(env, 'delete', { localId: uid });
      for (const p of Object.keys(LABEL)) await env.DB.delete(credKey(uid, p));
      for (const k of ['user:', 'msg:', 'pend:', 'must:', 'unreadu:', 'assin:']) await env.DB.delete(k + uid);
      for (const k of (await env.DB.list({ prefix: 'work:' + uid + ':', limit: 200 })).keys) await env.DB.delete(k.name);
      return json({ ok: true }, 200, h);
    }
    if (path === '/admin/thread') {
      const rec = JSON.parse((await env.DB.get('user:' + uid)) || '{}'); rec.unread = false; await env.DB.put('user:' + uid, JSON.stringify(rec));
      return json({ messages: await msgs(env, uid) }, 200, h);
    }
    if (path === '/admin/reply') {
      const t = String(body.text || '').trim(); if (!t) return json({ error: 'Mensagem vazia.' }, 400, h);
      await pushMsg(env, uid, 'suporte', t); await env.DB.put('unreadu:' + uid, '1');
      return json({ messages: await msgs(env, uid) }, 200, h);
    }
  }
  return json({ error: 'rota' }, 404, h);
}
async function generate(env, prompt, h) {
  if (!prompt || prompt.length > MAX_PROMPT) return json({ error: 'Pedido vazio ou grande demais.' }, 400, h);
  const order = (env.PROVIDERS || DEFAULT_ORDER).split(',').map(s => s.trim()).filter(n => PROVIDERS[n] && env[KEYS[n]]);
  if (!order.length) return json({ error: 'Nenhuma IA configurada no servidor.' }, 500, h);
  const falhas = [];
  for (const name of order) {
    try { return json({ text: await withTimeout(PROVIDERS[name](env, prompt), 90000), provider: name }, 200, h); }
    catch (e) { falhas.push(name + ': ' + e.message); }
  }
  return json({ error: 'Todas as IAs gratuitas estão ocupadas agora. Tente em alguns minutos.', detalhe: falhas }, 503, h);
}

export default {
  async fetch(request, env) {
    const h = cors(request.headers.get('origin') || '', env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const url = new URL(request.url), path = url.pathname;
    if (path === '/webhook' && env.MP_ACCESS_TOKEN && env.DB) {
      // aviso do Mercado Pago: libera o crédito na hora, mesmo com o aluno fora do app
      let id = url.searchParams.get('data.id') || url.searchParams.get('id');
      if (!id) { try { id = (await request.json())?.data?.id; } catch {} }
      if (id && /^\d+$/.test(String(id))) { try { await settle(env, String(id)); } catch {} }
      return new Response('ok', { status: 200 });
    }
    if (request.method !== 'POST') return json({ error: 'use POST' }, 405, h);
    if (env.FIREBASE_PROJECT_ID) {
      if (!env.DB) return json({ error: 'Servidor sem banco (KV DB).' }, 500, h);
      return account(request, env, path, h);
    }
    // modo antigo: código de acesso
    const codes = (env.ACCESS_CODES || '').split(',').map(s => s.trim()).filter(Boolean);
    const code = request.headers.get('x-access-code') || '';
    if (codes.length && !codes.includes(code)) return json({ error: 'Código de acesso inválido.' }, 401, h);
    let body; try { body = await request.json(); } catch { return json({ error: 'JSON inválido' }, 400, h); }
    if (!(await quota(env, code || 'anon'))) return json({ error: 'Limite diário deste código atingido. Tente amanhã.' }, 429, h);
    return generate(env, String(body.prompt || ''), h);
  },
};
