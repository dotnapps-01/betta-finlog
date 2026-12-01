/*
 * Vercel serverless function: photo identification and pairing advice.
 * Google Gemini is tried first; Groq (GROQ_API_KEY, optional) is the fallback when Gemini is busy or out of quota.
 *
 *   GET  /api/ai   ->  { enabled: true|false }   (is GEMINI_API_KEY or GROQ_API_KEY set?)
 *   POST /api/ai   ->  { text }                   body: { prompt, image?: { mime, data }, json?: boolean }
 *                                                 header: Authorization: Bearer <Firebase ID token>
 *
 * The keys stay on the server. Only signed-in Firebase users can call it,
 * and each user is limited to a number of requests per hour.
 */
const FIREBASE_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyA0fGVt5_Is0K5v_T47L81SHgTijO6JQ4A'; // public web key, same as firebase-config.js
// Tried in order. If one is retired (404) or overloaded (500/503), the next is used. Each model has its own capacity.
const MODELS = (process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : []).concat(['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.8-flash', 'gemini-flash-latest']);
// Groq's vision models, tried in order after Gemini. GROQ_MODEL puts one of your own first.
const GROQ_MODELS = (process.env.GROQ_MODEL ? [process.env.GROQ_MODEL] : []).concat(['meta-llama/llama-4-scout-17b-16e-instruct', 'meta-llama/llama-4-maverick-17b-128e-instruct']);
const hasGemini = function () { return !!process.env.GEMINI_API_KEY; };
const hasGroq = function () { return !!process.env.GROQ_API_KEY; };

// Model names change and old ones get retired, so ask each provider what this key can use right now (cached for 30 minutes).
const disc = { t: 0, gemini: null, groq: null, groqAll: null };
async function discover() {
  if (Date.now() - disc.t < 1800e3) return;
  disc.t = Date.now(); disc.gemini = null; disc.groq = null;
  await Promise.all([
    hasGemini() ? fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY } }, 6000)
      .then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
        if (!j || !j.models) return;
        disc.gemini = j.models.filter(function (m) { return (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0; })
          .map(function (m) { return String(m.name || '').replace(/^models\//, ''); })
          .filter(function (n) { return /^gemini-.*flash/.test(n) && !/image|tts|live|audio|native|embedding|thinking|exp|robotics|computer/.test(n); });
      }).catch(function () {}) : null,
    hasGroq() ? fetchWithTimeout('https://api.groq.com/openai/v1/models', { headers: { Authorization: 'Bearer ' + process.env.GROQ_API_KEY } }, 6000)
      .then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
        if (!j || !j.data) return;
        disc.groqAll = j.data.map(function (m) { return String(m.id || ''); });
        disc.groq = j.data.filter(function (m) { return m.active !== false; }).map(function (m) { return String(m.id || ''); })
          .filter(function (n) { return /llama-4|vision|scout|maverick|-vl|qwen.*vl/i.test(n) && !/guard|whisper|tts|safeguard/i.test(n); })
          .sort(function (a, b) { return (/scout/i.test(b) ? 1 : 0) - (/scout/i.test(a) ? 1 : 0); });
      }).catch(function () {}) : null
  ]);
}
function versionOf(n) { const m = /gemini-(\d+(?:\.\d+)?)/.exec(n); return m ? parseFloat(m[1]) : 99; }
// One flat list of things to try, in order: Gemini first, then Groq.
async function attempts() {
  await discover();
  let g = MODELS.slice(), q = GROQ_MODELS.slice();
  if (disc.gemini && disc.gemini.length) {
    const preferred = g.filter(function (m) { return disc.gemini.indexOf(m) >= 0; });
    const old = function (n) { return /^gemini-2\./.test(n) ? 1 : 0; };  // retired for new keys, though still listed
    const extra = disc.gemini.filter(function (m) { return g.indexOf(m) < 0; })
      .sort(function (a, b) { return old(a) - old(b) || (/lite/.test(a) ? 1 : 0) - (/lite/.test(b) ? 1 : 0) || versionOf(b) - versionOf(a); });
    g = preferred.filter(function (m) { return !old(m); }).concat(extra).slice(0, 6);
  }
  if (disc.groq && disc.groq.length) {
    const env = process.env.GROQ_MODEL ? [process.env.GROQ_MODEL] : [];
    q = env.concat(disc.groq.filter(function (m) { return env.indexOf(m) < 0; })).slice(0, 4);
  } else if (disc.groqAll && !process.env.GROQ_MODEL) q = [];  // Groq answered but lists no vision model: skip it instead of wasting calls
  const a = [];
  if (hasGemini()) g.forEach(function (m) { a.push({ p: 'gemini', model: m }); });
  if (hasGroq()) q.forEach(function (m) { a.push({ p: 'groq', model: m }); });
  return a;
}
const LIMIT_PER_HOUR = parseInt(process.env.AI_LIMIT_PER_HOUR || '20', 10);
const hits = new Map(); // uid -> timestamps (best effort, resets when the function restarts)

function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

