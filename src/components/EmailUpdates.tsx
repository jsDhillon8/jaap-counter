import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  EMAIL_FREQUENCIES,
  createSubscription,
  db,
  deleteSubscription,
  newSubscriptionId,
  updateSubscription,
} from "../firebase.ts";
import { errorCode, errorMessage } from "../errors.ts";
import { storage } from "./shared.tsx";

const STORAGE_KEY = "jaap.emailUpdates";

/** This device's subscription, as saved in localStorage. */
interface SavedSubscription {
  id: string;
  email: string;
  frequency: number;
  nameKey: string | null;
}

type Message = { ok: boolean; text: string };
const DEFAULT_FREQUENCY = 7;
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s.]+$/; // same as database.rules.json

function readSaved(): SavedSubscription | null {
  try {
    const v = JSON.parse(storage.get(STORAGE_KEY) || "null");
    return v && typeof v.id === "string" && typeof v.email === "string" ? v : null;
  } catch {
    return null;
  }
}

function save(sub: SavedSubscription | null): void {
  if (sub) storage.set(STORAGE_KEY, JSON.stringify(sub));
  else {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* storage unavailable */
    }
  }
}

const PHRASES: Record<number, string> = { 1: "a daily update", 3: "an update every 3 days", 7: "a weekly update" };
const phraseFor = (days: number): string => PHRASES[days] ?? "updates";

/** The record is gone (e.g. cancelled from an email link) if a change is refused. */
const isGone = (err: unknown): boolean => /permission/i.test(errorMessage(err) || errorCode(err) || "");

interface FrequencySelectProps {
  id: string;
  value: number;
  onChange: (days: number) => void;
  disabled: boolean;
}

function FrequencySelect({ id, value, onChange, disabled }: FrequencySelectProps) {
  return (
    <div className="relative">
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full appearance-none rounded-full border border-amber-300 bg-white py-2 pl-4 pr-9 text-stone-800 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-400/40 disabled:opacity-60 dark:border-amber-700 dark:bg-stone-800 dark:text-stone-100"
      >
        {EMAIL_FREQUENCIES.map((f) => (
          <option key={f.days} value={f.days}>
            {f.label}
          </option>
        ))}
      </select>
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        fill="currentColor"
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-stone-400"
      >
        <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.17l3.71-3.94a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06Z" clipRule="evenodd" />
      </svg>
    </div>
  );
}

/**
 * Opt in to email overviews (daily, every 3 days or weekly). The subscription
 * is private in Firebase; this device remembers its random id so it can
 * change or cancel it. Every email also carries an unsubscribe link.
 */
