import { useMemo } from "react";
import type { Users } from "../firebase.ts";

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
              affiliation: typeof u.affiliation === "string" ? u.affiliation : "",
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

/** Live-sorted leaderboard rendered straight from the /users snapshot. */
export default function Leaderboard({ users, currentNameKey, loading = false }: LeaderboardProps) {
  const ranked = useMemo(
    () => rankUsers(users, currentNameKey),
    [users, currentNameKey],
  );

  return (
    <section
      aria-labelledby="leaderboard-heading"
      className="rounded-3xl border border-amber-200/70 bg-white/70 p-5 shadow-sm dark:border-stone-800 dark:bg-stone-900/70"
    >
      <h2
        id="leaderboard-heading"
        className="text-sm font-semibold uppercase tracking-widest text-stone-500 dark:text-stone-400"
      >
        Leaderboard
      </h2>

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
          {ranked.map((entry, i) => (
            <LeaderboardRow key={entry.id} rank={i + 1} entry={entry} />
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

function LeaderboardRow({ rank, entry }: { rank: number; entry: LeaderboardEntry }) {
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
              <div className="truncate text-xs font-normal text-stone-400 dark:text-stone-400">{affiliation}</div>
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
