import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import type { User } from "firebase/auth";
import { SsaLogo, ThemeSwitch, useTheme, type Theme } from "../components/shared.tsx";
import { loadGoogleIdentity } from "../google-identity.ts";
import {
  EMAIL_FREQUENCIES,
  PATHS,
  GOOGLE_WEB_CLIENT_ID,
  addAdmin,
  db,
  fromEmailKey,
  MAX_ADMIN_COUNT,
  removeAdmin,
  setGlobalCount,
  setGoal,
  setUserCount,
  mergeUsers,
  deleteUser,
  subscribe,
  toEmailKey,
  type Admins,
  type SubscriptionRecord,
  type Users,
} from "../firebase.ts";
import { affiliationColors, canonicalAffiliation } from "../affiliations.ts";
import { errorCode, errorMessage } from "../errors.ts";
import { signInWithGoogle, signInWithGoogleIdToken, signOutAdmin, watchAuth } from "../firebase-auth.ts";

const COUNTER_URL = import.meta.env.BASE_URL; // the main counter page
// The Google Sheet the Apps Script writes to (Dashboard, Daily, Snapshots, Subscribers).
const SHEET_URL = "https://docs.google.com/spreadsheets/d/1zy9KDbMSvNcEzPudpmPbotTTQ-D713DHKoU0vXFPAj4/edit?usp=sharing";
const MAX_GOAL = 1_000_000_000; // must match database.rules.json
const fmt = (n: number | null | undefined): string => Number(n || 0).toLocaleString();

/* ------------------------------------------------------------------ */
/* Data hooks                                                          */
/* ------------------------------------------------------------------ */

/** undefined while loading, then the signed-in user or null. */
function useAuthUser(): User | null | undefined {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => watchAuth(setUser), []);
  return user;
}

interface LiveState<T> {
  /** undefined while loading or after an error; null if nothing is stored. */
  value: T | null | undefined;
  error: Error | null;
}

/** Live value at `path`; `error` is set if the rules refuse the read. */
function useLive<T>(path: string, enabled = true): LiveState<T> {
  const [state, setState] = useState<LiveState<T>>({ value: undefined, error: null });
  useEffect(() => {
    if (!enabled || !db) return undefined;
    return subscribe<T>(
      path,
      (value) => setState({ value, error: null }),
      (error) => setState({ value: undefined, error }),
    );
  }, [path, enabled]);
  return state;
}

/* ------------------------------------------------------------------ */
/* UI pieces                                                           */
/* ------------------------------------------------------------------ */

function Card({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className="rounded-2xl border border-amber-100 bg-white p-5 shadow-sm dark:border-stone-800 dark:bg-stone-900">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-500 dark:text-stone-400">{title}</h2>
      <div className="mt-3">{children}</div>
      {footer && <p className="mt-3 text-xs text-stone-500 dark:text-stone-400">{footer}</p>}
    </section>
  );
}

const buttonClass =
  "rounded-full bg-amber-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-stone-300 dark:focus-visible:ring-offset-stone-900 dark:disabled:bg-stone-700";
const quietButtonClass =
  "rounded-full border border-stone-300 px-4 py-2 text-sm font-medium text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800";
const inputClass =
  "min-w-0 flex-1 rounded-full border border-amber-300 bg-white px-4 py-2 text-stone-800 placeholder:text-stone-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-400/40 dark:border-amber-700 dark:bg-stone-800 dark:text-stone-100 dark:placeholder:text-stone-500";

