import { useCallback, useEffect, useRef, useState } from "react";
import AudioPlayer from "./components/AudioPlayer.jsx";
import EmailUpdates from "./components/EmailUpdates.jsx";
import JaapWheel from "./components/JaapWheel.jsx";
import Leaderboard from "./components/Leaderboard.jsx";
import { SsaLogo, ThemeSwitch, storage, useTheme } from "./components/shared.jsx";
import {
  PATHS,
  MAX_JAAPS_PER_WRITE,
  addJaapToDb,
  claimUser,
  cleanName,
  db,
  isUsableNameKey,
  subscribe,
  toNameKey,
} from "./firebase.js";

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

const TAP_COOLDOWN_MS = 200;
const PULSE_MS = 160;
const CLAIM_TIMEOUT_MS = 10_000;
const MAX_NAME_PART_LENGTH = 24;
const MAX_AFFILIATION_LENGTH = 40;

const AFFILIATIONS = ["SFU", "UBC", "KPU", "Cap U", "Douglas", "U Vic"];
const OTHER_AFFILIATION = "Other";

const STORAGE_KEYS = {
  firstName: "jaap.firstName",
  lastName: "jaap.lastName",
  affiliation: "jaap.affiliation",
  displayName: "jaap.displayName",
  nameKey: "jaap.nameKey",
};

// manual = Spacebar (double-press cooldown); the others are deliberate.
const JAAP_SOURCE = { manual: "manual", wheel: "wheel", audio: "audio", bulk: "bulk" };

const formatCount = (n) => n.toLocaleString();

const withTimeout = (promise, ms, message) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
  ]);

/* ------------------------------------------------------------------ */
/* Storage                                                             */
/* ------------------------------------------------------------------ */

/** "First Last" (or just "First"), trimmed and single-spaced. */
const toDisplayName = (firstName, lastName) => cleanName(`${firstName} ${lastName}`);

/**
 * Profile saved in this browser. `complete` is false until first name and
 * affiliation have been given; older versions saved only a display name, so
 * that is split into first/last to prefill the prompt.
 */
function readStoredIdentity() {
  const displayName = storage.get(STORAGE_KEYS.displayName) ?? "";
  const nameKey = storage.get(STORAGE_KEYS.nameKey) ?? "";
  let firstName = storage.get(STORAGE_KEYS.firstName);
  let lastName = storage.get(STORAGE_KEYS.lastName) ?? "";
  const affiliation = storage.get(STORAGE_KEYS.affiliation) ?? "";

  if (firstName === null) {
    const [first = "", ...rest] = displayName.split(" ");
    firstName = first;
    lastName = rest.join(" ");
  }

  const complete =
    Boolean(firstName && affiliation && nameKey) &&
    toNameKey(toDisplayName(firstName, lastName)) === nameKey;

  return { firstName, lastName, affiliation, displayName, nameKey: complete ? nameKey : null, complete };
}

/* ------------------------------------------------------------------ */
/* Hooks                                                               */
/* ------------------------------------------------------------------ */

function useIdentity() {
  const [identity, setIdentityState] = useState(readStoredIdentity);

  const setIdentity = useCallback((profile) => {
    for (const field of ["firstName", "lastName", "affiliation", "displayName", "nameKey"]) {
      storage.set(STORAGE_KEYS[field], profile[field]);
    }
    setIdentityState({ ...profile, complete: true });
  }, []);

  return { ...identity, setIdentity };
}

/** Live /globalCount, /users and connection state from Firebase. */
function useLiveData() {
  const [globalCount, setGlobalCount] = useState(0);
  const [users, setUsers] = useState(null);
  const [usersLoaded, setUsersLoaded] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!db) return;
    const onError = (err) => setError(err?.message || "Couldn't read from Firebase.");

    const unsubs = [
      subscribe(PATHS.connected, (v) => setConnected(v === true)),
      subscribe(PATHS.globalCount, (v) => setGlobalCount(Number(v) || 0), onError),
      subscribe(
        PATHS.users,
        (v) => {
          setUsers(v);
          setUsersLoaded(true);
        },
        onError,
      ),
    ];
    return () => unsubs.forEach((off) => off());
  }, []);

  return { globalCount, users, usersLoaded, connected, error };
}

