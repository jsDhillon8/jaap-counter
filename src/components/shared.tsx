import { useCallback, useEffect, useState } from "react";

export type Theme = "light" | "dark";

/* Pieces shared by the counter page and the admin page. */

/** localStorage that never throws (private mode, storage disabled, etc.). */
export const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null; // storage unavailable (private mode, etc.)
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* storage unavailable */
    }
  },
};

const THEME_STORAGE_KEY = "jaap.theme";
const THEME_COLORS: Record<Theme, string> = { light: "#FAF7F2", dark: "#22170f" };
const darkQuery = (): MediaQueryList => window.matchMedia("(prefers-color-scheme: dark)");

/**
 * Light/dark theme. Follows the system setting until the user flips the
 * switch; after that their choice is saved. index.html applies the same logic
 * before first paint, so there's no flash on load.
 */
export function useTheme(): { theme: Theme; toggleTheme: () => void } {
  const [saved, setSaved] = useState<Theme | null>(() => {
    const v = storage.get(THEME_STORAGE_KEY);
    return v === "light" || v === "dark" ? v : null;
  });
  const [systemDark, setSystemDark] = useState(() => darkQuery().matches);

  useEffect(() => {
    const mq = darkQuery();
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const theme: Theme = saved ?? (systemDark ? "dark" : "light");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    storage.set(THEME_STORAGE_KEY, next);
    setSaved(next);
  }, [theme]);

  return { theme, toggleTheme };
}

export function ThemeSwitch({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
  const isDark = theme === "dark";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isDark}
      aria-label="Dark mode"
      title={isDark ? "Switch to light mode" : "Switch to dark mode"}
      onClick={onToggle}
      className="relative inline-flex h-7 w-13 shrink-0 items-center rounded-full border border-amber-200 bg-amber-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 dark:border-stone-700 dark:bg-stone-800"
    >
      <span
        aria-hidden="true"
        className={[
          "flex size-5.5 items-center justify-center rounded-full shadow transition-transform",
          isDark ? "translate-x-6.5 bg-stone-950 text-amber-400" : "translate-x-0.5 bg-white text-amber-600 dark:bg-stone-800 dark:text-amber-500",
        ].join(" ")}
      >
        {isDark ? <MoonIcon /> : <SunIcon />}
      </span>
    </button>
  );
}

function SunIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="size-3.5">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="size-3.5">
      <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z" />
    </svg>
  );
}

const LOGO_URL = `${import.meta.env.BASE_URL}icon-192.png`;

/** SFU SSA logo (black art in a white circle), same in both themes. */
export function SsaLogo({ className = "" }: { className?: string }) {
  return <img src={LOGO_URL} alt="SFU SSA logo" width={192} height={192} className={className} />;
}
