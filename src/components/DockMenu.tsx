import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import type { IconSvgElement } from '@hugeicons/react';
import { play, stepAt } from '../sound/engine';
import { Icon } from './Icon';

export interface DockMenuItem {
  id: string;
  label: string;
  icon: IconSvgElement;
  active: boolean;
  onSelect: () => void;
}

interface DockMenuProps {
  id: string;
  /** Read out by screen readers, e.g. "Study: Corridor" */
  label: string;
  items: readonly DockMenuItem[];
  open: boolean;
  onOpenChange: (open: boolean, viaKeyboard: boolean) => void;
  tabIndex: number;
  /** Trigger content */
  children: ReactNode;
}

/** A dock pill that opens a list of choices above it */
export function DockMenu({ id, label, items, open, onOpenChange, tabIndex, children }: DockMenuProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const focusOnOpenRef = useRef(false);

  useEffect(() => {
    if (!open) return;

    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>('[aria-checked="true"]');
    // Short screens scroll the list, so start at the current choice
    if (list && current) list.scrollTop = current.offsetTop - list.clientHeight / 2;
    if (focusOnOpenRef.current) {
      focusOnOpenRef.current = false;
      current?.focus();
    }

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element;
      if (rootRef.current?.contains(target)) return;
      // Another dock button, or a toast's close button, makes its own sound
      if (!target.closest('.dock-anchor, .status-banner')) play('fallingTriplet');
      onOpenChange(false, false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [open, onOpenChange]);

  const setOpen = (next: boolean, viaKeyboard: boolean) => {
    focusOnOpenRef.current = next && viaKeyboard;
    if (!next) {
      if (viaKeyboard) triggerRef.current?.focus();
      // Otherwise Space would reopen the menu instead of playing the demo
      else triggerRef.current?.blur();
    }
    onOpenChange(next, viaKeyboard);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        setOpen(true, true);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false, true);
      return;
    }
    if (e.key === 'Tab') {
      onOpenChange(false, true);
      return;
    }

    const options = Array.from(listRef.current?.querySelectorAll<HTMLElement>('button') ?? []);
    const at = options.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = (at + 1) % options.length;
    else if (e.key === 'ArrowUp') next = at <= 0 ? options.length - 1 : at - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = options.length - 1;
    if (next < 0) return;
    e.preventDefault();
    options[next].focus();
  };

  return (
    <div ref={rootRef} className={`dock-menu${open ? ' is-open' : ''}`} onKeyDown={onKeyDown}>
      <div ref={listRef} id={id} className="dock-menu-list" role="menu" aria-label={label} inert={!open}>
        {items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            role="menuitemradio"
            aria-checked={item.active}
            className={`dock-menu-item pressable tabular${item.active ? ' is-active' : ''}`}
            tabIndex={-1}
            onClick={(e) => {
              play('tick', { at: stepAt(index, items.length, 1.25), jitter: 0.01 });
              item.onSelect();
              // Keyboard clicks have no detail count
              setOpen(false, e.detail === 0);
            }}
          >
            <Icon icon={item.icon} />
            {item.label}
          </button>
        ))}
      </div>

      <div className="dock-pill">
        <button
          ref={triggerRef}
          type="button"
          className={`dock-btn pressable tabular${open ? ' is-open' : ''}`}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={id}
          aria-label={label}
          onClick={(e) => {
            play(open ? 'fallingTriplet' : 'doubleChirp');
            setOpen(!open, e.detail === 0);
          }}
          tabIndex={tabIndex}
        >
          {children}
        </button>
      </div>
    </div>
  );
}
