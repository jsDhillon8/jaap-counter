import { useRef, useState, type PointerEvent } from "react";

const SIZE = 272; // px, viewBox units (wheel + goal ring)
const CENTER = SIZE / 2;
const RADIUS = 92; // track radius
// Goal ring: a 3/4 circle around the wheel, open at the bottom, where the goal is written.
const GOAL_RADIUS = 124;
const GOAL_WIDTH = 8;
const GOAL_SWEEP = 0.75; // of a full circle
const GOAL_ARC = 2 * Math.PI * GOAL_RADIUS * GOAL_SWEEP;
const KNOB_RADIUS = 17;
const KNOB_HIT_RADIUS = 30; // larger invisible grab area
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
// Ignore pointer jumps bigger than this between two moves (e.g. cutting
// across the middle), so only a real trip around the ring counts.
const MAX_STEP_DEG = 60;
// A light haptic tick every this many degrees while turning (12 per turn).
const TICK_DEG = 30;

/* ------------------------------------------------------------------ */
/* Haptics                                                             */
/* ------------------------------------------------------------------ */

// iPhone Safari has no Vibration API, but since iOS 18 toggling a native
// <input type="checkbox" switch> plays a system haptic. Keep one hidden.
// iOS only allows this during a tap or finger lift, never mid-slide, so on
// iPhone the wheel buzzes once on lift after a counted jaap.
let iosSwitchLabel: HTMLLabelElement | null = null;
function iosHapticTap(): void {
  if (typeof document === "undefined") return;
  if (!iosSwitchLabel) {
    iosSwitchLabel = document.createElement("label");
    iosSwitchLabel.setAttribute("aria-hidden", "true");
    iosSwitchLabel.style.cssText =
      "position:fixed;left:-100px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.setAttribute("switch", "");
    input.tabIndex = -1;
    iosSwitchLabel.appendChild(input);
    document.body.appendChild(iosSwitchLabel);
  }
  iosSwitchLabel.click();
}

const canVibrate = typeof navigator !== "undefined" && typeof navigator.vibrate === "function";

/** Android etc.: light tick while turning, or a firmer pulse per jaap. */
function haptic(kind: "tick" | "complete"): void {
  if (canVibrate) navigator.vibrate(kind === "complete" ? [30, 40, 30] : 6);
}

/** Pointer angle around the wheel centre: 0° at the top, clockwise. */
function angleOf(e: { clientX: number; clientY: number }, el: Element): number {
  const r = el.getBoundingClientRect();
  const x = e.clientX - (r.left + r.width / 2);
  const y = e.clientY - (r.top + r.height / 2);
  return ((Math.atan2(y, x) * 180) / Math.PI + 90 + 360) % 360;
}

/**
 * Slide-around jaap wheel. Grab the dot at the top and drag it clockwise one
 * full turn to add one jaap; keep going for more. A tap does nothing, so it's
 * hard to count by accident. Letting go part-way unwinds the dot back to the
 * top. Calls `onComplete` once per full turn.
 */
interface DragState {
  lastAngle: number;
  degrees: number;
  lastTick: number;
  counted: boolean;
}

interface JaapWheelProps {
  onComplete?: () => void;
  pulsing?: boolean;
  /** Universal count and community goal; the goal ring shows when a goal is set. */
  total?: number;
  goal?: number | null;
}

const fmt = (n: number) => n.toLocaleString();

