/*
 * Vercel serverless function: photo identification and pairing advice through Google Gemini.
 *
 *   GET  /api/ai   ->  { enabled: true|false }   (is GEMINI_API_KEY set?)
 *   POST /api/ai   ->  { text }                   body: { prompt, image?: { mime, data }, json?: boolean }
 *                                                 header: Authorization: Bearer <Firebase ID token>
 *
 * The Gemini key stays on the server. Only signed-in Firebase users can call it,
 * and each user is limited to a number of requests per hour.
 */
const FIREBASE_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyA0fGVt5_Is0K5v_T47L81SHgTijO6JQ4A'; // public web key, same as firebase-config.js
// Tried in order. If one is retired (404) or overloaded (500/503), the next is used. Each model has its own capacity.
const MODELS = (process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : []).concat(['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-flash-latest']);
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

// Tiny real request per model (a 1x1 image and JSON mode) so problems show up with Google's own words.
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
let testHits = [];
async function selfTest(res) {
  const now = Date.now();
  testHits = testHits.filter(function (t) { return now - t < 3600e3; });
  if (testHits.length >= 6) return send(res, 429, { error: 'Self-test limit reached. Try again in an hour.' });
  testHits.push(now);
  if (!process.env.GEMINI_API_KEY) return send(res, 200, { enabled: false });
  const out = [];
  for (let i = 0; i < MODELS.length; i++) {
    const t0 = Date.now();
    const entry = { model: MODELS[i] };
    try {
      const r = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/models/' + MODELS[i] + ':generateContent', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify(buildPayload(MODELS[i], [{ text: 'Reply with the JSON {"ok":true}.' }, { inline_data: { mime_type: 'image/png', data: PIXEL } }], true))
      }, 20000);
      entry.status = r.status; entry.ms = Date.now() - t0;
      const j = await r.json().catch(function () { return {}; });
      if (r.ok) { entry.ok = true; entry.reply = textOf(j).slice(0, 80); }
      else { entry.ok = false; entry.message = geminiDetail(j); }
    } catch (e) { entry.ok = false; entry.message = e && e.name === 'AbortError' ? 'Timed out after 20 s' : 'Could not reach Google'; }
    out.push(entry);
  }
  return send(res, 200, { enabled: true, results: out, anyWorks: out.some(function (x) { return x.ok; }) });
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
    return send(res, 200, { enabled: !!process.env.GEMINI_API_KEY });
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' });
  if (!process.env.GEMINI_API_KEY) return send(res, 503, { error: 'AI is not set up on this site yet.' });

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

  const parts = [{ text: prompt }];
  if (body.image && body.image.data) {
    const data = String(body.image.data);
    if (data.length > 3.5e6) return send(res, 413, { error: 'That image is too large.' });
    const mime = /^image\/(jpeg|png|webp|gif)$/.test(body.image.mime || '') ? body.image.mime : 'image/jpeg';
    parts.push({ inline_data: { mime_type: mime, data: data } });
  }
  let last = null, busy = null, quota = null, refused = null;
  for (let i = 0; i < MODELS.length; i++) {
    let r;
    try {
      r = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/models/' + MODELS[i] + ':generateContent', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify(buildPayload(MODELS[i], parts, !!body.json))
      }, 24000);
    } catch (e) { busy = { status: 0, detail: e && e.name === 'AbortError' ? 'Timed out' : 'Could not reach Google' }; continue; }
    if (r.status === 404) { last = MODELS[i]; continue; }                       // model retired
    if (r.status === 429) { const qj = await r.json().catch(function () { return {}; }); quota = { detail: geminiDetail(qj) }; continue; } // quota is per model
    if (r.status === 500 || r.status === 502 || r.status === 503 || r.status === 504) {  // overloaded
      const oj = await r.json().catch(function () { return {}; });
      busy = { status: r.status, detail: geminiDetail(oj) };
      continue;
    }
    if (!r.ok) {
      const ej = await r.json().catch(function () { return {}; });
      const detail = geminiDetail(ej);
      if (r.status === 400 && /API key|API_KEY/i.test(detail)) return send(res, 502, { error: 'Google rejected the Gemini key. Check GEMINI_API_KEY in Vercel.', detail: detail, status: r.status });
      if (r.status === 403) return send(res, 502, { error: 'Google blocked this key. Check that it is allowed to use the Gemini API.', detail: detail, status: r.status });
      refused = { status: r.status, detail: detail, model: MODELS[i] };  // e.g. a model that dislikes a setting: try the next one
      continue;
    }
    const j = await r.json().catch(function () { return {}; });
    const text = textOf(j);
    if (!text) { refused = { status: 200, detail: 'Empty answer', model: MODELS[i] }; continue; }
    if (body.json && !validJson(text)) { refused = { status: 200, detail: 'Answer was not valid JSON', model: MODELS[i] }; continue; }
    return send(res, 200, { text: text, model: MODELS[i] });
  }
  if (quota && !busy) return send(res, 429, { error: 'The free Gemini quota for this key is used up or not available for these models right now. Try again later.', detail: quota.detail });
  if (busy || quota) return send(res, 429, { error: 'Google\u2019s AI service is busy right now. Try again in a minute.', detail: (busy || quota).detail });
  if (refused) return send(res, 502, { error: 'The AI service could not answer this photo.', detail: refused.detail, status: refused.status, model: refused.model });
  return send(res, 502, { error: 'No Gemini model was available. Open /api/ai?test=1 to see what Google says for each model.', detail: last ? 'Last tried: ' + last : '' });
};
