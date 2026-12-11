import { Fragment, useMemo } from "react";
import { affiliationColors, canonicalAffiliation } from "../affiliations.ts";
import type { Users } from "../firebase.ts";
import { LEADERBOARD_TOP, leaderboardIndexes } from "./leaderboardRows.ts";

interface LeaderboardEntry {
  id: string;
  name: string;
  affiliation: string;
  count: number;
  isCurrentUser: boolean;
}

const formatCount = (n: number): string => n.toLocaleString();

/** Turn the raw /users snapshot into sorted rows. Skips malformed records. */
function rankUsers(users: Users | null, currentNameKey: string | null): LeaderboardEntry[] {
  return Object.entries(users ?? {})
    .flatMap(([key, u]) =>
      u && typeof u.count === "number"
        ? [
            {
              id: key,
              name: typeof u.name === "string" && u.name ? u.name : key,
              affiliation: typeof u.affiliation === "string" ? canonicalAffiliation(u.affiliation) : "",
              count: u.count,
              isCurrentUser: key === currentNameKey,
            },
          ]
        : [],
    )
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

interface LeaderboardProps {
  users: Users | null;
  currentNameKey: string | null;
  loading?: boolean;
}

/**
 * Live-sorted leaderboard rendered straight from the /users snapshot: the top
 * 5, plus your own row if you're below that. Your row has no place number, so
 * you see your count next to the top 5 but not your overall rank.
 */
export default function Leaderboard({ users, currentNameKey, loading = false }: LeaderboardProps) {
  const ranked = useMemo(
    () => rankUsers(users, currentNameKey),
    [users, currentNameKey],
  );
  const shown = leaderboardIndexes(
    ranked.length,
    ranked.findIndex((entry) => entry.isCurrentUser),
  );

  return (
    <section
      aria-labelledby="leaderboard-heading"
      className="rounded-3xl border border-amber-200/70 bg-white/70 p-5 shadow-sm dark:border-stone-800 dark:bg-stone-900/70"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2
          id="leaderboard-heading"
          className="text-sm font-semibold uppercase tracking-widest text-stone-500 dark:text-stone-400"
        >
          Leaderboard
        </h2>
        {ranked.length > 0 && (
          <span className="text-xs text-stone-400 dark:text-stone-500">
            {formatCount(ranked.length)} {ranked.length === 1 ? "person" : "people"}
          </span>
        )}
      </div>

      <table className="mt-3 w-full table-fixed text-left">
        <thead>
          <tr className="text-xs uppercase tracking-wider text-stone-400 dark:text-stone-500">
            <th scope="col" className="w-14 py-2 pl-3 font-medium">
              Rank
            </th>
            <th scope="col" className="py-2 font-medium">
              Name
            </th>
            <th scope="col" className="w-28 py-2 pr-3 text-right font-medium">
              Total Jaaps
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((index, i) => (
            <Fragment key={ranked[index].id}>
              {i > 0 && index > shown[i - 1] + 1 && <GapRow />}
              <LeaderboardRow rank={index < LEADERBOARD_TOP ? index + 1 : null} entry={ranked[index]} />
            </Fragment>
          ))}
          {ranked.length === 0 && (
            <tr>
              <td colSpan={3} className="py-6 text-center text-sm text-stone-400 dark:text-stone-500">
                {loading ? "Loading leaderboard…" : "No one has done jaap yet. Be the first!"}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}

/** Separates the top 5 from your own row below them. */
function GapRow() {
  return (
    <tr aria-hidden="true">
      <td colSpan={3} className="py-0.5 pl-4 text-base font-bold leading-none text-stone-400 dark:text-stone-500">
        ⋮
      </td>
    </tr>
  );
}

/** `rank` is null for your own row below the top 5: its place isn't shown. */
function LeaderboardRow({ rank, entry }: { rank: number | null; entry: LeaderboardEntry }) {
  const { name, affiliation, count, isCurrentUser } = entry;

  return (
    <tr
      aria-current={isCurrentUser ? "true" : undefined}
      className={
        isCurrentUser
          ? "bg-amber-100/70 font-semibold text-stone-900 dark:bg-amber-900/30 dark:text-stone-50"
          : "text-stone-700 dark:text-stone-300"
      }
    >
      <td
        className={[
          "rounded-l-xl py-2.5 pl-3 tabular-nums",
          isCurrentUser ? "text-amber-700 dark:text-amber-400" : "text-stone-400 dark:text-stone-500",
        ].join(" ")}
      >
        {rank}
      </td>
      <td className="py-2.5 pr-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0" title={affiliation ? `${name} · ${affiliation}` : name}>
            <div className="truncate">{name}</div>
            {affiliation && (
              <span
                className="mt-0.5 inline-block max-w-full truncate rounded-full px-2 py-px align-top text-[11px] font-semibold"
                style={affiliationColors(affiliation)}
              >
                {affiliation}
              </span>
            )}
          </div>
          {isCurrentUser && (
            <span className="shrink-0 rounded-full bg-amber-600 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-white">
              You
            </span>
          )}
        </div>
      </td>
      <td className="rounded-r-xl py-2.5 pr-3 text-right tabular-nums">
        {formatCount(count)}
      </td>
    </tr>
  );
}
