import { useEffect, useLayoutEffect, useRef, useState } from 'react';

const OPEN_DELAY_MS = 450;
/** Moving on to a neighbour within this long shows its tip at once */
const WARM_MS = 400;
const GAP = 8;
const EDGE = 12;

interface Tip {
  target: HTMLElement;
  text: string;
  shortcut: string;
  instant: boolean;
}

/**
 * One tip for every control with a `data-tip` (and optionally `data-tip-key`). It lives outside the
 * dock and panel, so neither cuts it off. Mouse and keyboard only: touch has no hover.
 */
export function Tooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const [open, setOpen] = useState(false);
  const tipRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let timer = 0;
    let current: HTMLElement | null = null;
    let visible = false;
    let hiddenAt = -Infinity;

    const hide = () => {
      window.clearTimeout(timer);
      if (visible) hiddenAt = performance.now();
      visible = false;
      setOpen(false);
    };
    const show = (target: HTMLElement, instant: boolean) => {
      visible = true;
      setTip({ target, text: target.dataset.tip ?? '', shortcut: target.dataset.tipKey ?? '', instant });
      setOpen(true);
    };
    const find = (node: EventTarget | null) =>
      node instanceof Element ? node.closest<HTMLElement>('[data-tip]') : null;

    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      const target = find(e.target);
      if (target === current) return;
      const warm = visible || performance.now() - hiddenAt < WARM_MS;
      hide();
      current = target;
      if (!target) return;
      if (warm) show(target, true);
      else timer = window.setTimeout(() => show(target, false), OPEN_DELAY_MS);
    };
    const onLeave = () => {
      current = null;
      hide();
    };
    const onFocusIn = (e: FocusEvent) => {
      const target = find(e.target);
      if (target?.matches(':focus-visible')) show(target, true);
    };
    const onPress = () => {
      hide();
      hiddenAt = -Infinity;
    };

    document.addEventListener('pointerover', onOver);
    document.documentElement.addEventListener('pointerleave', onLeave);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', onPress, true);
    document.addEventListener('keydown', onPress, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerover', onOver);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('pointerdown', onPress, true);
      document.removeEventListener('keydown', onPress, true);
    };
  }, []);

  // Above the control, or below it near the top edge, and never past the sides
  useLayoutEffect(() => {
    const el = tipRef.current;
    const root = el?.offsetParent;
    if (!tip || !el || !root) return;
    const frame = root.getBoundingClientRect();
    const box = (tip.target.closest('.dock-pill') ?? tip.target).getBoundingClientRect();
    const button = tip.target.getBoundingClientRect();
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const center = button.left + button.width / 2 - frame.left;
    const left = Math.max(EDGE, Math.min(frame.width - width - EDGE, center - width / 2));
    const above = box.top - frame.top - GAP - height;
    const below = above < EDGE;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(below ? box.bottom - frame.top + GAP : above)}px`;
    el.style.transformOrigin = `${Math.round(center - left)}px ${below ? 'top' : 'bottom'}`;
  }, [tip]);

  return (
    <div
      ref={tipRef}
      className={`tooltip${open ? ' is-open' : ''}`}
      data-instant={tip?.instant || undefined}
      aria-hidden="true"
    >
      <span>{tip?.text}</span>
      {tip?.shortcut && <span className="tooltip-key">{tip.shortcut}</span>}
    </div>
  );
}
