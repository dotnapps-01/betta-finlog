/*
 * Standalone data layer for Betta Finlog.
 * Inside Claude the page gets `window.claude` (shared database, user, AI).
 * Anywhere else this file provides a small stand-in, so the app runs as a normal website:
 *   - db:    documents and queries stored in this browser's localStorage
 *   - user:  a single local user
 *   - sample (AI photo identification, pairing advice): not available, the app hides those buttons
 */
(function () {
  if (window.claude) return;

  var KEY = 'finlog.db.v1';
  var data = {};
  function load() { try { data = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { data = {}; } }
  function persist() { try { localStorage.setItem(KEY, JSON.stringify(data)); return true; } catch (e) { return false; } }
  load();

  var listeners = [];
  var clone = function (v) { return JSON.parse(JSON.stringify(v)); };
  var newId = function () { return Array.from(crypto.getRandomValues(new Uint8Array(10)), function (b) { return (b % 36).toString(36); }).join('') + Date.now().toString(36); };
  function fail(code, message) { var e = new Error(message); e.code = code; e.message = message; return e; }

  function snapDoc(id, obj) {
    return { id: id, exists: true, data: function () { return clone(obj); }, metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function run(q) {
    var coll = data[q.coll] || {};
    var docs = Object.keys(coll).map(function (id) { return { id: id, v: coll[id] }; });
    q.filters.forEach(function (f) {
      docs = docs.filter(function (d) {
        var x = d.v[f.field], y = f.value;
        switch (f.op) {
          case '==': return x === y;
          case '!=': return x !== y;
          case '<': return x < y;
          case '<=': return x <= y;
          case '>': return x > y;
          case '>=': return x >= y;
          case 'in': return Array.isArray(y) && y.indexOf(x) >= 0;
          case 'not-in': return Array.isArray(y) && y.indexOf(x) < 0;
          case 'array-contains': return Array.isArray(x) && x.indexOf(y) >= 0;
          default: return true;
        }
      });
    });
    if (q.order) {
      var f = q.order.field, dir = q.order.dir === 'desc' ? -1 : 1;
      docs.sort(function (a, b) {
        var x = a.v[f], y = b.v[f];
        if (x == null && y == null) return a.id < b.id ? -1 : 1;
        if (x == null) return 1;
        if (y == null) return -1;
        return x < y ? -dir : x > y ? dir : 0;
      });
    } else {
      docs.sort(function (a, b) { return a.id < b.id ? -1 : 1; });
    }
    if (q.lim) docs = docs.slice(0, q.lim);
    var out = docs.map(function (d) { return snapDoc(d.id, d.v); });
    return { docs: out, size: out.length, empty: !out.length, metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function notify() {
    listeners.slice().forEach(function (l) { Promise.resolve().then(function () { if (l.live) l.fn(); }); });
  }
  function subscribe(fn) {
    var l = { fn: fn, live: true };
    listeners.push(l);
    Promise.resolve().then(function () { if (l.live) fn(); });
    return function () { l.live = false; var i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
  }
  function write(mutate) {
    var before = JSON.stringify(data);
    mutate();
    if (!persist()) { data = JSON.parse(before); throw fail('quota_exceeded', 'This browser’s storage is full. Delete old photos or entries.'); }
    notify();
  }

  function Query(coll, filters, order, lim) {
    var q = { coll: coll, filters: filters || [], order: order || null, lim: lim || 0 };
    q.where = function (field, op, value) { return Query(coll, q.filters.concat([{ field: field, op: op, value: value }]), q.order, q.lim); };
    q.orderBy = function (field, dir) { return Query(coll, q.filters, { field: field, dir: dir || 'asc' }, q.lim); };
    q.limit = function (n) { return Query(coll, q.filters, q.order, n); };
    q.get = function () { return Promise.resolve(run(q)); };
    q.onSnapshot = function (next) { return subscribe(function () { next(run(q)); }); };
    return q;
  }
  function DocRef(path) {
    var parts = path.split('/'), id = parts.pop(), coll = parts.join('/');
    var ref = { id: id, path: path };
    ref.get = function () {
      var v = (data[coll] || {})[id];
      return Promise.resolve(v ? snapDoc(id, v) : { id: id, exists: false, data: function () { return undefined; }, metadata: { fromCache: false, hasPendingWrites: false } });
    };
    ref.set = function (d) { return new Promise(function (res) { write(function () { (data[coll] = data[coll] || {})[id] = clone(d); }); res(); }); };
    ref.update = function (d) {
      return new Promise(function (res) {
        if (!(data[coll] && data[coll][id])) throw fail('invalid_argument', 'Document does not exist.');
        write(function () { Object.assign(data[coll][id], clone(d)); });
        res();
      });
    };
    ref.delete = function () { return new Promise(function (res) { write(function () { if (data[coll]) delete data[coll][id]; }); res(); }); };
    ref.onSnapshot = function (next) {
      return subscribe(function () {
        var v = (data[coll] || {})[id];
        next(v ? snapDoc(id, v) : { id: id, exists: false, data: function () { return undefined; }, metadata: { fromCache: false, hasPendingWrites: false } });
      });
    };
    ref.collection = function (sub) { return Collection(path + '/' + sub); };
    return ref;
  }
  function Collection(path) {
    var c = Query(path);
    c.path = path;
    c.doc = function (id) { return DocRef(path + '/' + (id || newId())); };
    c.add = function (d) { var r = c.doc(); return r.set(d).then(function () { return r; }); };
    return c;
  }
  var db = { collection: Collection, doc: DocRef };
  var user = {
    id: function () { return Promise.resolve('local-user'); },
    me: function () { return Promise.resolve({ id: 'local-user' }); },
    isOwner: function () { return Promise.resolve(true); },
    canEdit: function () { return Promise.resolve(true); },
    can: function () { return Promise.resolve(true); },
    profiles: function () { return Promise.resolve({}); }
  };

  window.addEventListener('storage', function (e) { if (e.key === KEY) { load(); notify(); } });

  window.claude = {
    standalone: true,
    use: function (name) { return Promise.resolve(name === 'db' ? db : name === 'user' ? user : null); }
  };
})();
