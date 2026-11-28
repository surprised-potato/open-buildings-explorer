import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';

interface OpacityScrubberProps {
  value: number;
  /** Value restored on double-click. */
  defaultValue: number;
  label: string;
  onChange: (value: number) => void;
}

/** Pixels of horizontal drag for the full 0-100% range (Shift: four times finer). */
const DRAG_RANGE_PX = 160;
const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;

/**
 * Compact opacity control: a percentage chip that fills with the current value. Drag sideways (1% steps,
 * Shift for finer), scroll (5%), arrow keys (1%, Shift 10%), Home/End, or double-click to reset.
 */
export function OpacityScrubber({ value, defaultValue, label, onChange }: OpacityScrubberProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; start: number } | null>(null);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };

  // Wheel needs a non-passive listener to stop the panel from scrolling while adjusting.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const step = e.shiftKey ? 0.01 : 0.05;
      const { value: v, onChange: set } = latest.current;
      set(clamp(v + (e.deltaY < 0 || e.deltaX > 0 ? step : -step)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, start: value };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const range = e.shiftKey ? DRAG_RANGE_PX * 4 : DRAG_RANGE_PX;
    const next = clamp(drag.current.start + (e.clientX - drag.current.x) / range);
    if (next !== value) onChange(next);
  };
  const endDrag = () => {
    drag.current = null;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.01;
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = value + step;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = value - step;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = 1;
    if (next === null) return;
    e.preventDefault();
    onChange(clamp(next));
  };

  const pct = Math.round(value * 100);
  return (
    <div
      ref={ref}
      className="opacity-scrubber"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={`${pct}%`}
      style={{ ['--fill' as string]: `${pct}%` }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={() => onChange(defaultValue)}
      onKeyDown={onKeyDown}
    >
      {pct}%
    </div>
  );
}