/** Small success/error line that clears itself. */
function useFlash(): readonly [ReactNode, (ok: boolean, text: string) => void] {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!msg) return undefined;
    const t = setTimeout(() => setMsg(null), 3500);
    return () => clearTimeout(t);
  }, [msg]);
  const node = (
    <p
      aria-live="polite"
      className={`min-h-5 text-sm ${msg?.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}
    >
      {msg?.text}
    </p>
  );
  return [node, (ok: boolean, text: string) => setMsg({ ok, text })] as const;
}

const errorText = (err: unknown): string =>
  /permission/i.test(errorMessage(err) || errorCode(err) || "")
    ? "Firebase refused that. Check that this account is still an admin and that the latest database rules are published."
    : errorMessage(err) || "Something went wrong.";

/* ------------------------------------------------------------------ */
/* Cards                                                               */
/* ------------------------------------------------------------------ */

interface OverviewProps {
  total: number | null | undefined;
  users: Users | null | undefined;
  subscriptions: Record<string, SubscriptionRecord> | null | undefined;
}

function Overview({ total, users, subscriptions }: OverviewProps) {
  const people = users ? Object.keys(users).length : 0;
  const subs = subscriptions ? Object.values(subscriptions) : [];
  const byFreq = EMAIL_FREQUENCIES.map((f) => ({ ...f, n: subs.filter((s) => s.frequency === f.days).length }));
  const stat = (label: string, value: string) => (
    <div className="rounded-xl bg-amber-50 p-3 text-center dark:bg-stone-800">
      <div className="text-xl font-bold tabular-nums text-amber-700 dark:text-amber-400">{value}</div>
      <div className="text-xs text-stone-500 dark:text-stone-400">{label}</div>
    </div>
  );
  return (
    <Card title="Overview">
      <div className="grid grid-cols-3 gap-2">
        {stat("Total jaaps", fmt(total))}
        {stat("People", fmt(people))}
        {stat("Email subscribers", fmt(subs.length))}
      </div>
      {subs.length > 0 && (
        <p className="mt-3 text-sm text-stone-600 dark:text-stone-300">
          {byFreq.map((f) => `${f.label}: ${f.n}`).join(" · ")}
        </p>
      )}
    </Card>
  );
}

function GoalCard({ goal, total }: { goal: number | null; total: number | null | undefined }) {
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [flashNode, flash] = useFlash();

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const n = Number(value.replace(/[,\s]/g, ""));
    if (!Number.isInteger(n) || n < 1 || n > MAX_GOAL) {
      flash(false, `Enter a whole number from 1 to ${fmt(MAX_GOAL)}.`);
      return;
    }
    setSaving(true);
    try {
      await setGoal(n);
      setValue("");
      flash(true, `Goal set to ${fmt(n)}.`);
    } catch (err) {
      flash(false, errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const clear = async () => {
    setSaving(true);
    try {
      await setGoal(null);
      flash(true, "Goal removed.");
    } catch (err) {
      flash(false, errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const pct = goal ? Math.min(100, (Number(total || 0) / goal) * 100) : 0;

  return (
    <Card title="Goal" footer="The goal shows as a progress bar in the email updates.">
      {goal ? (
        <div>
          <p className="text-sm text-stone-700 dark:text-stone-200">
            <span className="font-semibold">{fmt(total)}</span> of {fmt(goal)} ·{" "}
            {pct.toFixed(pct < 10 ? 1 : 0)}%
          </p>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-amber-100 dark:bg-stone-800">
            <div className="h-full rounded-full bg-amber-600" style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : (
        <p className="text-sm text-stone-500 dark:text-stone-400">No goal set.</p>
      )}
      <form onSubmit={save} className="mt-4 flex flex-wrap gap-2">
        <label htmlFor="goal-input" className="sr-only">
          New goal
        </label>
        <input
          id="goal-input"
          inputMode="numeric"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={goal ? `New goal (now ${fmt(goal)})` : "e.g. 100,000"}
          className={`${inputClass} min-w-48`}
        />
        <button type="submit" disabled={saving || value.trim() === ""} className={buttonClass}>
          {goal ? "Update" : "Set goal"}
        </button>
        {goal ? (
          <button type="button" onClick={clear} disabled={saving} className={quietButtonClass}>
            Remove
          </button>
        ) : null}
      </form>
      {flashNode}
    </Card>
  );
}

/** A whole number from 0 to MAX_ADMIN_COUNT typed with or without commas, else null. */
function parseCount(text: string): number | null {
  const cleaned = text.replace(/[,\s]/g, "");
  if (!/^\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return n <= MAX_ADMIN_COUNT ? n : null;
}

const countHint = `Enter a whole number from 0 to ${fmt(MAX_ADMIN_COUNT)}.`;

/** Set the Universal count to an exact number, to correct a mistake. */
function TotalCard({ total, users }: { total: number | null | undefined; users: Users | null | undefined }) {
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [flashNode, flash] = useFlash();
  const current = Number(total || 0);
  const peopleSum = rankUsers(users).reduce((sum, p) => sum + p.count, 0);

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const n = parseCount(value);
    if (n === null) {
      flash(false, countHint);
      return;
    }
    if (n === current) {
      flash(false, "That's already the total.");
      return;
    }
    if (!window.confirm(`Change the Universal count from ${fmt(current)} to ${fmt(n)}? People's own counts stay the same.`)) return;
    setSaving(true);
    try {
      await setGlobalCount(n);
      setValue("");
      flash(true, `Total set to ${fmt(n)}.`);
    } catch (err) {
      flash(false, errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="Universal count" footer="For correcting mistakes. To fix one person's count, use Edit in the full leaderboard.">
      <p className="text-sm text-stone-700 dark:text-stone-200">
        Now <span className="font-semibold tabular-nums">{fmt(current)}</span>
        <span className="text-stone-500 dark:text-stone-400"> · everyone's counts add up to {fmt(peopleSum)}</span>
      </p>
      <form onSubmit={save} className="mt-3 flex flex-wrap gap-2">
        <label htmlFor="total-input" className="sr-only">
          New total
        </label>
        <input
          id="total-input"
          inputMode="numeric"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="New total"
          className={`${inputClass} min-w-40`}
        />
        <button type="submit" disabled={saving || value.trim() === ""} className={buttonClass}>
          Set total
        </button>
        {peopleSum !== current && (
          <button type="button" onClick={() => setValue(String(peopleSum))} disabled={saving} className={quietButtonClass}>
            Use {fmt(peopleSum)}
          </button>
        )}
      </form>
      {flashNode}
    </Card>
  );
}

/** Inline form under a leaderboard row: set this person's count. */
function EditCountForm({ person, onClose, onSaved }: { person: RankedUser; onClose: () => void; onSaved: (text: string) => void }) {
  const [value, setValue] = useState(String(person.count));
  const [adjustTotal, setAdjustTotal] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  const n = parseCount(value);
  // Against the live count, so a jaap done meanwhile isn't lost from the total.
  const diff = n === null ? 0 : n - person.count;
  const signed = (d: number) => `${d > 0 ? "+" : "−"}${fmt(Math.abs(d))}`;

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (n === null) {
      setError(countHint);
      return;
    }
    if (diff === 0) {
      onClose();
      return;
    }
    setSaving(true);
    setError("");
    try {
      await setUserCount(person.key, n, adjustTotal ? diff : 0);
      onSaved(`${person.name}: ${fmt(person.count)} → ${fmt(n)}${adjustTotal ? `, total ${signed(diff)}` : ""}.`);
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  const id = `edit-count-${person.key}`;
  return (
    <form
      onSubmit={save}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
      className="flex flex-col gap-2 rounded-xl bg-amber-50 p-3 dark:bg-stone-800"
    >
      <label htmlFor={id} className="text-xs font-medium text-stone-600 dark:text-stone-300">
        Jaaps for {person.name}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          ref={inputRef}
          id={id}
          inputMode="numeric"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError("");
          }}
          disabled={saving}
          className={`${inputClass} min-w-32`}
        />
        <button type="submit" disabled={saving || n === null} className={buttonClass}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={onClose} disabled={saving} className={quietButtonClass}>
          Cancel
        </button>
      </div>
      <label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
        <input
          type="checkbox"
          checked={adjustTotal}
          onChange={(e) => setAdjustTotal(e.target.checked)}
          disabled={saving}
          className="size-4 accent-amber-600"
        />
        Also change the Universal count by the same amount{diff !== 0 && ` (${signed(diff)})`}
      </label>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </form>
  );
}

/** "3 min ago", "2 days ago", or a date for anything older than a week. */
function timeAgo(ms: number, now: number): string {
  if (!ms) return "–";
  const mins = Math.round((now - ms) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

const ALL_ORGS = "__all__";
const NO_ORG = "Not set";

interface RankedUser {
  key: string;
  name: string;
  org: string;
  count: number;
  updatedAt: number;
  rank: number;
}

/** Users as a ranked list (shared ranks for ties). */
function rankUsers(users: Users | null | undefined): RankedUser[] {
  const ranked = Object.entries(users || {})
    .map(([key, u]): RankedUser => ({
      key,
      name: typeof u?.name === "string" && u.name ? u.name : key,
      org: typeof u?.affiliation === "string" && u.affiliation ? canonicalAffiliation(u.affiliation) : NO_ORG,
      count: Number(u?.count) || 0,
      updatedAt: Number(u?.updatedAt) || 0,
      rank: 0,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  ranked.forEach((p, i) => {
    p.rank = i > 0 && p.count === ranked[i - 1].count ? ranked[i - 1].rank : i + 1;
  });
  return ranked;
}

/** Organizations ranked by total jaaps. */
interface OrgLeaderboardCardProps {
  users: Users | null | undefined;
  selected: string;
  onSelect: (org: string) => void;
}

function OrgLeaderboardCard({ users, selected, onSelect }: OrgLeaderboardCardProps) {
  const people = rankUsers(users);
  const grand = people.reduce((sum, p) => sum + p.count, 0);
  const map = new Map<string, { name: string; people: number; total: number }>();
  for (const p of people) {
    const o = map.get(p.org) || { name: p.org, people: 0, total: 0 };
    o.people += 1;
    o.total += p.count;
    map.set(p.org, o);
  }
  const orgs = [...map.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  return (
    <Card title="Organization leaderboard" footer="Tap an organization to see its people in the full leaderboard.">
      {orgs.length === 0 ? (
        <p className="text-sm text-stone-500 dark:text-stone-400">No one has done jaap yet.</p>
      ) : (
        <table className="w-full table-fixed text-sm">
          <thead className="text-left text-xs text-stone-500 dark:text-stone-400">
            <tr>
              <th scope="col" className="w-8 py-2 font-medium">#</th>
              <th scope="col" className="py-2 font-medium">Organization</th>
              <th scope="col" className="w-16 py-2 text-right font-medium">People</th>
              <th scope="col" className="w-24 py-2 text-right font-medium">Jaaps</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
            {orgs.map((o, i) => {
              const share = grand ? (o.total / grand) * 100 : 0;
              const active = selected === o.name;
              return (
                <tr key={o.name} className={active ? "bg-amber-50 dark:bg-stone-800" : ""}>
                  <td className="py-2 pl-1 tabular-nums text-stone-400 dark:text-stone-500">{i + 1}</td>
                  <td className="py-2 pr-2">
                    <button
                      type="button"
                      onClick={() => onSelect(active ? ALL_ORGS : o.name)}
                      aria-pressed={active}
                      className="flex w-full min-w-0 items-center gap-2 text-left font-medium text-stone-800 hover:text-amber-700 hover:underline dark:text-stone-100 dark:hover:text-amber-400"
                    >
                      <span
                        aria-hidden="true"
                        className="size-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: affiliationColors(o.name).backgroundColor }}
                      />
                      <span className="truncate">{o.name}</span>
                    </button>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${share}%`, backgroundColor: affiliationColors(o.name).backgroundColor }}
                      />
                    </div>
                  </td>
                  <td className="py-2 text-right tabular-nums text-stone-600 dark:text-stone-300">{fmt(o.people)}</td>
                  <td className="py-2 text-right tabular-nums">
                    <div className="font-medium text-stone-800 dark:text-stone-100">{fmt(o.total)}</div>
                    <div className="text-xs text-stone-400">{share.toFixed(share < 10 ? 1 : 0)}%</div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}

interface MergeFormProps {
  person: RankedUser;
  everyone: RankedUser[];
  subscriptions: Record<string, SubscriptionRecord> | null | undefined;
  onClose: () => void;
  onSaved: (text: string) => void;
}

/**
 * Inline form under a leaderboard row: merge this person into someone else
 * (for duplicates like "Harsh" and "Harsh Singh"). The other person keeps
 * their name and organization and gains this person's jaaps.
 */
function MergeForm({ person, everyone, subscriptions, onClose, onSaved }: MergeFormProps) {
  const [intoKey, setIntoKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const others = everyone.filter((p) => p.key !== person.key).sort((a, b) => a.name.localeCompare(b.name));
  const into = others.find((p) => p.key === intoKey) ?? null;
  const linkedSubs = Object.entries(subscriptions ?? {})
    .filter(([, s]) => s?.nameKey === person.key)
    .map(([id]) => id);

  const merge = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!into) return;
    if (!window.confirm(`Merge ${person.name} into ${into.name}? ${person.name} will be removed. This can't be undone.`)) return;
    setSaving(true);
    setError("");
    try {
      await mergeUsers(person.key, into.key, person.count, linkedSubs);
      onSaved(`Merged ${person.name} into ${into.name}: ${fmt(into.count)} → ${fmt(into.count + person.count)}.`);
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  const id = `merge-into-${person.key}`;
  return (
    <form
      onSubmit={merge}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
      className="flex flex-col gap-2 rounded-xl bg-amber-50 p-3 dark:bg-stone-800"
    >
      <label htmlFor={id} className="text-xs font-medium text-stone-600 dark:text-stone-300">
        Merge {person.name} ({fmt(person.count)} jaaps) into
      </label>
      <div className="flex flex-wrap gap-2">
        <select
          id={id}
          value={intoKey}
          onChange={(e) => {
            setIntoKey(e.target.value);
            setError("");
          }}
          disabled={saving}
          className="min-w-0 flex-1 rounded-full border border-amber-300 bg-white px-4 py-2 text-sm text-stone-800 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-400/40 dark:border-amber-700 dark:bg-stone-800 dark:text-stone-100"
        >
          <option value="" disabled>
            Choose who to keep
          </option>
          {others.map((p) => (
            <option key={p.key} value={p.key}>
              {p.name} · {p.org} ({fmt(p.count)})
            </option>
          ))}
        </select>
        <button type="submit" disabled={saving || !into} className={buttonClass}>
          {saving ? "Merging…" : "Merge"}
        </button>
        <button type="button" onClick={onClose} disabled={saving} className={quietButtonClass}>
          Cancel
        </button>
      </div>
      {into && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-stone-600 dark:text-stone-300">
          <li>
            {into.name} goes from {fmt(into.count)} to <b>{fmt(into.count + person.count)}</b> and keeps their name and
            organization ({into.org}).
          </li>
          <li>{person.name} is removed. The Universal count doesn't change.</li>
          {linkedSubs.length > 0 && (
            <li>
              {linkedSubs.length === 1 ? "Their email updates" : `Their ${linkedSubs.length} email subscriptions`} will
              show {into.name}'s stats.
            </li>
          )}
          <li>If someone does jaap under the name "{person.name}" again, it starts a new entry.</li>
        </ul>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </form>
  );
}

interface DeleteFormProps {
  person: RankedUser;
  subscriptions: Record<string, SubscriptionRecord> | null | undefined;
  onClose: () => void;
  onSaved: (text: string) => void;
}

/** Inline form under a leaderboard row: remove this person (e.g. a test or spam entry). */
function DeleteForm({ person, subscriptions, onClose, onSaved }: DeleteFormProps) {
  const [removeFromTotal, setRemoveFromTotal] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const linkedSubs = Object.entries(subscriptions ?? {})
    .filter(([, s]) => s?.nameKey === person.key)
    .map(([id]) => id);

  const remove = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!window.confirm(`Delete ${person.name}? This can't be undone.`)) return;
    setSaving(true);
    setError("");
    try {
      await deleteUser(person.key, removeFromTotal ? person.count : 0, linkedSubs);
      onSaved(
        `Deleted ${person.name}${removeFromTotal && person.count ? `; Universal count −${fmt(person.count)}` : ""}.`,
      );
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={remove}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
      className="flex flex-col gap-2 rounded-xl bg-red-50 p-3 dark:bg-red-950/30"
    >
      <p className="text-xs font-medium text-stone-700 dark:text-stone-200">
        Delete {person.name} ({person.org}, {fmt(person.count)} jaaps) from the leaderboard?
      </p>
      <label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
        <input
          type="checkbox"
          checked={removeFromTotal}
          onChange={(e) => setRemoveFromTotal(e.target.checked)}
          disabled={saving}
          className="size-4 accent-red-700"
        />
        Also take their {fmt(person.count)} jaaps off the Universal count
      </label>
      <ul className="list-disc space-y-0.5 pl-5 text-xs text-stone-600 dark:text-stone-300">
        {linkedSubs.length > 0 && (
          <li>
            {linkedSubs.length === 1 ? "Their email subscription stays" : `Their ${linkedSubs.length} email subscriptions stay`}, but
            without personal stats.
          </li>
        )}
        <li>If someone does jaap under the name "{person.name}" again, it starts a new entry from 0.</li>
        <li>To combine them with another entry instead, use Merge.</li>
      </ul>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={saving}
          className="rounded-full bg-red-700 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 dark:focus-visible:ring-offset-stone-900"
        >
          {saving ? "Deleting…" : `Delete ${person.name}`}
        </button>
        <button type="button" onClick={onClose} disabled={saving} className={quietButtonClass}>
          Cancel
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </form>
  );
}

/** Everyone, ranked, with search and an organization filter. */
interface LeaderboardCardProps {
  users: Users | null | undefined;
  subscriptions: Record<string, SubscriptionRecord> | null | undefined;
  org: string;
  onOrgChange: (org: string) => void;
  cardRef: RefObject<HTMLDivElement | null>;
}

type RowAction = { key: string; mode: "edit" | "merge" | "delete" };

function LeaderboardCard({ users, subscriptions, org, onOrgChange, cardRef }: LeaderboardCardProps) {
  const [query, setQuery] = useState("");
  const [now] = useState(() => Date.now());
  const [action, setAction] = useState<RowAction | null>(null);
  const toggle = (key: string, mode: RowAction["mode"]) =>
    setAction(action?.key === key && action.mode === mode ? null : { key, mode });
  const done = (text: string) => {
    setAction(null);
    flash(true, text);
  };
  const [flashNode, flash] = useFlash();

  const ranked = rankUsers(users);
  const orgs = [...new Set(ranked.map((p) => p.org))].sort((a, b) => a.localeCompare(b));
  const q = query.trim().toLowerCase();
  const shown = ranked.filter(
    (p) => (org === ALL_ORGS || p.org === org) && (!q || p.name.toLowerCase().includes(q) || p.org.toLowerCase().includes(q)),
  );
  const shownTotal = shown.reduce((sum, p) => sum + p.count, 0);

  return (
    <div ref={cardRef} className="scroll-mt-4">
    <Card title={`Full leaderboard (${fmt(ranked.length)})`}>
      <div className="flex flex-wrap gap-2">
        <label htmlFor="lb-search" className="sr-only">
          Search names
        </label>
        <input
          id="lb-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search name or organization"
          className={`${inputClass} min-w-48`}
        />
        <label htmlFor="lb-org" className="sr-only">
          Organization
        </label>
        <select
          id="lb-org"
          value={org}
          onChange={(e) => onOrgChange(e.target.value)}
          className="rounded-full border border-amber-300 bg-white px-4 py-2 text-sm text-stone-800 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-400/40 dark:border-amber-700 dark:bg-stone-800 dark:text-stone-100"
        >
          <option value={ALL_ORGS}>All organizations</option>
          {orgs.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </div>

      {(q || org !== ALL_ORGS) && (
        <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
          {fmt(shown.length)} of {fmt(ranked.length)} people · {fmt(shownTotal)} jaaps
        </p>
      )}

      <div className="mt-3 max-h-[32rem] overflow-y-auto">
        <table className="w-full table-fixed text-sm">
          <thead className="sticky top-0 bg-white text-left text-xs text-stone-500 dark:bg-stone-900 dark:text-stone-400">
            <tr>
              <th scope="col" className="w-10 py-2 font-medium">#</th>
              <th scope="col" className="py-2 font-medium">Name</th>
              <th scope="col" className="w-20 py-2 text-right font-medium">Jaaps</th>
              <th scope="col" className="hidden w-28 py-2 pl-3 text-right font-medium sm:table-cell">Last active</th>
              <th scope="col" className="w-14 py-2">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
            {shown.map((p) => (
              <Fragment key={p.key}>
              <tr
                className={
                  action?.key === p.key
                    ? action.mode === "delete"
                      ? "bg-red-50 dark:bg-red-950/30"
                      : "bg-amber-50 dark:bg-stone-800"
                    : ""
                }
              >
                <td className="py-2 tabular-nums text-stone-400 dark:text-stone-500">{p.rank}</td>
                <td className="py-2 pr-2">
                  <div className="truncate text-stone-800 dark:text-stone-100" title={p.name}>
                    {p.name}
                  </div>
                  <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-stone-400">
                    <span
                      className="min-w-0 truncate rounded-full px-2 py-px text-[11px] font-semibold"
                      style={affiliationColors(p.org)}
                    >
                      {p.org}
                    </span>
                    <span className="shrink-0 sm:hidden">{timeAgo(p.updatedAt, now)}</span>
                  </div>
                </td>
                <td className="py-2 text-right font-medium tabular-nums text-stone-800 dark:text-stone-100">{fmt(p.count)}</td>
                <td className="hidden py-2 pl-3 text-right text-xs text-stone-500 sm:table-cell dark:text-stone-400">
                  {timeAgo(p.updatedAt, now)}
                </td>
                <td className="py-2 text-right">
                  <div className="flex flex-col items-end gap-1">
                    <button
                      type="button"
                      onClick={() => toggle(p.key, "edit")}
                      aria-expanded={action?.key === p.key && action.mode === "edit"}
                      aria-label={`Edit ${p.name}'s jaaps`}
                      className="text-xs font-medium text-amber-700 hover:underline dark:text-amber-400"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => toggle(p.key, "merge")}
                      aria-expanded={action?.key === p.key && action.mode === "merge"}
                      aria-label={`Merge ${p.name} into someone else`}
                      className="text-xs font-medium text-amber-700 hover:underline dark:text-amber-400"
                    >
                      Merge
                    </button>
                    <button
                      type="button"
                      onClick={() => toggle(p.key, "delete")}
                      aria-expanded={action?.key === p.key && action.mode === "delete"}
                      aria-label={`Delete ${p.name}`}
                      className="text-xs font-medium text-red-700 hover:underline dark:text-red-400"
                    >
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
              {action?.key === p.key && (
                <tr>
                  <td colSpan={5} className="pb-3">
                    {action.mode === "edit" ? (
                      <EditCountForm person={p} onClose={() => setAction(null)} onSaved={done} />
                    ) : action.mode === "delete" ? (
                      <DeleteForm person={p} subscriptions={subscriptions} onClose={() => setAction(null)} onSaved={done} />
                    ) : (
                      <MergeForm
                        person={p}
                        everyone={ranked}
                        subscriptions={subscriptions}
                        onClose={() => setAction(null)}
                        onSaved={done}
                      />
                    )}
                  </td>
                </tr>
              )}
              </Fragment>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && (
          <p className="py-6 text-center text-sm text-stone-500 dark:text-stone-400">
            {ranked.length ? "No one matches." : "No one has done jaap yet."}
          </p>
        )}
      </div>
      {flashNode}
    </Card>
    </div>
  );
}

function AdminsCard({ admins, myEmail }: { admins: Admins | null | undefined; myEmail: string | null }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [flashNode, flash] = useFlash();
  const myKey = toEmailKey(myEmail || "");
  const list = admins ?? {};
  const keys = Object.keys(list).filter((k) => list[k] === true).sort();

  const add = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) {
      flash(false, "Enter a valid email address.");
      return;
    }
    setBusy(true);
    try {
      await addAdmin(clean);
      setEmail("");
      flash(true, `${clean} is now an admin.`);
    } catch (err) {
      flash(false, errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (key: string) => {
    if (!window.confirm(`Remove ${fromEmailKey(key)} as an admin?`)) return;
    setBusy(true);
    try {
      await removeAdmin(key);
      flash(true, `${fromEmailKey(key)} removed.`);
    } catch (err) {
      flash(false, errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Admins"
      footer="Admins can open this page by signing in with that Google account, and get the full email report."
    >
      <ul className="divide-y divide-stone-100 dark:divide-stone-800">
        {keys.map((key) => (
          <li key={key} className="flex items-center justify-between gap-3 py-2">
            <span className="min-w-0 truncate text-sm text-stone-700 dark:text-stone-200">
              {fromEmailKey(key)}
              {key === myKey && (
                <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                  You
                </span>
              )}
            </span>
            {key !== myKey && (
              <button type="button" onClick={() => remove(key)} disabled={busy} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50 dark:text-red-400">
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="mt-3 flex gap-2">
        <label htmlFor="admin-email" className="sr-only">
          New admin's Google email
        </label>
        <input
          id="admin-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="New admin's Google email"
          className={inputClass}
        />
        <button type="submit" disabled={busy || email.trim() === ""} className={buttonClass}>
          Add
        </button>
      </form>
      {flashNode}
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

/** Turns a sign-in failure into a message for the admin. */
function signInErrorText(err: unknown): string {
  const code = errorCode(err);
  if (code === "auth/popup-blocked") return "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.";
  if (code === "auth/unauthorized-domain")
    return "This website isn't allowed to sign in yet. Add it under Firebase → Authentication → Settings → Authorized domains.";
  if (code === "auth/invalid-credential")
    return "Firebase didn't accept the Google sign-in. Check that GOOGLE_WEB_CLIENT_ID in src/firebase.ts is the Web client ID from Firebase → Authentication → Google.";
  return errorMessage(err) || "Couldn't sign in.";
}

/**
 * Google's own "Sign in with Google" button. Google hands back an ID token on
 * this page, which then signs in to Firebase, so nothing has to cross from
 * firebaseapp.com (what Safari and Brave on iPhone block).
 */
function GoogleButton({ theme, onError }: { theme: Theme; onError: (text: string) => void }) {
  const holder = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    let cancelled = false;
    loadGoogleIdentity()
      .then((id) => {
        if (cancelled || !holder.current) return;
        id.initialize({
          client_id: GOOGLE_WEB_CLIENT_ID,
          ux_mode: "popup",
          itp_support: true,
          use_fedcm_for_button: true,
          callback: async ({ credential }) => {
            if (!credential) return onErrorRef.current("Google didn't return a sign-in. Try again.");
            setBusy(true);
            onErrorRef.current("");
            try {
              await signInWithGoogleIdToken(credential);
            } catch (err) {
              onErrorRef.current(signInErrorText(err));
              setBusy(false);
            }
          },
        });
        holder.current.replaceChildren();
        id.renderButton(holder.current, {
          type: "standard",
          theme: theme === "dark" ? "filled_black" : "outline",
          size: "large",
          shape: "pill",
          text: "signin_with",
          logo_alignment: "left",
        });
        setReady(true);
      })
      .catch((err: unknown) => {
        if (!cancelled) onErrorRef.current(errorMessage(err) || "Couldn't load Google sign-in.");
      });
    return () => {
      cancelled = true;
    };
  }, [theme]);

  return (
    <div className="mt-4">
      <div ref={holder} className={busy ? "pointer-events-none opacity-60" : ""} />
      {!ready && <p className="text-sm text-stone-500 dark:text-stone-400">Loading Google sign-in…</p>}
      {busy && <p className="mt-2 text-sm text-stone-500 dark:text-stone-400">Signing in…</p>}
    </div>
  );
}

/** Fallback when no Web client ID is set: Firebase's popup (fails on iPhone Safari/Brave). */
function PopupButton({ onError }: { onError: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    onError("");
    setBusy(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      const code = errorCode(err);
      if (code !== "auth/popup-closed-by-user" && code !== "auth/cancelled-popup-request") onError(signInErrorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" onClick={go} disabled={busy} className={`${buttonClass} mt-4`}>
      {busy ? "Signing in…" : "Sign in with Google"}
    </button>
  );
}

function SignIn({ theme }: { theme: Theme }) {
  const [error, setError] = useState("");
  return (
    <Card title="Sign in">
      <p className="text-sm text-stone-600 dark:text-stone-300">Sign in with the Google account that's on the admin list.</p>
      {GOOGLE_WEB_CLIENT_ID ? <GoogleButton theme={theme} onError={setError} /> : <PopupButton onError={setError} />}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </Card>
  );
}

function Dashboard({ user }: { user: User }) {
  const admins = useLive<Admins>(PATHS.admins);
  const isAdmin = admins.value !== undefined && !admins.error;
  const denied = Boolean(admins.error);
  const total = useLive<number>(PATHS.globalCount, isAdmin);
  const users = useLive<Users>(PATHS.users, isAdmin);
  const goal = useLive<number>(PATHS.goal, isAdmin);
  const subscriptions = useLive<Record<string, SubscriptionRecord>>(PATHS.subscriptions, isAdmin);
  const [orgFilter, setOrgFilter] = useState(ALL_ORGS);
  const leaderboardRef = useRef<HTMLDivElement>(null);
  const pickOrg = (org: string) => {
    setOrgFilter(org);
    if (org !== ALL_ORGS) leaderboardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  if (denied) {
    return (
      <Card title="Not an admin">
        <p className="text-sm text-stone-700 dark:text-stone-200">
          <span className="font-semibold">{user.email}</span> isn't on the admin list. Ask an existing admin to add
          this email, then reload.
        </p>
      </Card>
    );
  }
  if (!isAdmin) return <p className="text-center text-sm text-stone-500 dark:text-stone-400">Checking access…</p>;

  return (
    <div className="flex flex-col gap-4">
      <a
        href={SHEET_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center justify-between gap-3 rounded-2xl bg-white px-4 py-3 text-sm shadow-sm transition-colors hover:bg-amber-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 dark:bg-stone-900 dark:hover:bg-stone-800"
      >
        <span>
          <span className="block font-semibold text-stone-800 dark:text-stone-100">Google Sheet</span>
          <span className="block text-xs text-stone-500 dark:text-stone-400">Charts, daily history and the subscriber list</span>
        </span>
        <span className="shrink-0 font-medium text-amber-700 dark:text-amber-400">
          Open ↗<span className="sr-only"> (opens in a new tab)</span>
        </span>
      </a>
      <Overview total={total.value} users={users.value} subscriptions={subscriptions.value} />
      <TotalCard total={total.value} users={users.value} />
      <GoalCard goal={goal.value || null} total={total.value} />
      <OrgLeaderboardCard users={users.value} selected={orgFilter} onSelect={pickOrg} />
      <LeaderboardCard users={users.value} subscriptions={subscriptions.value} org={orgFilter} onOrgChange={setOrgFilter} cardRef={leaderboardRef} />
      <AdminsCard admins={admins.value} myEmail={user.email} />
    </div>
  );
}

export default function AdminApp() {
  const { theme, toggleTheme } = useTheme();
  const user = useAuthUser();

  useEffect(() => {
    const previous = document.title;
    document.title = "Admin · Jaap Counter";
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <div className="min-h-dvh bg-[#FAF7F2] text-stone-800 dark:bg-stone-950 dark:text-stone-100">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-5 px-4 py-6">
        <header className="relative flex flex-col items-center gap-1 text-center">
          <a href={COUNTER_URL} className="absolute left-0 top-0" title="Back to the Jaap Counter">
            <SsaLogo className="size-14" />
          </a>
          <div className="absolute right-0 top-0">
            <ThemeSwitch theme={theme} onToggle={toggleTheme} />
          </div>
          <p className="text-xs font-semibold uppercase tracking-[0.25em] text-amber-600 dark:text-amber-500">
            BC SSA<span className="normal-case">s</span>
          </p>
          <h1 className="text-2xl font-semibold">Admin dashboard</h1>
        </header>

        {user && (
          <div className="flex items-center justify-between gap-3 rounded-full bg-white px-4 py-2 text-sm shadow-sm dark:bg-stone-900">
            <span className="min-w-0 truncate text-stone-600 dark:text-stone-300">
              Signed in as <span className="font-medium text-stone-800 dark:text-stone-100">{user.email}</span>
            </span>
            <button type="button" onClick={signOutAdmin} className="shrink-0 font-medium text-amber-700 hover:underline dark:text-amber-400">
              Sign out
            </button>
          </div>
        )}

        {!db ? (
          <Card title="Not configured">
            <p className="text-sm">Firebase isn't set up.</p>
          </Card>
        ) : user === undefined ? (
          <p className="text-center text-sm text-stone-500 dark:text-stone-400">Loading…</p>
        ) : user === null ? (
          <SignIn theme={theme} />
        ) : (
          <Dashboard key={user.uid} user={user} />
        )}

        <p className="text-center text-xs text-stone-400 dark:text-stone-500">
          <a href={COUNTER_URL} className="hover:underline">
            ← Back to the Jaap Counter
          </a>
        </p>
      </div>
    </div>
  );
}
