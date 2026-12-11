import { initializeApp, type FirebaseApp } from "firebase/app";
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
  type Database,
  type Unsubscribe,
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

/**
 * Admin sign-in uses Google's own "Sign in with Google" button, which works in
 * Safari and Brave on iPhone (Firebase's popup there can't hand the sign-in
 * back across sites). Paste the Web client ID from Firebase console →
 * Authentication → Sign-in method → Google → Web SDK configuration.
 * Empty: falls back to Firebase's popup sign-in.
 */
export const GOOGLE_WEB_CLIENT_ID = "552652597198-vhb5p5pl83pk43po5ps3ilr91k8cn5vb.apps.googleusercontent.com";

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
} as const;

/* ------------------------------------------------------------------ */
/* Data shapes                                                         */
/* ------------------------------------------------------------------ */

/** A record under /users/{nameKey}. Fields are optional: old or hand-edited records may lack some. */
export interface UserRecord {
  name?: string;
  affiliation?: string;
  count?: number;
  updatedAt?: number;
}

/** The whole /users snapshot. */
export type Users = Record<string, UserRecord | null>;

/** A record under /subscriptions/{id}. */
export interface SubscriptionRecord {
  email: string;
  frequency: number;
  nameKey?: string;
  createdAt?: number;
}

/** /admins: email key → true. */
export type Admins = Record<string, boolean>;

/* ------------------------------------------------------------------ */
/* Setup                                                               */
/* ------------------------------------------------------------------ */

