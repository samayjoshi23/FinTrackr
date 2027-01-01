/** In-memory stand-ins for firebase-admin, so callables run for real without a project. */
const Module = require('node:module');

const db = {};
const authUsers = [];
/** Messages handed to push, and what each token answers (an error code, or nothing if fine). */
const pushes = [];
const tokenErrors = {};
let nextId = 0;

function apply(target, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v?.__delete) {
      delete target[k];
      continue;
    }
    target[k] = v?.__inc !== undefined
      ? (target[k] ?? 0) + v.__inc
      : v?.__remove !== undefined
        ? (target[k] ?? []).filter((x) => x !== v.__remove)
        : v;
  }
  return target;
}

const snap = (path) => ({
  id: path.split('/').pop(),
  ref: doc(path),
  exists: path in db,
  data: () => (path in db ? clone(db[path]) : undefined),
});

// Keeps class instances such as Timestamp, which structuredClone would flatten.
const clone = (v) =>
  Array.isArray(v)
    ? v.map(clone)
    : v && Object.getPrototypeOf(v) === Object.prototype
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]))
      : v;

const doc = (path) => ({
  id: path.split('/').pop(),
  path,
  get: async () => snap(path),
  set: async (data, { merge } = {}) => void (db[path] = apply(merge ? (db[path] ?? {}) : {}, data)),
  create: async (data) => {
    if (path in db) throw Object.assign(new Error(`ALREADY_EXISTS ${path}`), { code: 6 });
    db[path] = apply({}, data);
  },
  update: async (data) => {
    if (!(path in db)) throw new Error(`NOT_FOUND ${path}`);
    apply(db[path], data);
  },
  delete: async () => void delete db[path],
  collection: (name) => collection(`${path}/${name}`),
});

const field = (data, path) => path.split('.').reduce((v, k) => v?.[k], data);
const ops = {
  '==': (a, b) => a === b,
  '<': (a, b) => a < b,
  '<=': (a, b) => a <= b,
  '>=': (a, b) => a >= b,
  'array-contains': (a, b) => Array.isArray(a) && a.includes(b),
};

const collection = (path, filters = [], max = Infinity) => ({
  doc: (id = `auto${++nextId}`) => doc(`${path}/${id}`),
  where: (...filter) => collection(path, [...filters, filter], max),
  limit: (n) => collection(path, filters, n),
  get: async () => {
    const docs = Object.keys(db)
      .filter((p) => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes('/'))
      .filter((p) => filters.every(([f, op, v]) => ops[op](field(db[p], f), v)))
      .slice(0, max)
      .map(snap);
    return { docs, empty: !docs.length, size: docs.length };
  },
});

// Like Firestore: one at a time, reads before writes, and nothing is written if `fn` throws.
let last = Promise.resolve();
const runTransaction = (fn) => {
  const run = last.then(async () => {
    const writes = [];
    const result = await fn({
      get: (ref) => {
        if (writes.length) throw new Error('reads must come before writes');
        return ref.get();
      },
      set: (ref, data) => writes.push(() => ref.set(data)),
      update: (ref, data) => {
        writes.push(() => ref.update(data));
        if (!(ref.path in db)) throw new Error(`NOT_FOUND ${ref.path}`);
      },
    });
    for (const write of writes) await write();
    return result;
  });
  last = run.catch(() => {});
  return run;
};

const batch = () => {
  const writes = [];
  return {
    delete: (ref) => writes.push(() => ref.delete()),
    commit: async () => {
      for (const write of writes) await write();
    },
  };
};

const firestore = { doc, collection, runTransaction, batch };

class Timestamp {
  constructor(ms) {
    this.ms = ms;
  }
  static now = () => new Timestamp(Date.now());
  static fromMillis = (ms) => new Timestamp(ms);
  static fromDate = (d) => new Timestamp(d.getTime());
  toMillis = () => this.ms;
  toDate = () => new Date(this.ms);
  valueOf() {
    return this.ms;
  }
}

const fakes = {
  'firebase-admin/app': { initializeApp() {} },
  'firebase-admin/messaging': {
    getMessaging: () => ({
      sendEachForMulticast: async (message) => {
        pushes.push(message);
        return {
          responses: message.tokens.map((token) =>
            tokenErrors[token]
              ? { success: false, error: { code: tokenErrors[token] } }
              : { success: true },
          ),
        };
      },
    }),
  },
  'firebase-admin/storage': {
    getStorage: () => ({ bucket: () => ({ getFiles: async () => [[]] }) }),
  },
  'firebase-admin/auth': {
    getAuth: () => ({
      deleteUser: async () => {},
      getUserByEmail: async (email) => {
        const user = authUsers.find((u) => u.email === email);
        if (!user) throw Object.assign(new Error('not found'), { code: 'auth/user-not-found' });
        return user;
      },
    }),
  },
  'firebase-admin/firestore': {
    getFirestore: () => firestore,
    FieldValue: {
      increment: (n) => ({ __inc: n }),
      arrayRemove: (x) => ({ __remove: x }),
      delete: () => ({ __delete: true }),
      serverTimestamp: () => 'now' },
    Timestamp,
  },
};

const load = Module._load;
Module._load = function (request, ...rest) {
  return fakes[request] ?? load.call(this, request, ...rest);
};

module.exports = {
  Timestamp,
  db,
  authUsers,
  pushes,
  tokenErrors,
  snap,
  reset() {
    for (const key of Object.keys(db)) delete db[key];
    authUsers.length = 0;
    pushes.length = 0;
    for (const token of Object.keys(tokenErrors)) delete tokenErrors[token];
  },
  /** Runs a callable as a signed-in user. */
  call: (fn, uid, data) => fn.run({ auth: uid ? { uid, token: {} } : undefined, data }),
  notificationsFor: (uid) =>
    Object.keys(db)
      .filter((p) => p.startsWith(`users/${uid}/notifications/`))
      .map((p) => db[p].type),
};