/**
 * Accepts or rejects a +1. The double-tap cooldown applies only to manual
 * input (button, Spacebar); audio loops are de-duplicated by the player, and a
 * tap landing within 200ms of a loop ending must not swallow that loop.
 */
function useTapGate({ cooldownMs = TAP_COOLDOWN_MS } = {}) {
  const lastManualTapRef = useRef(-Infinity);

  return useCallback(
    (source) => {
      if (source !== JAAP_SOURCE.manual) return true;
      const now = performance.now();
      if (now - lastManualTapRef.current < cooldownMs) return false;
      lastManualTapRef.current = now;
      return true;
    },
    [cooldownMs],
  );
}

/** Elements where Spacebar should keep its native meaning. */
function isTypingOrControlTarget(el) {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  // Buttons already fire `click` on Space natively; handling it here too
  // would double-count when the +1 button has focus.
  return ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(el.tagName);
}

/** Calls `onPress` on Spacebar anywhere on the page, unless typing/disabled. */
function useSpacebar(onPress, enabled = true) {
  const handlerRef = useRef(onPress);
  const enabledRef = useRef(enabled);
  useEffect(() => {
    handlerRef.current = onPress;
    enabledRef.current = enabled;
  }, [onPress, enabled]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.code !== "Space" && e.key !== " ") return;
      if (!enabledRef.current) return;
      if (e.repeat) return; // holding Space shouldn't auto-fire
      if (isTypingOrControlTarget(e.target)) return;

      e.preventDefault(); // stop page scroll
      handlerRef.current();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

/** Short-lived boolean for press feedback; re-triggerable. */
function usePulse(durationMs = PULSE_MS) {
  const [active, setActive] = useState(false);
  const timerRef = useRef(null);

  const trigger = useCallback(() => {
    clearTimeout(timerRef.current);
    setActive(true);
    timerRef.current = setTimeout(() => setActive(false), durationMs);
  }, [durationMs]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  return [active, trigger];
}

/* ------------------------------------------------------------------ */
/* Components                                                          */
/* ------------------------------------------------------------------ */

function Header({ status, theme, onToggleTheme }) {
  return (
    <header className="relative flex flex-col items-center gap-2 text-center">
      <div className="absolute left-0 top-0">
        <SsaLogo className="size-10" />
      </div>
      <div className="absolute right-0 top-0">
        <ThemeSwitch theme={theme} onToggle={onToggleTheme} />
      </div>
      <p className="text-xs font-semibold uppercase tracking-[0.25em] text-amber-600 dark:text-amber-500">
        BC SSA<span className="normal-case">s</span>
      </p>
      <h1 className="text-2xl font-semibold text-stone-800 dark:text-stone-100">Jaap Counter</h1>
      <SyncBadge status={status} />
    </header>
  );
}

const SYNC_STYLES = {
  live: { label: "Live Synced", dot: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-400" },
  connecting: { label: "Connecting…", dot: "bg-amber-400 animate-pulse", text: "text-stone-500 dark:text-stone-400" },
  offline: { label: "Not connected", dot: "bg-stone-300 dark:bg-stone-600", text: "text-stone-500 dark:text-stone-400" },
};

function SyncBadge({ status }) {
  const s = SYNC_STYLES[status];
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-white/70 px-2.5 py-1 text-xs font-medium ${s.text} dark:border-stone-700 dark:bg-stone-900/70`}
    >
      <span aria-hidden="true" className={`size-1.5 rounded-full ${s.dot}`} />
      {s.label}
    </span>
  );
}

function SetupNotice() {
  return (
    <div className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
      <strong className="font-semibold">Firebase isn&apos;t set up yet.</strong> Paste your
      config into <code className="font-mono text-xs">src/firebase.js</code> to sync counts
      live. Until then, taps only update your session count.
    </div>
  );
}

function ErrorNotice({ message }) {
  return (
    <p role="alert" className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
      {message}
    </p>
  );
}

const FIELD =
  "w-full rounded-xl border border-amber-300 bg-white px-3.5 py-2.5 text-stone-800 placeholder:text-stone-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-400/40 disabled:opacity-60 dark:border-amber-700 dark:bg-stone-800 dark:text-stone-100 dark:placeholder:text-stone-500";
const LABEL = "mb-1.5 block text-sm font-medium text-stone-700 dark:text-stone-300";

/** Split a saved affiliation into the dropdown choice + "Other" text. */
function affiliationFields(saved) {
  if (!saved) return { choice: "", other: "" };
  // Case-insensitive, so older spellings (e.g. "CAP U") map to today's list.
  const listed = AFFILIATIONS.find((a) => a.toLowerCase() === saved.toLowerCase());
  if (listed) return { choice: listed, other: "" };
  return { choice: OTHER_AFFILIATION, other: saved };
}

/**
 * Modal asking for first name (required), last name (optional) and
 * organization (required; "Other" asks for the name). Used on first visit
 * (can't be dismissed) and by "Edit" (can be cancelled). `onSubmit` may
 * throw; its message is shown.
 */
function NamePrompt({ initial, canCancel, onSubmit, onCancel }) {
  const [firstName, setFirstName] = useState(initial.firstName ?? "");
  const [lastName, setLastName] = useState(initial.lastName ?? "");
  const [choice, setChoice] = useState(() => affiliationFields(initial.affiliation).choice);
  const [other, setOther] = useState(() => affiliationFields(initial.affiliation).other);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const firstRef = useRef(null);
  const otherRef = useRef(null);

  useEffect(() => {
    firstRef.current?.select();
  }, []);

  const isOther = choice === OTHER_AFFILIATION;
  const affiliation = isOther ? cleanName(other) : choice;
  const ready = cleanName(firstName) !== "" && affiliation !== "";

  const clearError = () => setError("");

  const submit = async (e) => {
    e.preventDefault();
    if (!ready || saving) return;
    const first = cleanName(firstName);
    const last = cleanName(lastName);
    if (!isUsableNameKey(toNameKey(toDisplayName(first, last)))) {
      setError("Please include at least one English letter or number (a–z, 0–9) in your name.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSubmit({ firstName: first, lastName: last, affiliation });
    } catch (err) {
      setError(err?.message || "Something went wrong. Please try again.");
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-stone-900/40 p-5 backdrop-blur-sm dark:bg-black/60">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="name-prompt-title"
        onSubmit={submit}
        onKeyDown={(e) => e.key === "Escape" && canCancel && onCancel()}
        className="w-full max-w-sm rounded-3xl bg-[#FAF7F2] p-6 shadow-xl dark:bg-stone-950"
      >
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-amber-600 dark:text-amber-500">
          {canCancel ? "Edit details" : "Welcome"}
        </p>
        <h2 id="name-prompt-title" className="mt-1 text-xl font-semibold text-stone-900 dark:text-stone-50">
          {canCancel ? "Who's doing jaap?" : "Tell us who's doing jaap"}
        </h2>
        <p className="mt-2 text-sm text-stone-500 dark:text-stone-400">
          Use the same name on any device to continue your count.
        </p>

        <div className="mt-5 flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="first-name" className={LABEL}>
                First name <span className="text-amber-600 dark:text-amber-500" aria-hidden="true">*</span>
              </label>
              <input
                ref={firstRef}
                id="first-name"
                value={firstName}
                maxLength={MAX_NAME_PART_LENGTH}
                onChange={(e) => {
                  setFirstName(e.target.value);
                  clearError();
                }}
                required
                autoComplete="given-name"
                autoFocus
                disabled={saving}
                className={FIELD}
              />
            </div>
            <div>
              <label htmlFor="last-name" className={LABEL}>
                Last name <span className="font-normal text-stone-400 dark:text-stone-500">(optional)</span>
              </label>
              <input
                id="last-name"
                value={lastName}
                maxLength={MAX_NAME_PART_LENGTH}
                onChange={(e) => {
                  setLastName(e.target.value);
                  clearError();
                }}
                autoComplete="family-name"
                disabled={saving}
                className={FIELD}
              />
            </div>
          </div>

          <div>
            <label htmlFor="affiliation" className={LABEL}>
              Organization <span className="text-amber-600 dark:text-amber-500" aria-hidden="true">*</span>
            </label>
            <div className="relative">
              <select
                id="affiliation"
                value={choice}
                onChange={(e) => {
                  setChoice(e.target.value);
                  clearError();
                  if (e.target.value === OTHER_AFFILIATION) {
                    requestAnimationFrame(() => otherRef.current?.focus());
                  }
                }}
                required
                disabled={saving}
                className={`${FIELD} appearance-none pr-10 ${choice ? "" : "text-stone-400 dark:text-stone-500"}`}
              >
                <option value="" disabled>
                  Select your organization
                </option>
                {AFFILIATIONS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
                <option value={OTHER_AFFILIATION}>Other</option>
              </select>
              <ChevronIcon />
            </div>
          </div>

          {isOther && (
            <div>
              <label htmlFor="affiliation-other" className={LABEL}>
                Your organization <span className="text-amber-600 dark:text-amber-500" aria-hidden="true">*</span>
              </label>
              <input
                ref={otherRef}
                id="affiliation-other"
                value={other}
                maxLength={MAX_AFFILIATION_LENGTH}
                onChange={(e) => {
                  setOther(e.target.value);
                  clearError();
                }}
                required
                placeholder="e.g. your school, gurdwara or group"
                disabled={saving}
                className={FIELD}
              />
            </div>
          )}
        </div>

        {error && (
          <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">
            {error}
          </p>
        )}

        <div className="mt-6 flex justify-end gap-2">
          {canCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={saving}
              className="rounded-full px-4 py-2 text-sm font-medium text-stone-500 hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 dark:text-stone-400 dark:hover:bg-stone-800"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={!ready || saving}
            className="rounded-full bg-amber-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-stone-300 dark:focus-visible:ring-offset-stone-900 dark:disabled:bg-stone-700"
          >
            {saving ? "Joining…" : canCancel ? "Save" : "Start jaap"}
          </button>
        </div>
      </form>
    </div>
  );
}

function ChevronIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      className="pointer-events-none absolute right-3 top-1/2 size-5 -translate-y-1/2 text-amber-600 dark:text-amber-500"
    >
      <path
        fillRule="evenodd"
        d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function NameBar({ name, affiliation, onEdit }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <p className="min-w-0 truncate text-sm text-stone-500 dark:text-stone-400">
        Doing jaap as <span className="font-semibold text-stone-800 dark:text-stone-100">{name}</span>
        {affiliation && (
          <span className="ml-1.5 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
            {affiliation}
          </span>
        )}
      </p>
      <button
        type="button"
        onClick={onEdit}
        className="shrink-0 rounded-full border border-amber-200 px-3 py-1.5 text-sm font-medium text-amber-700 transition-colors hover:bg-amber-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 dark:border-amber-800/60 dark:text-amber-400 dark:hover:bg-amber-900/30"
      >
        Edit
      </button>
    </div>
  );
}

function UniversalCount({ value }) {
  return (
    <section aria-labelledby="universal-label" className="text-center">
      <h2
        id="universal-label"
        className="text-sm font-medium uppercase tracking-widest text-stone-500 dark:text-stone-400"
      >
        Universal Jaap Count
      </h2>
      <p
        aria-live="polite"
        className="mt-2 text-6xl font-bold tabular-nums tracking-tight text-stone-900 sm:text-7xl dark:text-stone-50"
      >
        {formatCount(value)}
      </p>
    </section>
  );
}

function SessionCount({ value }) {
  return (
    <section
      aria-labelledby="session-label"
      className="flex items-center justify-between rounded-2xl border border-amber-200/70 bg-[#FAF7F2] px-5 py-4 dark:border-stone-800 dark:bg-stone-950"
    >
      <h2 id="session-label" className="text-sm font-medium text-stone-600 dark:text-stone-300">
        Your Session Count
      </h2>
      <p className="text-2xl font-semibold tabular-nums text-amber-700 dark:text-amber-400">
        {formatCount(value)}
      </p>
    </section>
  );
}

/** Add several jaaps at once (e.g. a mala of 108 done offline). */
function BulkAdd({ onAdd }) {
  const [value, setValue] = useState("");
  const [message, setMessage] = useState(null); // { ok: boolean, text: string }
  const timerRef = useRef(null);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const flash = (ok, text) => {
    clearTimeout(timerRef.current);
    setMessage({ ok, text });
    timerRef.current = setTimeout(() => setMessage(null), 3000);
  };

  const submit = (e) => {
    e.preventDefault();
    const amount = Number(value);
    if (!Number.isInteger(amount) || amount < 1 || amount > MAX_JAAPS_PER_WRITE) {
      flash(false, `Enter a whole number from 1 to ${MAX_JAAPS_PER_WRITE.toLocaleString()}.`);
      return;
    }
    onAdd(amount);
    setValue("");
    flash(true, `Added ${amount.toLocaleString()} jaap${amount === 1 ? "" : "s"}.`);
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <label htmlFor="bulk-jaaps" className="text-sm font-medium text-stone-600 dark:text-stone-300">
        Add multiple jaaps
      </label>
      <div className="flex gap-2">
        <input
          id="bulk-jaaps"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_JAAPS_PER_WRITE}
          step={1}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="e.g. 108"
          className="min-w-0 flex-1 rounded-full border border-amber-300 bg-white px-4 py-2 tabular-nums text-stone-800 placeholder:text-stone-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-400/40 dark:border-amber-700 dark:bg-stone-800 dark:text-stone-100 dark:placeholder:text-stone-500"
        />
        <button
          type="submit"
          disabled={value === ""}
          className="shrink-0 rounded-full bg-amber-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-stone-300 dark:focus-visible:ring-offset-stone-900 dark:disabled:bg-stone-700"
        >
          Add
        </button>
      </div>
      <p
        aria-live="polite"
        className={`min-h-5 text-sm ${message?.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}
      >
        {message?.text}
      </p>
    </form>
  );
}

function Footer() {
  return (
    <footer className="mt-auto flex flex-col items-center gap-2 pt-4 text-center text-xs text-stone-400 dark:text-stone-500">
      <SsaLogo className="size-12" />
      <p>
        Brought to you by{" "}
        <span className="font-semibold text-amber-700 dark:text-amber-400">SFU SSA</span>
      </p>
      <a href={`${import.meta.env.BASE_URL}admin.html`} className="hover:text-stone-600 hover:underline dark:hover:text-stone-300">
        Admin
      </a>
    </footer>
  );
}

function Hint() {
  return (
    <p className="text-center text-sm text-stone-500 dark:text-stone-400">
      Or press{" "}
      <kbd className="rounded-md border border-stone-300 bg-white px-1.5 py-0.5 font-mono text-xs text-stone-700 shadow-sm dark:border-stone-600 dark:bg-stone-800 dark:text-stone-300">
        Space
      </kbd>
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* App                                                                 */
/* ------------------------------------------------------------------ */

export default function App() {
  const identity = useIdentity();
  const { displayName, nameKey, affiliation, setIdentity } = identity;
  const live = useLiveData();
  const { theme, toggleTheme } = useTheme();
  const acceptTap = useTapGate();
  const [pulsing, triggerPulse] = usePulse();
  const [sessionCount, setSessionCount] = useState(0);
  const [isEditingName, setIsEditingName] = useState(false);
  const [writeError, setWriteError] = useState("");

  const hasName = Boolean(nameKey);
  const promptOpen = !hasName || isEditingName;

  // Latest identity for callbacks without re-creating them on every change.
  const identityRef = useRef({ displayName, nameKey, affiliation });
  useEffect(() => {
    identityRef.current = { displayName, nameKey, affiliation };
  }, [displayName, nameKey, affiliation]);

  // The one jaap handler: wheel, Spacebar, audio loops and bulk adds all land here.
  const addJaap = useCallback(
    (source, amount = 1) => {
      const { displayName: name, nameKey: key, affiliation: group } = identityRef.current;
      if (!key) return; // no name yet → nothing to credit
      if (!acceptTap(source)) return;

      triggerPulse();
      setSessionCount((c) => c + amount);

      if (db) {
        addJaapToDb(key, name, group, amount).catch((err) =>
          setWriteError(`Couldn't save your jaap: ${err?.message || "unknown error"}`),
        );
      }
    },
    [acceptTap, triggerPulse],
  );

  const handleManualTap = useCallback(() => addJaap(JAAP_SOURCE.manual), [addJaap]);
  const handleWheelTurn = useCallback(() => addJaap(JAAP_SOURCE.wheel), [addJaap]);
  const handleBulkAdd = useCallback((amount) => addJaap(JAAP_SOURCE.bulk, amount), [addJaap]);
  const handleLoopComplete = useCallback(() => addJaap(JAAP_SOURCE.audio), [addJaap]);

  useSpacebar(handleManualTap, !promptOpen);

  const handleNameSubmit = async ({ firstName, lastName, affiliation: group }) => {
    const name = toDisplayName(firstName, lastName);
    const key = toNameKey(name);
    if (db) {
      await withTimeout(
        claimUser(key, name, group),
        CLAIM_TIMEOUT_MS,
        "Couldn't reach the database. Check your Firebase config and rules.",
      );
    }
    if (key !== nameKey) setSessionCount(0); // new identity = new session
    setIdentity({ firstName, lastName, affiliation: group, displayName: name, nameKey: key });
    setIsEditingName(false);
    setWriteError("");
  };

  const syncStatus = !db ? "offline" : live.connected ? "live" : "connecting";
  const errorMessage = writeError || live.error;

  return (
    <div className="min-h-dvh bg-[#FAF7F2] text-stone-800 antialiased dark:bg-stone-950 dark:text-stone-100">
      <main
        inert={promptOpen}
        className="mx-auto flex min-h-dvh w-full max-w-md flex-col gap-6 px-5 py-10"
      >
        <Header status={syncStatus} theme={theme} onToggleTheme={toggleTheme} />

        {!db && <SetupNotice />}
        {errorMessage && <ErrorNotice message={errorMessage} />}

        <div className="flex flex-col gap-8 rounded-3xl border border-amber-200/70 bg-white/70 p-5 shadow-sm dark:border-stone-800 dark:bg-stone-900/70">
          {hasName && (
            <NameBar name={displayName} affiliation={affiliation} onEdit={() => setIsEditingName(true)} />
          )}
          <UniversalCount value={live.globalCount} />
          <JaapWheel onComplete={handleWheelTurn} pulsing={pulsing} />
          <Hint />
          <SessionCount value={sessionCount} />
          <BulkAdd onAdd={handleBulkAdd} />
        </div>

        <AudioPlayer onLoopComplete={handleLoopComplete} />

        <Leaderboard
          users={live.users}
          currentNameKey={nameKey}
          loading={Boolean(db) && !live.usersLoaded}
        />

        <EmailUpdates nameKey={nameKey} />

        <Footer />
      </main>

      {promptOpen && (
        <NamePrompt
          initial={identity}
          canCancel={hasName}
          onSubmit={handleNameSubmit}
          onCancel={() => setIsEditingName(false)}
        />
      )}
    </div>
  );
}