async function verifyUser(token) {
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(FIREBASE_KEY), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: token })
  });
  if (!r.ok) return null;
  const j = await r.json();
  return (j.users && j.users[0] && j.users[0].localId) || null;
}

function geminiDetail(j) {
  var m = j && j.error && (j.error.message || j.error.status);
  return m ? String(m).replace(/key=[^&\s]+/g, 'key=…').slice(0, 220) : '';
}

// Free check: lists the models this key can use. Costs no generation quota.
async function check(res) {
  const out = { enabled: !!process.env.GEMINI_API_KEY, keyOk: false, tryModels: MODELS };
  if (!out.enabled) return send(res, 200, out);
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', { headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY } });
    out.status = r.status;
    const j = await r.json().catch(function () { return {}; });
    if (r.ok) {
      out.keyOk = true;
      const names = (j.models || []).map(function (m) { return String(m.name || '').replace(/^models\//, ''); });
      out.available = MODELS.filter(function (m) { return names.indexOf(m) >= 0; });
      out.flashModels = names.filter(function (n) { return /flash/.test(n); }).slice(0, 12);
    } else { out.message = geminiDetail(j) || 'Google rejected the key.'; }
  } catch (e) { out.message = 'Could not reach Google.'; }
  return send(res, 200, out);
}

// One call to one model. Returns { status, text?, detail } and never throws.
async function callModel(at, prompt, image, wantJson, ms) {
  try {
    let r;
    if (at.p === 'gemini') {
      const parts = [{ text: prompt }];
      if (image) parts.push({ inline_data: { mime_type: image.mime, data: image.data } });
      r = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/models/' + at.model + ':generateContent', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify(buildPayload(at.model, parts, wantJson))
      }, ms);
      const j = await r.json().catch(function () { return {}; });
      return r.ok ? { status: 200, text: textOf(j) } : { status: r.status, detail: geminiDetail(j) };
    }
    // Groq speaks the OpenAI chat format
    const content = [{ type: 'text', text: prompt + (wantJson ? '\n\nReply with a single JSON object only.' : '') }];
    if (image) content.push({ type: 'image_url', image_url: { url: 'data:' + image.mime + ';base64,' + image.data } });
    const send1 = function (json) {
      const payload = { model: at.model, messages: [{ role: 'user', content: content }], temperature: 0.4, max_tokens: 2048 };
      if (json) payload.response_format = { type: 'json_object' };
      return fetchWithTimeout('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.GROQ_API_KEY },
        body: JSON.stringify(payload)
      }, ms);
    };
    r = await send1(wantJson);
    if (r.status === 400 && wantJson) r = await send1(false);  // JSON mode not supported with images on this model: ask in the prompt instead
    const j = await r.json().catch(function () { return {}; });
    if (!r.ok) return { status: r.status, detail: groqDetail(j) };
    const t = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return { status: 200, text: t ? String(t) : '' };
  } catch (e) {
    return { status: 0, detail: e && e.name === 'AbortError' ? 'Timed out' : 'Could not reach ' + (at.p === 'groq' ? 'Groq' : 'Google') };
  }
}
function groqDetail(j) {
  const m = j && j.error && (j.error.message || j.error.code);
  return m ? String(m).replace(/gsk_[A-Za-z0-9]+/g, 'gsk_…').slice(0, 220) : '';
}

// Tiny real request per model (a 1x1 image and JSON mode) so problems show up with the provider's own words.
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
let testHits = [];
async function selfTest(res) {
  const now = Date.now();
  testHits = testHits.filter(function (t) { return now - t < 3600e3; });
  if (testHits.length >= 6) return send(res, 429, { error: 'Self-test limit reached. Try again in an hour.' });
  testHits.push(now);
  const list = await attempts();
  if (!list.length) return send(res, 200, { enabled: false });
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const t0 = Date.now();
    const r = await callModel(list[i], 'Reply with the JSON {"ok":true}.', { mime: 'image/png', data: PIXEL }, true, 20000);
    const entry = { provider: list[i].p, model: list[i].model, status: r.status, ms: Date.now() - t0 };
    if (r.status === 200 && r.text) { entry.ok = true; entry.reply = r.text.slice(0, 80); }
    else { entry.ok = false; entry.message = r.detail || (r.status === 200 ? 'Empty answer' : ''); }
    out.push(entry);
  }
  return send(res, 200, { enabled: true, gemini: hasGemini(), groq: hasGroq(), discovered: { gemini: disc.gemini, groq: disc.groq, groqAll: disc.groqAll }, results: out, anyWorks: out.some(function (x) { return x.ok; }) });
}

function fetchWithTimeout(url, opts, ms) {
  const ctl = new AbortController();
  const t = setTimeout(function () { ctl.abort(); }, ms);
  return fetch(url, Object.assign({}, opts, { signal: ctl.signal })).finally(function () { clearTimeout(t); });
}
function textOf(j) {
  const cand = j.candidates && j.candidates[0];
  return cand && cand.content && cand.content.parts ? cand.content.parts.map(function (p) { return p.text || ''; }).join('') : '';
}
function buildPayload(model, parts, wantJson) {
  const cfg = { temperature: 0.4, maxOutputTokens: 4096 };
  if (wantJson) cfg.responseMimeType = 'application/json';
  if (/2\.5-flash/.test(model)) cfg.thinkingConfig = { thinkingBudget: 0 }; // hidden thinking would eat the answer budget
  return { contents: [{ role: 'user', parts: parts }], generationConfig: cfg };
}
function validJson(t) {
  const f = t.indexOf('{'), l = t.lastIndexOf('}');
  if (f < 0 || l <= f) return false;
  try { JSON.parse(t.slice(f, l + 1)); return true; } catch (e) { return false; }
}

