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

module.exports = async function handler(req, res) {
  if (req.method === 'GET') {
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
  const payload = {
    contents: [{ role: 'user', parts: parts }],
    generationConfig: Object.assign({ temperature: 0.4, maxOutputTokens: 4096 }, body.json ? { responseMimeType: 'application/json' } : {})
  };

  let last = null, busy = null;
  for (let i = 0; i < MODELS.length; i++) {
    let r;
    // Gemini 2.5 Flash spends output tokens on hidden thinking by default; switch that off so answers are not cut short.
    const body2 = /2\.5-flash/.test(MODELS[i]) ? Object.assign({}, payload, { generationConfig: Object.assign({}, payload.generationConfig, { thinkingConfig: { thinkingBudget: 0 } }) }) : payload;
    try {
      r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + MODELS[i] + ':generateContent', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, body: JSON.stringify(body2)
      });
    } catch (e) { return send(res, 502, { error: 'Could not reach the AI service.' }); }
    if (r.status === 404) { last = MODELS[i]; continue; } // model retired, try the next one
    if (r.status === 500 || r.status === 502 || r.status === 503 || r.status === 504) { // model overloaded, try the next one
      const oj = await r.json().catch(function () { return {}; });
      busy = { status: r.status, model: MODELS[i], detail: geminiDetail(oj) };
      continue;
    }
    if (r.status === 429) return send(res, 429, { error: 'The AI service is busy or its free limit was reached. Try again later.' });
    if (!r.ok) {
      const ej = await r.json().catch(function () { return {}; });
      const detail = geminiDetail(ej);
      const msg = r.status === 400 || r.status === 403 ? 'The AI service refused the request. Check the Gemini key in Vercel.' : 'The AI service had a problem. Try again.';
      return send(res, 502, { error: msg, detail: detail, status: r.status, model: MODELS[i] });
    }
    const j = await r.json();
    const cand = j.candidates && j.candidates[0];
    const text = cand && cand.content && cand.content.parts ? cand.content.parts.map(function (p) { return p.text || ''; }).join('') : '';
    if (!text) return send(res, 422, { error: 'The AI service declined to answer that photo.' });
    return send(res, 200, { text: text });
  }
  if (busy) return send(res, 429, { error: 'Google\u2019s AI service is busy right now. Try again in a minute.', detail: busy.detail, status: busy.status });
  return send(res, 502, { error: 'No Gemini model was available. Open /api/ai?check=1 to see which models your key can use, then set GEMINI_MODEL in Vercel.', detail: last ? 'Last tried: ' + last : '' });
};