export default function EmailUpdates({ nameKey }: { nameKey: string | null }) {
  const [sub, setSub] = useState(readSaved);
  const [email, setEmail] = useState("");
  const [frequency, setFrequency] = useState(DEFAULT_FREQUENCY);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const flash = (ok: boolean, text: string) => {
    clearTimeout(timerRef.current);
    setMessage({ ok, text });
    timerRef.current = setTimeout(() => setMessage(null), 4000);
  };

  const forget = (text: string) => {
    save(null);
    setSub(null);
    flash(false, text);
  };

  // Keep the subscription pointed at whoever is doing jaap on this device,
  // so "your stats" in the email are theirs.
  useEffect(() => {
    if (!db || !sub || !nameKey || sub.nameKey === nameKey) return;
    updateSubscription(sub.id, { nameKey })
      .then(() => {
        const next: SavedSubscription = { ...sub, nameKey };
        save(next);
        setSub(next);
      })
      .catch((err) => {
        if (isGone(err)) forget("Your email updates were cancelled from an email link. You can subscribe again.");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nameKey, sub]);

  const subscribeNow = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const clean = email.trim();
    if (!EMAIL_PATTERN.test(clean) || clean.length > 100) {
      flash(false, "Enter a valid email address.");
      return;
    }
    setBusy(true);
    const id = newSubscriptionId();
    try {
      await createSubscription(id, { email: clean, frequency, nameKey });
      const next: SavedSubscription = { id, email: clean, frequency, nameKey: nameKey || null };
      save(next);
      setSub(next);
      setEmail("");
      flash(true, "Subscribed! Your first update comes with the next morning's emails.");
    } catch (err) {
      flash(false, `Couldn't subscribe: ${errorMessage(err) || "unknown error"}`);
    } finally {
      setBusy(false);
    }
  };

  const changeFrequency = async (days: number) => {
    if (!sub) return;
    setBusy(true);
    try {
      await updateSubscription(sub.id, { frequency: days });
      const next: SavedSubscription = { ...sub, frequency: days };
      save(next);
      setSub(next);
      flash(true, `You'll now get ${phraseFor(days)}.`);
    } catch (err) {
      if (isGone(err)) forget("Your email updates were cancelled from an email link. You can subscribe again.");
      else flash(false, `Couldn't save: ${errorMessage(err) || "unknown error"}`);
    } finally {
      setBusy(false);
    }
  };

  const unsubscribe = async () => {
    if (!sub) return;
    setBusy(true);
    try {
      await deleteSubscription(sub.id);
      save(null);
      setSub(null);
      flash(true, "Unsubscribed. You won't get any more emails.");
    } catch (err) {
      flash(false, `Couldn't unsubscribe: ${errorMessage(err) || "unknown error"}`);
    } finally {
      setBusy(false);
    }
  };

  if (!db) return null;

  return (
    <section
      aria-labelledby="email-updates-title"
      className="rounded-3xl border border-amber-200/70 bg-white/70 p-5 shadow-sm dark:border-stone-800 dark:bg-stone-900/70"
    >
      <h2 id="email-updates-title" className="text-sm font-semibold uppercase tracking-widest text-stone-500 dark:text-stone-400">
        Email updates
      </h2>

      {sub ? (
        <div className="mt-3 flex flex-col gap-3">
          <p className="text-sm text-stone-700 dark:text-stone-200">
            Sending <span className="font-semibold">{phraseFor(sub.frequency)}</span> to{" "}
            <span className="break-all font-semibold">{sub.email}</span>.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="email-frequency-change" className="sr-only">
              How often
            </label>
            <div className="min-w-40 flex-1">
              <FrequencySelect id="email-frequency-change" value={sub.frequency} onChange={changeFrequency} disabled={busy} />
            </div>
            <button
              type="button"
              onClick={unsubscribe}
              disabled={busy}
              className="rounded-full border border-stone-300 px-4 py-2 text-sm font-medium text-stone-700 transition-colors hover:bg-stone-50 disabled:opacity-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
            >
              Unsubscribe
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={subscribeNow} className="mt-3 flex flex-col gap-3">
          <p className="text-sm text-stone-600 dark:text-stone-300">
            Get reminders, an overview of the jaap and your own progress by email.
          </p>
          <label htmlFor="email-address" className="sr-only">
            Email address
          </label>
          <input
            id="email-address"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="rounded-full border border-amber-300 bg-white px-4 py-2 text-stone-800 placeholder:text-stone-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-400/40 dark:border-amber-700 dark:bg-stone-800 dark:text-stone-100 dark:placeholder:text-stone-500"
          />
          <div className="flex gap-2">
            <label htmlFor="email-frequency" className="sr-only">
              How often
            </label>
            <div className="flex-1">
              <FrequencySelect id="email-frequency" value={frequency} onChange={setFrequency} disabled={busy} />
            </div>
            <button
              type="submit"
              disabled={busy || email.trim() === ""}
              className="shrink-0 rounded-full bg-amber-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-stone-300 dark:focus-visible:ring-offset-stone-900 dark:disabled:bg-stone-700"
            >
              {busy ? "Saving…" : "Subscribe"}
            </button>
          </div>
          <p className="text-xs text-stone-400 dark:text-stone-500">
            Your email is kept private and only used for these updates. Every email has an unsubscribe link.
          </p>
        </form>
      )}

      <p
        aria-live="polite"
        className={`mt-2 min-h-5 text-sm ${message?.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}
      >
        {message?.text}
      </p>
    </section>
  );
}