function createApp(): FirebaseApp | null {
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

/** Firebase app, shared with firebase-auth.ts (admin page only). */
export const app = createApp();

function createDb(): Database | null {
  if (!app) return null;
  const database = getDatabase(app);
  if (USE_EMULATOR) connectDatabaseEmulator(database, EMULATOR_HOST, EMULATOR_PORT);
  return database;
}

/** Realtime Database instance, or `null` until the config above is filled in. */
export const db = createDb();

/** The database, for helpers that callers only use once `db` is set. */
function requireDb(): Database {
  if (!db) throw new Error("Firebase isn't configured.");
  return db;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Trimmed, single-spaced display name. */
export const cleanName = (raw: string): string => raw.trim().replace(/\s+/g, " ");

/** Path-safe key for /users/{nameKey}. Same name on any device → same key. */
export const toNameKey = (displayName: string): string =>
  displayName.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_");

/** A key made only of underscores would collide for every non-Latin name. */
export const isUsableNameKey = (nameKey: string): boolean => /[a-z0-9]/.test(nameKey);

/**
 * Attach to /users/{nameKey}: resumes an existing record (refreshing its name
 * and affiliation), or creates { name, affiliation, count: 0, updatedAt } if
 * none exists. Creation runs as a transaction so two devices claiming the
 * same new name at once can't overwrite each other.
 * Resolves to the record's current count.
 */
export async function claimUser(nameKey: string, displayName: string, affiliation: string): Promise<number> {
  const userRef = ref(requireDb(), `${PATHS.users}/${nameKey}`);
  const result = await runTransaction(userRef, (current: UserRecord | null) => {
    if (current !== null) return; // exists → abort, keep its count as-is
    return { name: displayName, affiliation, count: 0, updatedAt: serverTimestamp() };
  });
  if (!result.committed) {
    await update(userRef, { name: displayName, affiliation, updatedAt: serverTimestamp() });
  }
  const record: UserRecord | null = result.snapshot.val();
  return record?.count ?? 0;
}

/** Most jaaps one write may add (10 malas). Must match database.rules.json. */
export const MAX_JAAPS_PER_WRITE = 1080;

/**
 * Add `amount` jaaps (default 1) as one atomic multi-path write. `increment()`
 * is applied on the server, so simultaneous writes from many users all land.
 */
export function addJaapToDb(nameKey: string, displayName: string, affiliation: string, amount = 1): Promise<void> {
  const userPath = `${PATHS.users}/${nameKey}`;
  return update(ref(requireDb()), {
    [PATHS.globalCount]: increment(amount),
    // Lets the rules check this user's count rose by the same amount.
    lastJaapBy: nameKey,
    [`${userPath}/count`]: increment(amount),
    [`${userPath}/name`]: displayName,
    [`${userPath}/affiliation`]: affiliation,
    [`${userPath}/updatedAt`]: serverTimestamp(),
  });
}

/**
 * Subscribe to a path; returns the unsubscribe function. `T` is the expected
 * shape of the value; it is not checked at runtime.
 */
export function subscribe<T>(
  path: string,
  onData: (value: T | null) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  return onValue(ref(requireDb(), path), (snap) => onData(snap.val() as T | null), onError);
}

/* ------------------------------------------------------------------ */
/* Admin sign-in and settings                                          */
/* ------------------------------------------------------------------ */

/** Admin list key for an email: lowercase, with "." → "," (keys can't hold dots). */
export const toEmailKey = (email: string): string => email.trim().toLowerCase().replaceAll(".", ",");
export const fromEmailKey = (key: string): string => key.replaceAll(",", ".");

/** Set the community goal, or clear it with `null`. Admins only (rules). */
export const setGoal = (goal: number | null): Promise<void> =>
  goal === null ? remove(ref(requireDb(), PATHS.goal)) : set(ref(requireDb(), PATHS.goal), goal);

/** Largest count an admin can set. Must match database.rules.json. */
export const MAX_ADMIN_COUNT = 1_000_000_000;

/** Set the total to an exact number (to correct mistakes). Admins only (rules). */
export const setGlobalCount = (total: number): Promise<void> => set(ref(requireDb(), PATHS.globalCount), total);

/**
 * Set one person's count to an exact number. Admins only (rules).
 * `adjustTotalBy`: also move the total by this much in the same atomic write
 * (pass the difference to keep the total in step), or 0 to leave it alone.
 */
export function setUserCount(nameKey: string, count: number, adjustTotalBy: number): Promise<void> {
  const changes: Record<string, unknown> = { [`${PATHS.users}/${nameKey}/count`]: count };
  if (adjustTotalBy !== 0) changes[PATHS.globalCount] = increment(adjustTotalBy);
  return update(ref(requireDb()), changes);
}

/**
 * Merge one person into another, as one atomic write. Admins only (rules).
 * `from`'s jaaps are added to `into` (the Universal count is unchanged, since
 * those jaaps were already in it), `from` is removed, and any email
 * subscriptions linked to `from` are re-pointed to `into`.
 */
export function mergeUsers(
  fromKey: string,
  intoKey: string,
  fromCount: number,
  subscriptionIds: string[],
): Promise<void> {
  const changes: Record<string, unknown> = {
    [`${PATHS.users}/${intoKey}/count`]: increment(fromCount),
    [`${PATHS.users}/${fromKey}`]: null,
  };
  for (const id of subscriptionIds) changes[`${PATHS.subscriptions}/${id}/nameKey`] = intoKey;
  return update(ref(requireDb()), changes);
}

/**
 * Remove a person, as one atomic write. Admins only (rules).
 * `removeFromTotal`: also take their jaaps off the Universal count, or 0 to
 * leave it. Email subscriptions linked to them are kept but unlinked.
 */
export function deleteUser(nameKey: string, removeFromTotal: number, subscriptionIds: string[]): Promise<void> {
  const changes: Record<string, unknown> = { [`${PATHS.users}/${nameKey}`]: null };
  if (removeFromTotal !== 0) changes[PATHS.globalCount] = increment(-removeFromTotal);
  for (const id of subscriptionIds) changes[`${PATHS.subscriptions}/${id}/nameKey`] = null;
  return update(ref(requireDb()), changes);
}

export const addAdmin = (email: string): Promise<void> =>
  set(ref(requireDb(), `${PATHS.admins}/${toEmailKey(email)}`), true);
export const removeAdmin = (emailKey: string): Promise<void> =>
  remove(ref(requireDb(), `${PATHS.admins}/${emailKey}`));

/* ------------------------------------------------------------------ */
/* Email update subscriptions                                          */
/* ------------------------------------------------------------------ */

/** How often subscribers can get an overview, in days. Must match the rules. */
export const EMAIL_FREQUENCIES = [
  { days: 1, label: "Daily" },
  { days: 3, label: "Every 3 days" },
  { days: 7, label: "Weekly" },
] as const;

/**
 * Random, unguessable subscription id. Subscriptions are private (nobody can
 * list them), so knowing the id is what lets this device change or cancel it.
 */
export function newSubscriptionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function createSubscription(
  id: string,
  { email, frequency, nameKey }: { email: string; frequency: number; nameKey?: string | null },
): Promise<void> {
  return set(ref(requireDb(), `${PATHS.subscriptions}/${id}`), {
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
export const updateSubscription = (
  id: string,
  changes: Partial<Pick<SubscriptionRecord, "frequency" | "nameKey">>,
): Promise<void> => update(ref(requireDb(), `${PATHS.subscriptions}/${id}`), changes);

export const deleteSubscription = (id: string): Promise<void> =>
  remove(ref(requireDb(), `${PATHS.subscriptions}/${id}`));