module.exports = async function handler(req, res) {
  if (req.method === 'GET') {
    if (/(^|[?&])test=1/.test(req.url || '')) return selfTest(res);
    if (/(^|[?&])check=1/.test(req.url || '')) return check(res);
    return send(res, 200, { enabled: hasGemini() || hasGroq() });
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' });
  if (!hasGemini() && !hasGroq()) return send(res, 503, { error: 'AI is not set up on this site yet.' });

  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!m) return send(res, 401, { error: 'Sign in to use AI features.' });
  let uid = null;
  try { uid = await verifyUser(m[1]); } catch (e) { uid = null; }
  if (!uid) return send(res, 401, { error: 'Please sign in again.' });

  const now = Date.now();
  const recent = (hits.get(uid) || []).filter(function (t) { return now - t < 3600e3; });
  if (recent.length >= LIMIT_PER_HOUR) return send(res, 429, { error: 'Too many AI requests this hour. Try again later.' });
  recent.push(now); hits.set(uid, recent);

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};
  const prompt = String(body.prompt || '').slice(0, 20000);
  if (!prompt) return send(res, 400, { error: 'Missing prompt.' });

  let image = null;
  if (body.image && body.image.data) {
    const data = String(body.image.data);
    if (data.length > 3.5e6) return send(res, 413, { error: 'That image is too large.' });
    image = { mime: /^image\/(jpeg|png|webp|gif)$/.test(body.image.mime || '') ? body.image.mime : 'image/jpeg', data: data };
  }

  let list = await attempts();
  if (image) {  // telling tail shapes apart needs the stronger models, so the quick lite ones become the fallback
    const lite = function (x) { return x.p === 'gemini' && /lite/.test(x.model); };
    list = list.filter(function (x) { return x.p === 'gemini' && !lite(x); }).concat(list.filter(lite), list.filter(function (x) { return x.p !== 'gemini'; }));
  }
  let busy = null, quota = null, refused = null, keyBad = null, retired = null;
  const t0 = Date.now();
  for (let i = 0; i < list.length; i++) {
    const at = list[i];
    const left = 52000 - (Date.now() - t0);                    // the function may run 60 s
    if (left < 4000) { busy = busy || { status: 0, detail: 'Ran out of time' }; break; }
    const r = await callModel(at, prompt, image, !!body.json, Math.min(14000, left));
    const name = at.p === 'groq' ? 'Groq' : 'Google';
    if (r.status === 200) {
      if (!r.text) { refused = { status: 200, detail: 'Empty answer', model: at.model }; continue; }
      if (body.json && !validJson(r.text)) { refused = { status: 200, detail: 'Answer was not valid JSON', model: at.model }; continue; }
      return send(res, 200, { text: r.text, model: at.model, provider: at.p });
    }
    if (r.status === 404) { retired = at.model; continue; }                                  // model retired
    if (r.status === 429) { quota = { detail: r.detail }; continue; }                         // quota is per model
    if (r.status === 0 || r.status >= 500) { busy = { status: r.status, detail: r.detail }; continue; } // overloaded or unreachable
    if (r.status === 401 || r.status === 403 || (r.status === 400 && /API key|API_KEY/i.test(r.detail || ''))) {
      keyBad = { who: name, detail: r.detail, status: r.status };                              // this provider's key is wrong, others may still work
      while (i + 1 < list.length && list[i + 1].p === at.p) i++;
      continue;
    }
    refused = { status: r.status, detail: r.detail, model: at.model };                         // e.g. a model that dislikes a setting: try the next one
  }
  if (keyBad && !busy && !quota && !refused) return send(res, 502, { error: keyBad.who + ' rejected the API key. Check ' + (keyBad.who === 'Groq' ? 'GROQ_API_KEY' : 'GEMINI_API_KEY') + ' in Vercel.', detail: keyBad.detail, status: keyBad.status });
  const extra = keyBad ? ' (' + keyBad.who + ' key was rejected: check it in Vercel)' : '';
  if (quota && !busy) return send(res, 429, { error: 'The free AI quota is used up or not available right now. Try again later.', detail: (quota.detail || '') + extra });
  if (busy || quota) return send(res, 429, { error: 'The AI services are busy right now. Try again in a minute.', detail: ((busy || quota).detail || '') + extra });
  if (refused) return send(res, 502, { error: 'The AI service could not answer this photo.', detail: refused.detail, status: refused.status, model: refused.model });
  return send(res, 502, { error: 'No AI model was available. Open /api/ai?test=1 to see what each provider says.', detail: retired ? 'Last tried: ' + retired : '' });
};
