/*
 * Firebase data layer for Betta Finlog.
 * Active only when firebase-config.js holds a real config. It gives the app the same
 * `window.claude` surface it uses everywhere else (db + user), backed by Cloud Firestore,
 * and shows a sign-in screen and a household step before the app loads.
 *
 * Data layout:  households/{hid}                  name, ownerUid, code
 *               households/{hid}/members/{uid}    name, email, role
 *               households/{hid}/{fish|logs|photos|breeding|breedevents}/{id}
 *               invites/{code}                    { hid }
 *               users/{uid}                       { hid }
 */
(function () {
  var cfg = window.FINLOG_FIREBASE;
  if (window.claude || !cfg || !cfg.apiKey || !cfg.projectId) return;

  var VER = '10.14.1';
  var BASE = 'https://www.gstatic.com/firebasejs/' + VER + '/';
  var LOCAL_KEY = 'finlog.db.v1';

  function loadSdk() {
    if (window.__FINLOG_SDK) return Promise.resolve(window.__FINLOG_SDK);
    return Promise.all([import(BASE + 'firebase-app.js'), import(BASE + 'firebase-auth.js'), import(BASE + 'firebase-firestore.js')])
      .then(function (m) { return Object.assign({}, m[0], m[1], m[2]); });
  }
  function mapErr(e) {
    var c = (e && e.code) || '', out = new Error((e && e.message) || 'Request failed');
    out.code = /permission-denied|unauthenticated/.test(c) ? 'invalid_argument' : /resource-exhausted|quota/.test(c) ? 'quota_exceeded' : 'unavailable';
    return out;
  }
  function thr(e) { throw mapErr(e); }
  var DB_HINT = 'Cannot reach the database. In Firebase, open Firestore Database and create it, publish the rules from firestore.rules, then reload this page.';
  function within(p, ms, msg) {
    return new Promise(function (res, rej) {
      var t = setTimeout(function () { rej({ message: msg || DB_HINT }); }, ms);
      p.then(function (v) { clearTimeout(t); res(v); }, function (e) { clearTimeout(t); rej(e); });
    });
  }
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

  /* ---------- db wrapper: same shape the app already uses ---------- */
  function makeDb(sdk, fs, hid) {
    var base = 'households/' + hid + '/';
    function wrapDoc(d) { return { id: d.id, exists: true, data: function () { return d.data(); }, metadata: d.metadata }; }
    function wrapSnap(s) { return { docs: s.docs.map(wrapDoc), size: s.size, empty: s.empty, metadata: s.metadata }; }
    function Q(qc, cons) {
      var q = {};
      var build = function () { return sdk.query.apply(null, [qc].concat(cons)); };
      q.where = function (f, op, v) { return Q(qc, cons.concat([sdk.where(f, op, v)])); };
      q.orderBy = function (f, dir) { return Q(qc, cons.concat([sdk.orderBy(f, dir || 'asc')])); };
      q.limit = function (n) { return Q(qc, cons.concat([sdk.limit(n)])); };
      q.get = function () { return sdk.getDocs(build()).then(wrapSnap, thr); };
      q.onSnapshot = function (next, err) {
        return sdk.onSnapshot(build(), function (s) { next(wrapSnap(s)); }, function (e) { if (err) err(mapErr(e)); });
      };
      return q;
    }
    function Coll(path) {
      var qc = sdk.collection(fs, base + path), q = Q(qc, []);
      q.path = path;
      q.doc = function (id) { return Doc(path + '/' + (id || sdk.doc(qc).id)); };
      q.add = function (d) { var r = q.doc(); return r.set(d).then(function () { return r; }); };
      return q;
    }
    function Doc(path) {
      var dr = sdk.doc(fs, base + path), r = { id: dr.id, path: path };
      var missing = function (s) { return { id: s.id, exists: false, data: function () { return undefined; }, metadata: s.metadata }; };
      r.get = function () { return sdk.getDoc(dr).then(function (s) { return s.exists() ? wrapDoc(s) : missing(s); }, thr); };
      r.set = function (d) { return sdk.setDoc(dr, d).catch(thr); };
      r.update = function (d) { return sdk.updateDoc(dr, d).catch(thr); };
      r.delete = function () { return sdk.deleteDoc(dr).catch(thr); };
      r.onSnapshot = function (next, err) {
        return sdk.onSnapshot(dr, function (s) { next(s.exists() ? wrapDoc(s) : missing(s)); }, function (e) { if (err) err(mapErr(e)); });
      };
      r.collection = function (sub) { return Coll(path + '/' + sub); };
      return r;
    }
    return { collection: Coll, doc: Doc };
  }

  /* ---------- sign-in and household screens ---------- */
  var CSS = '#authGate{position:fixed;inset:0;z-index:120;background:var(--bg,#fff);color:var(--fg,#000);overflow:auto;display:flex;align-items:center;justify-content:center;padding:24px;font-family:var(--font-body,system-ui,sans-serif);font-size:15px;line-height:1.5}' +
    '#authGate .auth-card{width:min(400px,100%);display:flex;flex-direction:column;gap:14px}' +
    '#authGate .auth-brand{font-family:var(--font-head,monospace);font-size:2.4rem;line-height:1}' +
    '#authGate h1{font-family:var(--font-body,system-ui);font-size:1.25rem;font-weight:600;margin:0}' +
    '#authGate p{margin:0}.auth-sub{color:var(--muted,#6e6e6e)}' +
    '#authGate form{display:flex;flex-direction:column;gap:12px}' +
    '#authGate label{font-size:.85rem;font-weight:500}' +
    '#authGate .auth-fld{display:flex;flex-direction:column;gap:6px}' +
    '#authGate input[type=text],#authGate input[type=email],#authGate input[type=password]{width:100%;min-height:46px;padding:8px 14px;border-radius:12px;border:1px solid var(--line,#ddd);background:var(--surface2,#f3f3f3);color:inherit;font:inherit}' +
    '#authGate .auth-btn{min-height:46px;border-radius:999px;border:1px solid var(--line,#ddd);background:var(--surface,#fff);color:inherit;font:inherit;font-weight:500;cursor:pointer;width:100%}' +
    '#authGate .auth-btn.primary{background:var(--fg,#000);color:var(--bg,#fff);border-color:var(--fg,#000)}' +
    '#authGate .auth-btn[disabled]{opacity:.55;cursor:default}' +
    '#authGate .auth-links{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}' +
    '#authGate .auth-link{background:none;border:0;color:inherit;font:inherit;font-size:.9rem;text-decoration:underline;cursor:pointer;padding:8px 0;min-height:44px}' +
    '#authGate .auth-err{color:var(--fg,#000);font-size:.88rem;min-height:1.2em}' +
    '#authGate .auth-opt{display:flex;gap:8px;align-items:center;font-size:.9rem}' +
    '#authGate button{-webkit-tap-highlight-color:transparent}' +
    '#authGate .pw{position:relative}#authGate .pw input{padding-right:52px}' +
    '#authGate .pw-eye{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:44px;height:44px;border:0;background:none;color:var(--muted,#6e6e6e);cursor:pointer;border-radius:10px;display:flex;align-items:center;justify-content:center;padding:0}' +
    '#authGate .pw-eye:hover{color:var(--fg,#000)}' +
    '#authGate .auth-code{font-family:var(--font-head,monospace);font-size:1.6rem;letter-spacing:.12em}';

  var EYE_ON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  var EYE_OFF = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7c2 0 3.7.6 5.1 1.5M22 12s-3.5 7-10 7c-2 0-3.7-.6-5.1-1.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="M3 3l18 18"/></svg>';
  function pwToggles(root) {
    root.querySelectorAll('input[type=password]').forEach(function (input) {
      var wrap = document.createElement('div'); wrap.className = 'pw';
      input.parentNode.insertBefore(wrap, input); wrap.appendChild(input);
      var b = document.createElement('button'); b.type = 'button'; b.className = 'pw-eye';
      b.setAttribute('aria-label', 'Show password'); b.setAttribute('aria-pressed', 'false'); b.innerHTML = EYE_ON;
      b.addEventListener('click', function () {
        var show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        b.setAttribute('aria-pressed', String(show)); b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        b.innerHTML = show ? EYE_OFF : EYE_ON;
      });
      wrap.appendChild(b);
    });
  }
  function gate(html, bind) {
    var el = document.getElementById('authGate');
    if (!el) {
      var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
      el = document.createElement('div'); el.id = 'authGate'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'authTitle');
      document.body.appendChild(el);
      var app = document.querySelector('.app'); if (app) app.inert = true;
    }
    el.innerHTML = '<div class="auth-card"><div class="auth-brand" aria-hidden="true">Finlog</div>' + html + '</div>';
    bind(el); pwToggles(el);
    var f = el.querySelector('input'); if (f) f.focus();
  }
  function closeGate() {
    var el = document.getElementById('authGate'); if (el) el.remove();
    var app = document.querySelector('.app'); if (app) app.inert = false;
  }
  function authMsg(e) {
    var c = (e && e.code) || '';
    if (/invalid-credential|wrong-password|user-not-found|invalid-login/.test(c)) return 'The email or password is not right.';
    if (/email-already-in-use/.test(c)) return 'That email already has an account. Sign in instead.';
    if (/weak-password/.test(c)) return 'Use a password with at least 6 characters.';
    if (/invalid-email/.test(c)) return 'Enter a valid email address.';
    if (/popup-closed|cancelled-popup/.test(c)) return '';
    if (/unauthorized-domain/.test(c)) return 'This website is not in Firebase’s authorised domains yet. Add it under Authentication, Settings.';
    if (/operation-not-allowed/.test(c)) return 'That sign-in method is not turned on in Firebase.';
    if (/too-many-requests/.test(c)) return 'Too many tries. Wait a few minutes and try again.';
    if (/network/.test(c)) return 'No connection. Check your internet and try again.';
    if (/configuration-not-found|admin-restricted-operation/.test(c)) return 'Sign-in is not set up in Firebase yet. Open Authentication, click Get started, and enable Email/Password.';
    if (/api-key-not-valid|invalid-api-key/.test(c)) return 'The Firebase API key in firebase-config.js is not valid.';
    if (/app-not-authorized|requests-from-referer|referer-blocked/.test(c)) return 'This website is blocked by the API key settings in Google Cloud.';
    try { console.error('Finlog sign-in error', e); } catch (x) {}
    return 'Something went wrong' + (c ? ' (' + c + ')' : (e && e.message ? ' (' + e.message + ')' : '')) + '. Try again.';
  }
  var CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function newCode() { var a = new Uint8Array(8); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (b) { return CODE_CHARS[b % CODE_CHARS.length]; }).join(''); }
  function hasLocalData() { try { if (localStorage.getItem('finlog.imported')) return false; var d = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}'); return Object.keys(d).some(function (c) { return Object.keys(d[c] || {}).length; }); } catch (e) { return false; } }

  function showSignIn(sdk, auth, mode) {
    var create = mode === 'create';
    gate('<h1 id="authTitle">' + (create ? 'Create your account' : 'Sign in') + '</h1><p class="auth-sub">Care logs shared with your household.</p>' +
      '<form id="authForm" novalidate>' +
      (create ? '<div class="auth-fld"><label for="auName">Your name</label><input id="auName" type="text" autocomplete="name" maxlength="40"></div>' : '') +
      '<div class="auth-fld"><label for="auEmail">Email</label><input id="auEmail" type="email" autocomplete="email" inputmode="email"></div>' +
      '<div class="auth-fld"><label for="auPass">Password</label><input id="auPass" type="password" autocomplete="' + (create ? 'new-password' : 'current-password') + '"></div>' +
      '<p class="auth-err" id="auErr" role="alert"></p>' +
      '<button class="auth-btn primary" type="submit" id="auGo">' + (create ? 'Create account' : 'Sign in') + '</button>' +
      '<button class="auth-btn" type="button" id="auGoogle">Continue with Google</button></form>' +
      '<div class="auth-links"><button type="button" class="auth-link" id="auToggle">' + (create ? 'I already have an account' : 'Create an account') + '</button>' +
      (create ? '' : '<button type="button" class="auth-link" id="auForgot">Forgot password?</button>') + '</div>',
      function (el) {
        var err = el.querySelector('#auErr'), go = el.querySelector('#auGo');
        var fail = function (e) { err.textContent = authMsg(e); go.disabled = false; };
        el.querySelector('#auToggle').onclick = function () { showSignIn(sdk, auth, create ? 'signin' : 'create'); };
        var fg = el.querySelector('#auForgot');
        if (fg) fg.onclick = function () {
          var email = el.querySelector('#auEmail').value.trim();
          if (!email) { err.textContent = 'Enter your email first.'; return; }
          sdk.sendPasswordResetEmail(auth, email).then(function () { err.textContent = 'Check your email for a reset link.'; }, fail);
        };
        el.querySelector('#auGoogle').onclick = function () {
          err.textContent = '';
          sdk.signInWithPopup(auth, new sdk.GoogleAuthProvider()).catch(fail);
        };
        el.querySelector('#authForm').addEventListener('submit', function (ev) {
          ev.preventDefault(); err.textContent = '';
          var email = el.querySelector('#auEmail').value.trim(), pass = el.querySelector('#auPass').value;
          if (!email || !pass) { err.textContent = 'Enter your email and password.'; return; }
          go.disabled = true;
          if (create) {
            var nm = (el.querySelector('#auName').value || '').trim();
            sdk.createUserWithEmailAndPassword(auth, email, pass).then(function (cred) {
              return nm ? sdk.updateProfile(cred.user, { displayName: nm }).catch(function () {}) : null;
            }).catch(fail);
          } else {
            sdk.signInWithEmailAndPassword(auth, email, pass).catch(fail);
          }
        });
      });
  }

  function importLocal(sdk, fs, hid) {
    var data; try { data = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}'); } catch (e) { return Promise.resolve(); }
    var items = [];
    Object.keys(data).forEach(function (c) { Object.keys(data[c] || {}).forEach(function (id) { items.push([c, id, data[c][id]]); }); });
    var chain = Promise.resolve();
    for (var i = 0; i < items.length; i += 400) {
      (function (chunk) {
        chain = chain.then(function () {
          var b = sdk.writeBatch(fs);
          chunk.forEach(function (it) { b.set(sdk.doc(fs, 'households/' + hid + '/' + it[0] + '/' + it[1]), it[2]); });
          return b.commit();
        });
      })(items.slice(i, i + 400));
    }
    return chain.then(function () { try { localStorage.setItem('finlog.imported', hid); } catch (e) {} });
  }

  function showHousehold(sdk, auth, fs, user, finish, mode) {
    var join = mode === 'join', local = hasLocalData();
    gate('<h1 id="authTitle">' + (join ? 'Join a household' : 'Set up your household') + '</h1>' +
      '<p class="auth-sub">' + (join ? 'Enter the invite code from someone already in the household.' : 'A household is the group that shares one set of fish, logs and breeding records.') + '</p>' +
      '<form id="hhForm" novalidate>' +
      (join ? '<div class="auth-fld"><label for="hhCode">Invite code</label><input id="hhCode" type="text" autocomplete="off" autocapitalize="characters" maxlength="12" class="auth-code"></div>'
            : '<div class="auth-fld"><label for="hhName">Household name</label><input id="hhName" type="text" maxlength="40" value="My fish tanks"></div>' +
              (local ? '<label class="auth-opt"><input type="checkbox" id="hhImport" checked> Import the data saved in this browser</label>' : '')) +
      '<p class="auth-err" id="hhErr" role="alert"></p>' +
      '<button class="auth-btn primary" type="submit" id="hhGo">' + (join ? 'Join household' : 'Create household') + '</button></form>' +
      '<div class="auth-links"><button type="button" class="auth-link" id="hhToggle">' + (join ? 'Create a new household instead' : 'Join with an invite code') + '</button>' +
      '<button type="button" class="auth-link" id="hhOut">Sign out</button></div>',
      function (el) {
        var err = el.querySelector('#hhErr'), go = el.querySelector('#hhGo');
        var fail = function (e) { err.textContent = (e && /permission-denied/.test(e.code || '')) ? 'Firebase refused that. Make sure the rules from firestore.rules are published.' : (e && /unavailable|failed-precondition|not-found/.test(e.code || '')) ? DB_HINT : (e && (e.message || e.code)) || 'Something went wrong.'; try { console.error('Finlog household error', e); } catch (x) {} go.disabled = false; };
        el.querySelector('#hhToggle').onclick = function () { showHousehold(sdk, auth, fs, user, finish, join ? 'create' : 'join'); };
        el.querySelector('#hhOut').onclick = function () { sdk.signOut(auth); };
        el.querySelector('#hhForm').addEventListener('submit', function (ev) {
          ev.preventDefault(); err.textContent = ''; go.disabled = true;
          var member = { name: user.displayName || (user.email || '').split('@')[0] || 'Member', email: user.email || '', joinedAt: Date.now() };
          if (join) {
            var code = (el.querySelector('#hhCode').value || '').trim().toUpperCase();
            if (!code) { err.textContent = 'Enter the invite code.'; go.disabled = false; return; }
            within(sdk.getDoc(sdk.doc(fs, 'invites/' + code)), 15000).then(function (s) {
              if (!s.exists()) throw { message: 'That invite code was not found.' };
              var hid = s.data().hid, b = sdk.writeBatch(fs);
              b.set(sdk.doc(fs, 'households/' + hid + '/members/' + user.uid), Object.assign({ role: 'member', code: code }, member));
              b.set(sdk.doc(fs, 'users/' + user.uid), { hid: hid });
              return within(b.commit(), 15000).then(function () { finish(hid); });
            }).catch(fail);
          } else {
            var name = (el.querySelector('#hhName').value || '').trim() || 'My fish tanks';
            var imp = el.querySelector('#hhImport'), doImport = !!(imp && imp.checked);
            var hid = sdk.doc(sdk.collection(fs, 'households')).id, code2 = newCode(), b2 = sdk.writeBatch(fs);
            b2.set(sdk.doc(fs, 'households/' + hid), { name: name, ownerUid: user.uid, code: code2, createdAt: Date.now() });
            b2.set(sdk.doc(fs, 'households/' + hid + '/members/' + user.uid), Object.assign({ role: 'owner', code: code2 }, member));
            b2.set(sdk.doc(fs, 'invites/' + code2), { hid: hid });
            b2.set(sdk.doc(fs, 'users/' + user.uid), { hid: hid });
            within(b2.commit(), 15000).then(function () { return doImport ? importLocal(sdk, fs, hid).catch(function () {}) : null; }).then(function () { finish(hid); }).catch(fail);
          }
        });
      });
  }

  /* ---------- start up ---------- */
  var starting = null;
  function start() {
    if (starting) return starting;
    starting = loadSdk().then(function (sdk) {
      var app = sdk.initializeApp(cfg), auth = sdk.getAuth(app);
      var fs = sdk.initializeFirestore ? sdk.initializeFirestore(app, { ignoreUndefinedProperties: true }) : sdk.getFirestore(app);
      return new Promise(function (resolve) {
        var settled = false;
        function ready(user, hid, hh) {
          if (settled) return; settled = true;
          closeGate();
          var d = hh || {};
          var account = {
            uid: user.uid, name: user.displayName || '', email: user.email || '', householdId: hid, householdName: d.name || 'Household', code: d.code || '',
            signOut: function () { return sdk.signOut(auth).then(function () { location.reload(); }); },
            hasPassword: (user.providerData || []).some(function (p) { return p.providerId === 'password'; }),
            changePassword: function (cur, next) {
              var cred = sdk.EmailAuthProvider.credential(user.email, cur);
              return sdk.reauthenticateWithCredential(user, cred).then(function () { return sdk.updatePassword(user, next); }).catch(function (e) {
                var c = (e && e.code) || '';
                var m = /invalid-credential|wrong-password|invalid-login/.test(c) ? 'Your current password is not right.'
                  : /weak-password/.test(c) ? 'Use at least 6 characters for the new password.'
                  : /too-many-requests/.test(c) ? 'Too many tries. Wait a few minutes and try again.'
                  : /requires-recent-login/.test(c) ? 'For security, sign out and sign in again, then retry.'
                  : /network/.test(c) ? 'No connection. Check your internet and try again.' : 'Could not change the password. Try again.';
                var er = new Error(m); er.code = c; throw er;
              });
            },
            sendReset: function () { return sdk.sendPasswordResetEmail(auth, user.email); },
            getIdToken: function () { return user.getIdToken(); }
          };
          if (window.claude) window.claude.account = account;
          var profiles = function (ids) {
            return Promise.all(ids.map(function (id) {
              return sdk.getDoc(sdk.doc(fs, 'households/' + hid + '/members/' + id)).then(function (s) { return [id, { name: s.exists() ? (s.data().name || '') : '' }]; }, function () { return [id, { name: '' }]; });
            })).then(function (list) { var o = {}; list.forEach(function (x) { o[x[0]] = x[1]; }); return o; });
          };
          var user_ = {
            id: function () { return Promise.resolve(user.uid); },
            me: function () { return Promise.resolve({ id: user.uid }); },
            isOwner: function () { return Promise.resolve(d.ownerUid === user.uid); },
            canEdit: function () { return Promise.resolve(true); },
            can: function () { return Promise.resolve(true); },
            profiles: profiles
          };
          resolve({ db: makeDb(sdk, fs, hid), user: user_ });
        }
        function withHousehold(user, hid) {
          return sdk.getDoc(sdk.doc(fs, 'households/' + hid)).then(function (s) { ready(user, hid, s.exists() ? s.data() : {}); });
        }
        sdk.onAuthStateChanged(auth, function (user) {
          if (settled) { if (!user) location.reload(); return; }
          if (!user) { showSignIn(sdk, auth, 'signin'); return; }
          within(sdk.getDoc(sdk.doc(fs, 'users/' + user.uid)), 12000).then(function (s) {
            if (s.exists() && s.data().hid) return withHousehold(user, s.data().hid);
            showHousehold(sdk, auth, fs, user, function (hid) { withHousehold(user, hid); }, 'create');
          }).catch(function () {
            showHousehold(sdk, auth, fs, user, function (hid) { withHousehold(user, hid); }, 'create');
          });
        });
      });
    });
    return starting;
  }

  window.claude = {
    cloud: true,
    use: function (name) {
      if (name === 'sample') {
        var ai = window.FINLOG_AI;
        if (!ai) return Promise.resolve(null);
        return start().then(function () { return ai.status(); }).then(function (ok) { return ok ? ai.sample : null; }, function () { return null; });
      }
      if (name !== 'db' && name !== 'user') return Promise.resolve(null);
      return start().then(function (c) { return c[name]; }, function () { return null; });
    }
  };
})();
