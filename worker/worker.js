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
    'access-control-allow-methods': 'POST,OPTIONS',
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
  async gemini(env, prompt) {
    const model = env.GEMINI_MODEL || 'gemini-flash-latest';
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.7 },
      }),
    });
    if (!r.ok) throw new Error('http ' + r.status);
    const j = await r.json();
    const t = j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('');
    if (!t) throw new Error('vazio');
    return t;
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
const KEYS = { gemini: 'GEMINI_API_KEY', groq: 'GROQ_API_KEY', openrouter: 'OPENROUTER_API_KEY', mistral: 'MISTRAL_API_KEY', cerebras: 'CEREBRAS_API_KEY' };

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

// ---------- contas, créditos e Pix (ativado quando FIREBASE_PROJECT_ID existe) ----------
const b64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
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
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(sig), new TextEncoder().encode(h + '.' + p));
  if (!ok) throw new Error('token');
  return { uid: pay.sub, email: pay.email || '', verified: !!pay.email_verified };
}
const isAdmin = (env, u) => (env.ADMIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean).includes(u.email.toLowerCase()) && u.verified;
const getN = async (env, k) => parseInt((await env.DB.get(k)) || '0', 10);
async function reconcile(env, uid) {
  // confere no Mercado Pago os Pix pendentes deste aluno e soma créditos dos aprovados
  const pend = JSON.parse((await env.DB.get('pend:' + uid)) || '[]'), keep = [];
  for (const id of pend) {
    if (await env.DB.get('paid:' + id)) continue;
    const r = await fetch('https://api.mercadopago.com/v1/payments/' + id, { headers: { authorization: 'Bearer ' + env.MP_ACCESS_TOKEN } });
    if (!r.ok) { keep.push(id); continue; }
    const p = await r.json();
    if (p.status === 'approved' && p.external_reference === uid && Number(p.transaction_amount) >= Number(env.PRICE_BRL)) {
      await env.DB.put('paid:' + id, '1');
      await env.DB.put('cred:' + uid, String((await getN(env, 'cred:' + uid)) + 1));
    } else if (['pending', 'in_process', 'authorized'].includes(p.status)) keep.push(id);
  }
  await env.DB.put('pend:' + uid, JSON.stringify(keep), { expirationTtl: 86400 * 3 });
}
async function account(request, env, path, h) {
  let u; try { u = await verifyFirebase(env, (request.headers.get('authorization') || '').replace(/^Bearer /i, '')); }
  catch { return json({ error: 'Faça login para continuar.' }, 401, h); }
  const admin = isAdmin(env, u);
  if (path === '/me') {
    if (env.MP_ACCESS_TOKEN) await reconcile(env, u.uid);
    return json({ email: u.email, credits: admin ? 999 : await getN(env, 'cred:' + u.uid), price: env.PRICE_BRL || null, admin }, 200, h);
  }
  if (path === '/pay/create') {
    if (!env.MP_ACCESS_TOKEN || !env.PRICE_BRL) return json({ error: 'Pagamento ainda não configurado.' }, 500, h);
    const r = await fetch('https://api.mercadopago.com/v1/payments', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + env.MP_ACCESS_TOKEN, 'content-type': 'application/json', 'x-idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ transaction_amount: Number(env.PRICE_BRL), description: 'Máximus Assessoria Acadêmica: 1 trabalho', payment_method_id: 'pix', payer: { email: u.email }, external_reference: u.uid }),
    });
    const p = await r.json();
    const td = p.point_of_interaction?.transaction_data;
    if (!r.ok || !td) return json({ error: 'Não foi possível criar o Pix agora.' }, 502, h);
    const pend = JSON.parse((await env.DB.get('pend:' + u.uid)) || '[]'); pend.push(String(p.id));
    await env.DB.put('pend:' + u.uid, JSON.stringify(pend.slice(-10)), { expirationTtl: 86400 * 3 });
    return json({ id: p.id, qr: td.qr_code, qrImage: td.qr_code_base64, price: env.PRICE_BRL }, 200, h);
  }
  if (path === '/job/start') {
    if (!admin) {
      const c = await getN(env, 'cred:' + u.uid);
      if (c < 1) return json({ error: 'Sem crédito. Pague o trabalho para gerar.', needPay: true }, 402, h);
      await env.DB.put('cred:' + u.uid, String(c - 1));
    }
    const jobId = crypto.randomUUID();
    await env.DB.put('job:' + jobId, JSON.stringify({ uid: u.uid, left: parseInt(env.JOB_CALLS || '30', 10) }), { expirationTtl: 21600 });
    return json({ jobId }, 200, h);
  }
  if (path === '/') {
    let body; try { body = await request.json(); } catch { return json({ error: 'JSON inválido' }, 400, h); }
    const job = JSON.parse((await env.DB.get('job:' + body.jobId)) || 'null');
    if (!job || job.uid !== u.uid || job.left < 1) return json({ error: 'Trabalho não autorizado ou expirado. Gere de novo.' }, 403, h);
    job.left--; await env.DB.put('job:' + body.jobId, JSON.stringify(job), { expirationTtl: 21600 });
    return generate(env, String(body.prompt || ''), h);
  }
  return json({ error: 'rota' }, 404, h);
}
async function generate(env, prompt, h) {
  if (!prompt || prompt.length > MAX_PROMPT) return json({ error: 'Pedido vazio ou grande demais.' }, 400, h);
  const order = (env.PROVIDERS || DEFAULT_ORDER).split(',').map(s => s.trim()).filter(n => PROVIDERS[n] && env[KEYS[n]]);
  if (!order.length) return json({ error: 'Nenhuma IA configurada no servidor.' }, 500, h);
  const falhas = [];
  for (const name of order) {
    try { return json({ text: await withTimeout(PROVIDERS[name](env, prompt), 45000), provider: name }, 200, h); }
    catch (e) { falhas.push(name + ': ' + e.message); }
  }
  return json({ error: 'Todas as IAs gratuitas estão ocupadas agora. Tente em alguns minutos.', detalhe: falhas }, 503, h);
}

export default {
  async fetch(request, env) {
    const h = cors(request.headers.get('origin') || '', env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    if (request.method !== 'POST') return json({ error: 'use POST' }, 405, h);
    const path = new URL(request.url).pathname;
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
