// Google sign-in for the admin page. Kept out of firebase.js so the counter
// page doesn't download Firebase Auth.
import {
  GoogleAuthProvider,
  connectAuthEmulator,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from "firebase/auth";
import { AUTH_EMULATOR_URL, app } from "./firebase.js";

let auth = null;
function getAuthInstance() {
  if (!app) return null;
  if (!auth) {
    auth = getAuth(app);
    if (AUTH_EMULATOR_URL) connectAuthEmulator(auth, AUTH_EMULATOR_URL, { disableWarnings: true });
  }
  return auth;
}

/** Calls `onChange(user | null)` on sign-in/out; returns the unsubscribe function. */
export function watchAuth(onChange) {
  const instance = getAuthInstance();
  if (!instance) {
    onChange(null);
    return () => {};
  }
  return onAuthStateChanged(instance, onChange);
}

export function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return signInWithPopup(getAuthInstance(), provider);
}

export const signOutAdmin = () => signOut(getAuthInstance());
