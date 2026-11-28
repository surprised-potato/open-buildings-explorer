import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

type Side = 'right' | 'left' | 'bottom' | 'top';

interface TooltipProps {
  /** What the tooltip says. Nothing is rendered around the children when empty. */
  content: ReactNode;
  children: ReactNode;
  /** Preferred side; the tooltip moves to the next side that fits in the window. */
  side?: Side;
  /** Hover delay in ms (focus and long press open at once). */
  delay?: number;
  /** Extra style for the wrapper (it is an inline-flex span). */
  style?: CSSProperties;
  className?: string;
}

const GAP = 8;
const MARGIN = 8;
const LONG_PRESS_MS = 450;
const ORDER: Record<Side, Side[]> = {
  right: ['right', 'left', 'bottom', 'top'],
  left: ['left', 'right', 'bottom', 'top'],
  bottom: ['bottom', 'top', 'right', 'left'],
  top: ['top', 'bottom', 'right', 'left'],
};

/**
 * Floating tooltip: opens on hover (after a short delay), on keyboard focus, and on a long press on touch
 * screens; closes on leave, blur, Escape, or scroll. Rendered in a portal so panels with overflow do not
 * clip it, and placed on the first side that fits in the window.
 */
export function Tooltip({ content, children, side = 'right', delay = 300, style, className }: TooltipProps) {
  const id = useId();
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; side: Side } | null>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  const show = useCallback((after: number) => {
    clearTimer();
    timerRef.current = window.setTimeout(() => setOpen(true), after);
  }, []);
  const hide = useCallback(() => {
    clearTimer();
    setOpen(false);
    setPos(null);
  }, []);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current || !tipRef.current) return;
    const a = anchorRef.current.getBoundingClientRect();
    const t = tipRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const place = (s: Side) => {
      if (s === 'right') return { left: a.right + GAP, top: a.top + a.height / 2 - t.height / 2 };
      if (s === 'left') return { left: a.left - GAP - t.width, top: a.top + a.height / 2 - t.height / 2 };
      if (s === 'bottom') return { left: a.left + a.width / 2 - t.width / 2, top: a.bottom + GAP };
      return { left: a.left + a.width / 2 - t.width / 2, top: a.top - GAP - t.height };
    };
    const fits = (s: Side) => {
      const p = place(s);
      if (s === 'right' || s === 'left') return p.left >= MARGIN && p.left + t.width <= vw - MARGIN;
      return p.top >= MARGIN && p.top + t.height <= vh - MARGIN;
    };
    const chosen = ORDER[side].find(fits) ?? side;
    const p = place(chosen);
    setPos({
      left: clamp(p.left, MARGIN, vw - t.width - MARGIN),
      top: clamp(p.top, MARGIN, vh - t.height - MARGIN),
      side: chosen,
    });
  }, [open, side, content]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && hide();
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [open, hide]);

  useEffect(() => clearTimer, []);

  if (content === null || content === undefined || content === '') return <>{children}</>;

  return (
    <span
      ref={anchorRef}
      className={className}
      style={{ display: 'inline-flex', minWidth: 0, ...style }}
      aria-describedby={open ? id : undefined}
      onPointerEnter={(e) => e.pointerType === 'mouse' && show(delay)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && hide()}
      onPointerDown={(e) => {
        if (e.pointerType === 'mouse') hide();
        else show(LONG_PRESS_MS);
      }}
      onPointerUp={(e) => e.pointerType !== 'mouse' && !open && clearTimer()}
      onPointerCancel={hide}
      onFocus={(e) => (e.target as HTMLElement).matches(':focus-visible') && show(0)}
      onBlur={hide}
    >
      {children}
      {open &&
        createPortal(
          <div
            ref={tipRef}
            id={id}
            role="tooltip"
            className={`floating-tooltip${pos ? ` floating-tooltip--${pos.side}` : ''}`}
            style={{
              left: pos?.left ?? -9999,
              top: pos?.top ?? -9999,
              visibility: pos ? 'visible' : 'hidden',
            }}
          >
            {content}
          </div>,
          document.body
        )}
    </span>
  );
}
