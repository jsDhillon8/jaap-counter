// Google sign-in for the admin page. Kept out of firebase.ts so the counter
// page doesn't download Firebase Auth.
import {
  GoogleAuthProvider,
  connectAuthEmulator,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
  type UserCredential,
} from "firebase/auth";
import { AUTH_EMULATOR_URL, app } from "./firebase.ts";

let auth: Auth | null = null;
function getAuthInstance(): Auth | null {
  if (!app) return null;
  if (!auth) {
    auth = getAuth(app);
    if (AUTH_EMULATOR_URL) connectAuthEmulator(auth, AUTH_EMULATOR_URL, { disableWarnings: true });
  }
  return auth;
}

function requireAuth(): Auth {
  const instance = getAuthInstance();
  if (!instance) throw new Error("Firebase isn't configured.");
  return instance;
}

/** Calls `onChange(user | null)` on sign-in/out; returns the unsubscribe function. */
export function watchAuth(onChange: (user: User | null) => void): () => void {
  const instance = getAuthInstance();
  if (!instance) {
    onChange(null);
    return () => {};
  }
  return onAuthStateChanged(instance, onChange);
}

export function signInWithGoogle(): Promise<UserCredential> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return signInWithPopup(requireAuth(), provider);
}

export const signOutAdmin = (): Promise<void> => signOut(requireAuth());
