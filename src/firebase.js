import { initializeApp } from "firebase/app";
import {
  connectDatabaseEmulator,
  getDatabase,
  increment,
  onValue,
  ref,
  remove,
  runTransaction,
  serverTimestamp,
  set,
  update,
} from "firebase/database";

/* ================================================================== */
/*  🔧 PASTE YOUR FIREBASE CONFIG HERE                                 */
/*  Firebase console → Project settings → Your apps → Web app → Config */
/*  `databaseURL` is required for Realtime Database.                   */
/* ================================================================== */
const firebaseConfig = {
  apiKey: "AIzaSyBio_MRp4mXSqfjXPocvt49L3HiMvYzopE",
  authDomain: "jaap-program.firebaseapp.com",
  databaseURL: "https://jaap-program-default-rtdb.firebaseio.com",
  projectId: "jaap-program",
  storageBucket: "jaap-program.firebasestorage.app",
  messagingSenderId: "552652597198",
  appId: "1:552652597198:web:275999220d0492ffc0ad9f",
};
/* ================================================================== */

// Local testing without a real project: `npm run dev:emulator`
// (sets VITE_FIREBASE_EMULATOR=true and expects `npm run emulator` running).
const USE_EMULATOR = import.meta.env.VITE_FIREBASE_EMULATOR === "true";
const EMULATOR_HOST = "127.0.0.1";
const EMULATOR_PORT = Number(import.meta.env.VITE_EMULATOR_DB_PORT) || 9000;
const AUTH_EMULATOR_PORT = Number(import.meta.env.VITE_EMULATOR_AUTH_PORT) || 9099;
export const AUTH_EMULATOR_URL = USE_EMULATOR ? `http://${EMULATOR_HOST}:${AUTH_EMULATOR_PORT}` : null;

export const isFirebaseConfigured =
  USE_EMULATOR || !Object.values(firebaseConfig).some((v) => v.includes("YOUR_"));

export const PATHS = {
  globalCount: "globalCount",
  users: "users",
  connected: ".info/connected",
  goal: "settings/goal",
  admins: "admins",
  subscriptions: "subscriptions",
};

function createApp() {
  if (!isFirebaseConfigured) return null;
  if (USE_EMULATOR) {
    return initializeApp({
      projectId: "demo-jaap-counter",
      apiKey: "demo-key",
      authDomain: "demo-jaap-counter.firebaseapp.com",
      databaseURL: `http://${EMULATOR_HOST}:${EMULATOR_PORT}?ns=demo-jaap-counter-default-rtdb`,
    });
  }
  return initializeApp(firebaseConfig);
}

/** Firebase app, shared with firebase-auth.js (admin page only). */
export const app = createApp();

function createDb() {
  if (!app) return null;
  const database = getDatabase(app);
  if (USE_EMULATOR) connectDatabaseEmulator(database, EMULATOR_HOST, EMULATOR_PORT);
  return database;
}

/** Realtime Database instance, or `null` until the config above is filled in. */
export const db = createDb();

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Trimmed, single-spaced display name. */
export const cleanName = (raw) => raw.trim().replace(/\s+/g, " ");

/** Path-safe key for /users/{nameKey}. Same name on any device → same key. */
export const toNameKey = (displayName) =>
  displayName.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_");

/** A key made only of underscores would collide for every non-Latin name. */
export const isUsableNameKey = (nameKey) => /[a-z0-9]/.test(nameKey);

/**
 * Attach to /users/{nameKey}: resumes an existing record (refreshing its name
 * and affiliation), or creates { name, affiliation, count: 0, updatedAt } if
 * none exists. Creation runs as a transaction so two devices claiming the
 * same new name at once can't overwrite each other.
 * Resolves to the record's current count.
 */
export async function claimUser(nameKey, displayName, affiliation) {
  const userRef = ref(db, `${PATHS.users}/${nameKey}`);
  const result = await runTransaction(userRef, (current) => {
    if (current !== null) return; // exists → abort, keep its count as-is
    return { name: displayName, affiliation, count: 0, updatedAt: serverTimestamp() };
  });
  if (!result.committed) {
    await update(userRef, { name: displayName, affiliation, updatedAt: serverTimestamp() });
  }
  return result.snapshot.val()?.count ?? 0;
}

/** Most jaaps one write may add (10 malas). Must match database.rules.json. */
export const MAX_JAAPS_PER_WRITE = 1080;

/**
 * Add `amount` jaaps (default 1) as one atomic multi-path write. `increment()`
 * is applied on the server, so simultaneous writes from many users all land.
 */
export function addJaapToDb(nameKey, displayName, affiliation, amount = 1) {
  const userPath = `${PATHS.users}/${nameKey}`;
  return update(ref(db), {
    [PATHS.globalCount]: increment(amount),
    // Lets the rules check this user's count rose by the same amount.
    lastJaapBy: nameKey,
    [`${userPath}/count`]: increment(amount),
    [`${userPath}/name`]: displayName,
    [`${userPath}/affiliation`]: affiliation,
    [`${userPath}/updatedAt`]: serverTimestamp(),
  });
}

/** Subscribe to a path; returns the unsubscribe function. */
export function subscribe(path, onData, onError) {
  return onValue(ref(db, path), (snap) => onData(snap.val()), onError);
}

/* ------------------------------------------------------------------ */
/* Admin sign-in and settings                                          */
/* ------------------------------------------------------------------ */

/** Admin list key for an email: lowercase, with "." → "," (keys can't hold dots). */
export const toEmailKey = (email) => email.trim().toLowerCase().replaceAll(".", ",");
export const fromEmailKey = (key) => key.replaceAll(",", ".");

/** Set the community goal, or clear it with `null`. Admins only (rules). */
export const setGoal = (goal) =>
  goal === null ? remove(ref(db, PATHS.goal)) : set(ref(db, PATHS.goal), goal);

export const addAdmin = (email) => set(ref(db, `${PATHS.admins}/${toEmailKey(email)}`), true);
export const removeAdmin = (emailKey) => remove(ref(db, `${PATHS.admins}/${emailKey}`));

/* ------------------------------------------------------------------ */
/* Email update subscriptions                                          */
/* ------------------------------------------------------------------ */

/** How often subscribers can get an overview, in days. Must match the rules. */
export const EMAIL_FREQUENCIES = [
  { days: 1, label: "Daily" },
  { days: 3, label: "Every 3 days" },
  { days: 7, label: "Weekly" },
];

/**
 * Random, unguessable subscription id. Subscriptions are private (nobody can
 * list them), so knowing the id is what lets this device change or cancel it.
 */
export function newSubscriptionId() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function createSubscription(id, { email, frequency, nameKey }) {
  return set(ref(db, `${PATHS.subscriptions}/${id}`), {
    email,
    frequency,
    ...(nameKey ? { nameKey } : {}),
    createdAt: serverTimestamp(),
  });
}

/**
 * Change an existing subscription. Rejects if it no longer exists (e.g. it
 * was cancelled from an email's unsubscribe link), because the rules need
 * the email and createdAt fields that only a full record has.
 */
export const updateSubscription = (id, changes) => update(ref(db, `${PATHS.subscriptions}/${id}`), changes);

export const deleteSubscription = (id) => remove(ref(db, `${PATHS.subscriptions}/${id}`));
