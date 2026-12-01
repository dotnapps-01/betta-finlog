/*
 * Browser side of the AI features on the Vercel site.
 * Gives the app the same `sample` function it uses inside Claude, backed by /api/ai.
 * It only turns on when the server has a GEMINI_API_KEY and someone is signed in.
 */
(function () {
  if (window.FINLOG_AI) return;
  var ENDPOINT = 'api/ai';
  var statusP = null;
  function status() {
    if (!statusP) statusP = fetch(ENDPOINT).then(function (r) { return r.ok ? r.json() : { enabled: false }; }).then(function (j) { return !!j.enabled; }, function () { return false; });
    return statusP;
  }
  function err(code, message, text) { var e = new Error(message || code); e.code = code; e.message = message || code; if (text) e.text = text; return e; }
  function token() {
    var a = window.claude && window.claude.account;
    return a && a.getIdToken ? a.getIdToken().catch(function () { return null; }) : Promise.resolve(null);
  }
  function shrink(blob) {
    return createImageBitmap(blob).then(function (bmp) {
      var max = 1024, sc = Math.min(1, max / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
      c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error('encode')); }, 'image/jpeg', 0.8); });
    });
  }
  function toBase64(blob) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { res(String(fr.result).split(',')[1] || ''); };
      fr.onerror = function () { rej(fr.error); };
      fr.readAsDataURL(blob);
    });
  }
  function extractJson(t) {
    t = String(t || '').trim();
    var f = t.indexOf('{'), l = t.lastIndexOf('}');
    return f >= 0 && l > f ? t.slice(f, l + 1) : t;
  }
  function call(prompt, opts, asJson) {
    opts = opts || {};
    return token().then(function (t) {
      if (!t) throw err('not_granted', 'Sign in to use AI features.');
      var img = opts.images ? (Array.isArray(opts.images) ? opts.images[0] : opts.images) : null;
      var prep = img ? shrink(img).then(function (b) { return toBase64(b).then(function (d) { return { mime: 'image/jpeg', data: d }; }); }, function () { throw err('image_rejected', 'That image could not be read.'); }) : Promise.resolve(null);
      return prep.then(function (image) {
        var ctl = new AbortController(), timedOut = false;
        var timer = setTimeout(function () { timedOut = true; ctl.abort(); }, 58000);
        if (opts.signal) opts.signal.addEventListener('abort', function () { ctl.abort(); });
        return fetch(ENDPOINT, {
          method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
          body: JSON.stringify({ prompt: prompt, image: image, json: !!asJson })
        }).then(function (r) { clearTimeout(timer); return r; }, function (e) {
          clearTimeout(timer);
          throw e && e.name === 'AbortError' ? (timedOut ? err('upstream_error', 'The AI took too long to answer. Try again.') : err('cancelled')) : err('upstream_error', 'No connection. Try again.');
        });
      });
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (j) {
        if (!res.ok) {
          var code = res.status === 429 ? 'rate_limited' : res.status === 401 ? 'session_expired' : res.status === 413 ? 'image_rejected' : res.status === 503 ? 'sampling_disabled' : res.status === 422 ? 'refused' : 'upstream_error';
          throw err(code, j.error ? j.error + (j.detail ? ' (' + j.detail + ')' : '') : '');
        }
        return j.text || '';
      });
    });
  }
  var sample = function (prompt, opts) {
    return call(prompt, opts, false).then(function (text) {
      if (opts && opts.onText) opts.onText({ text: text, delta: text });
      return { text: text, truncated: false, modelTierApplied: 'default' };
    });
  };
  sample.json = function (prompt, opts) {
    return call(prompt, opts, true).then(function (text) {
      try { return JSON.parse(extractJson(text)); } catch (e) { throw err('invalid_json', 'The answer was not readable.', text); }
    });
  };
  sample.limits = function () {
    return Promise.resolve({ maxPromptBytes: 100000, images: { maxCount: 1, maxInputBytes: 20e6, mediaTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] }, modelTiers: ['default'] });
  };
  window.FINLOG_AI = { status: status, sample: sample };
})();