export default function JaapWheel({ onComplete, pulsing = false, total = 0, goal = null }: JaapWheelProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [degrees, setDegrees] = useState(0); // 0–360 progress of current turn
  const [dragging, setDragging] = useState(false);

  const startDrag = (e: PointerEvent<SVGCircleElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId); // keep tracking outside the dot
    } catch {
      /* pointer already gone */
    }
    dragRef.current = { lastAngle: angleOf(e, svg), degrees: 0, lastTick: 0, counted: false };
    haptic("tick");
    setDragging(true);
  };

  const moveDrag = (e: PointerEvent<SVGCircleElement>) => {
    const drag = dragRef.current;
    const svg = svgRef.current;
    if (!drag || !svg) return;
    const angle = angleOf(e, svg);
    let step = angle - drag.lastAngle;
    if (step > 180) step -= 360;
    if (step < -180) step += 360;
    drag.lastAngle = angle;
    if (Math.abs(step) > MAX_STEP_DEG) return;

    drag.degrees = Math.max(0, drag.degrees + step);
    let completed = false;
    while (drag.degrees >= 360) {
      drag.degrees -= 360;
      drag.lastTick = 0;
      completed = true;
      onComplete?.();
    }
    const tick = Math.floor(drag.degrees / TICK_DEG);
    if (completed) {
      drag.counted = true;
      haptic("complete");
    } else if (tick > drag.lastTick) {
      haptic("tick"); // only when moving forward past a notch
    }
    drag.lastTick = tick;
    setDegrees(drag.degrees);
  };

  // Finger lift: the one moment iPhone allows a haptic.
  const liftDrag = () => {
    if (!canVibrate && dragRef.current?.counted) iosHapticTap();
    endDrag();
  };

  const endDrag = () => {
    dragRef.current = null;
    setDragging(false);
    setDegrees(0); // unwinds back to the top (animated)
  };

  const progress = degrees / 360;
  const unwind = "450ms cubic-bezier(0.22, 1, 0.36, 1)";
  const hasGoal = goal !== null && goal > 0;
  const goalShare = hasGoal ? Math.min(1, Math.max(0, total / goal)) : 0;
  // One decimal, rounded down, so it never shows 100.0% before the goal is reached.
  const goalPercent = hasGoal ? (Math.floor((total / goal) * 1000) / 10).toFixed(1) : "0.0";
  const goalReached = hasGoal && total >= goal;

  return (
    <div
      className={[
        "relative mx-auto size-68 select-none transition-transform duration-150",
        pulsing ? "scale-[0.97]" : "scale-100",
      ].join(" ")}
    >
      <svg
        ref={svgRef}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="size-full touch-none"
        role="img"
        aria-label={`Jaap wheel: ${Math.round(progress * 100)}% of the way round`}
      >
        {hasGoal && (
          // Starts bottom-left, runs clockwise over the top to bottom-right.
          <g transform={`rotate(135 ${CENTER} ${CENTER})`} aria-hidden="true">
            <circle
              cx={CENTER}
              cy={CENTER}
              r={GOAL_RADIUS}
              fill="none"
              strokeWidth={GOAL_WIDTH}
              strokeLinecap="round"
              strokeDasharray={`${GOAL_ARC} ${2 * Math.PI * GOAL_RADIUS}`}
              className="stroke-emerald-100 dark:stroke-stone-800"
            />
            <circle
              cx={CENTER}
              cy={CENTER}
              r={GOAL_RADIUS}
              fill="none"
              strokeWidth={GOAL_WIDTH}
              strokeLinecap="round"
              strokeDasharray={`${GOAL_ARC * goalShare} ${2 * Math.PI * GOAL_RADIUS}`}
              className="stroke-emerald-600 dark:stroke-emerald-500"
              style={{ transition: "stroke-dasharray 600ms cubic-bezier(0.22, 1, 0.36, 1)" }}
              opacity={goalShare > 0 ? 1 : 0}
            />
          </g>
        )}
        {/* track */}
        <circle
          cx={CENTER}
          cy={CENTER}
          r={RADIUS}
          fill="none"
          strokeWidth="22"
          className="stroke-amber-100 dark:stroke-stone-800"
        />
        {/* start marker */}
        <line
          x1={CENTER}
          y1={CENTER - RADIUS - 15}
          x2={CENTER}
          y2={CENTER - RADIUS + 15}
          strokeWidth="2"
          strokeLinecap="round"
          className="stroke-amber-300 dark:stroke-amber-700"
        />
        {/* progress */}
        <circle
          cx={CENTER}
          cy={CENTER}
          r={RADIUS}
          fill="none"
          strokeWidth="22"
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - progress)}
          transform={`rotate(-90 ${CENTER} ${CENTER})`}
          className="stroke-amber-600"
          style={{ transition: dragging ? "none" : `stroke-dashoffset ${unwind}` }}
          opacity={progress > 0 ? 1 : 0}
        />
        {/* knob */}
        <g
          style={{
            transform: `rotate(${degrees}deg)`,
            transformOrigin: `${CENTER}px ${CENTER}px`,
            transition: dragging ? "none" : `transform ${unwind}`,
          }}
        >
          <circle
            cx={CENTER}
            cy={CENTER - RADIUS}
            r={KNOB_HIT_RADIUS}
            fill="transparent"
            className={dragging ? "cursor-grabbing" : "cursor-grab"}
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={liftDrag}
            onPointerCancel={endDrag}
            data-testid="jaap-wheel-knob"
          />
          <circle
            cx={CENTER}
            cy={CENTER - RADIUS}
            r={KNOB_RADIUS}
            strokeWidth="4"
            className={[
              "pointer-events-none fill-white stroke-amber-600 drop-shadow-md dark:fill-stone-100",
              dragging ? "stroke-amber-700" : "",
            ].join(" ")}
          />
        </g>
      </svg>

      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="text-2xl font-bold tracking-tight text-amber-700 dark:text-amber-400">+1 Jaap</span>
        <span className="mt-1 text-xs text-stone-500 dark:text-stone-400">
          {dragging ? "Keep going…" : "Slide the bead around"}
        </span>
      </div>

      {hasGoal && (
        <p
          className="absolute inset-x-0 bottom-0 text-center text-xs leading-tight text-stone-500 dark:text-stone-400"
          role="img"
          aria-label={`Community goal: ${fmt(total)} of ${fmt(goal)} jaaps, ${goalPercent}%`}
        >
          <span className="block font-semibold text-emerald-700 dark:text-emerald-400">
            {goalReached ? "Goal reached!" : `${goalPercent}%`}
          </span>
          Goal {fmt(goal)}
        </p>
      )}
    </div>
  );
}
