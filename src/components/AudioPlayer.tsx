import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";

/**
 * Clip loaded on start (served from /public). Set to "" to start with the
 * file picker only.
 */
const DEFAULT_AUDIO_URL = `${import.meta.env.BASE_URL}audio/chaupai-sahib.m4a`;
const DEFAULT_AUDIO_TITLE = "Chaupai Sahib · Gursevak Daasre";

const formatTime = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
};

/**
 * Plays a jaap audio clip and calls `onLoopComplete` once for every full
 * play-through.
 *
 * How loops are counted: the element's native `loop` is never used, because a
 * natively looping element never fires `ended`, and watching `currentTime`
 * wrap is guesswork at ~4 timeupdates/second. Instead we play the clip once,
 * and on `ended` we count it and (if Loop is on) restart it ourselves.
 *
 * Double-fire safeguard: a pass is "armed" when playback starts (`playing`)
 * and disarmed the moment it is counted, so one pass can count at most once.
 * The progress bar is display-only, so a pass can't be skipped to the end.
 */
export default function AudioPlayer({ onLoopComplete }: { onLoopComplete: () => void }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const objectUrlRef = useRef<string | null>(null);
  const armedRef = useRef(false);
  const loopRef = useRef(true);
  const onLoopCompleteRef = useRef(onLoopComplete);

  const [src, setSrc] = useState(DEFAULT_AUDIO_URL);
  const [fileName, setFileName] = useState(
    DEFAULT_AUDIO_URL ? DEFAULT_AUDIO_TITLE : "",
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopOn, setLoopOn] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [loopsCompleted, setLoopsCompleted] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    onLoopCompleteRef.current = onLoopComplete;
  }, [onLoopComplete]);

  useEffect(() => {
    loopRef.current = loopOn;
  }, [loopOn]);

  // Release the last uploaded file's blob URL when unmounting.
  useEffect(() => () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
  }, []);

  // Smooth progress while playing (timeupdate alone is too choppy).
  useEffect(() => {
    if (!isPlaying) return;
    let frame = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio) setCurrentTime(audio.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [isPlaying]);

  const play = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !audio.src) return;
    try {
      setError("");
      await audio.play();
    } catch (err) {
      if (!(err instanceof Error && err.name === "AbortError")) setError("Couldn't play this file.");
    }
  }, []);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) play();
    else audio.pause();
  };

  /** Swap the clip. `objectUrl` is set only for uploaded files. */
  const loadSource = (url: string, name: string, objectUrl: string | null = null) => {
    audioRef.current?.pause();
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    objectUrlRef.current = objectUrl;
    armedRef.current = false;

    // Changing `src` makes the browser drop the queued `pause` event,
    // so reset the playing state here instead of waiting for it.
    setIsPlaying(false);
    setSrc(url);
    setFileName(name);
    setLoopsCompleted(0); // new clip = new audio session
    setCurrentTime(0);
    setDuration(0);
    setError("");
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking the same file later
    if (!file) return;

    const url = URL.createObjectURL(file);
    loadSource(url, file.name, url);
  };

  const resetToDefault = () => loadSource(DEFAULT_AUDIO_URL, DEFAULT_AUDIO_TITLE);

  /* --- <audio> events -------------------------------------------- */

  const handlePlaying = () => {
    armedRef.current = true;
    setIsPlaying(true);
  };

  const handlePause = () => {
    // `pause` also fires right before `ended`; leave `armed` alone.
    setIsPlaying(false);
  };

  const handleEnded = () => {
    const audio = audioRef.current;
    if (!audio) return;

    if (armedRef.current) {
      armedRef.current = false;
      setLoopsCompleted((n) => n + 1);
      onLoopCompleteRef.current?.();
    }

    if (loopRef.current) {
      audio.currentTime = 0;
      play();
    } else {
      setIsPlaying(false);
      setCurrentTime(audio.duration || 0);
    }
  };

  const handleLoadedMetadata = () => {
    setDuration(audioRef.current?.duration ?? 0);
  };

  const handleError = () => {
    if (src) setError("This file couldn't be loaded as audio.");
    setIsPlaying(false);
  };

  /* --- render ---------------------------------------------------- */

  const hasAudio = Boolean(src);
  const progress = duration > 0 ? Math.min(currentTime / duration, 1) : 0;

  return (
    <section
      aria-labelledby="audio-heading"
      className="flex flex-col gap-4 rounded-3xl border border-amber-200/70 bg-white/70 p-5 shadow-sm dark:border-stone-800 dark:bg-stone-900/70"
    >
      <div className="flex items-center justify-between gap-3">
        <h2
          id="audio-heading"
          className="text-sm font-semibold uppercase tracking-widest text-stone-500 dark:text-stone-400"
        >
          Jaap Audio
        </h2>
        <span
          aria-live="polite"
          className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold tabular-nums text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
        >
          {loopsCompleted} {loopsCompleted === 1 ? "loop" : "loops"}
        </span>
      </div>

      <audio
        ref={audioRef}
        src={src || undefined}
        preload="metadata"
        onPlaying={handlePlaying}
        onPause={handlePause}
        onEnded={handleEnded}
        onLoadedMetadata={handleLoadedMetadata}
        onDurationChange={handleLoadedMetadata}
        onError={handleError}
        className="hidden"
      />

      {/* File picker */}
      <div className="flex items-center gap-3">
        <input
          id="audio-file"
          type="file"
          accept="audio/*"
          onChange={handleFileChange}
          className="peer sr-only"
        />
        <label
          htmlFor="audio-file"
          className="shrink-0 cursor-pointer rounded-full border border-amber-200 px-3 py-1.5 text-sm font-medium text-amber-700 transition-colors hover:bg-amber-50 peer-focus-visible:ring-2 peer-focus-visible:ring-amber-400 dark:border-amber-800/60 dark:text-amber-400 dark:hover:bg-amber-900/30"
        >
          {hasAudio ? "Change file" : "Choose audio file"}
        </label>
        <p className="min-w-0 flex-1 truncate text-sm text-stone-500 dark:text-stone-400" title={fileName}>
          {fileName || "No audio loaded"}
        </p>
        {DEFAULT_AUDIO_URL && src !== DEFAULT_AUDIO_URL && (
          <button
            type="button"
            onClick={resetToDefault}
            className="shrink-0 text-sm font-medium text-amber-700 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 dark:text-amber-400"
          >
            Use default
          </button>
        )}
      </div>

      {/* Transport */}
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={togglePlay}
          disabled={!hasAudio}
          aria-label={isPlaying ? "Pause" : "Play"}
          className="flex size-12 shrink-0 items-center justify-center rounded-full bg-amber-600 text-white shadow-md shadow-amber-600/25 transition-colors hover:bg-amber-700 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-amber-400/50 disabled:cursor-not-allowed disabled:bg-stone-300 disabled:shadow-none dark:disabled:bg-stone-700"
        >
          {isPlaying ? <PauseIcon /> : <PlayIcon />}
        </button>

        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div
            role="progressbar"
            aria-label="Playback progress"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(currentTime)}
            className="h-2 w-full overflow-hidden rounded-full bg-amber-100 dark:bg-amber-900/40"
          >
            <div
              className="h-full rounded-full bg-amber-600"
              style={{ width: `${progress * 100}%` }}
            />
          </div>
          <div className="flex justify-between text-xs tabular-nums text-stone-500 dark:text-stone-400">
            <span>{formatTime(currentTime)}</span>
            <span>{formatTime(duration)}</span>
          </div>
        </div>
      </div>

      <LoopSwitch checked={loopOn} onChange={setLoopOn} />

      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </section>
  );
}

function LoopSwitch({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="flex items-center justify-between">
      <span id="loop-label" className="text-sm text-stone-600 dark:text-stone-300">
        Loop &amp; auto-count
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby="loop-label"
        onClick={() => onChange(!checked)}
        className={[
          "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-stone-900",
          checked ? "bg-amber-600" : "bg-stone-300 dark:bg-stone-600",
        ].join(" ")}
      >
        <span
          className={[
            "inline-block size-5 rounded-full bg-white shadow transition-transform dark:bg-stone-800",
            checked ? "translate-x-5.5" : "translate-x-0.5",
          ].join(" ")}
        />
      </button>
    </div>
  );
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="ml-0.5 size-5">
      <path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14Z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="size-5">
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  );
}
