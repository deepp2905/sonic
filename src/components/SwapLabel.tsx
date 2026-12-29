import { useState } from 'react';
import type { IconSvgElement } from '@hugeicons/react';
import { Icon } from './Icon';

export interface SwapOption {
  id: string;
  label: string;
  /** CSS background for the colour dot */
  swatch?: string;
  /** Moves together with the name */
  icon?: IconSvgElement;
}

interface SwapLabelProps {
  options: readonly SwapOption[];
  value: string;
}

/**
 * Shows one option and swaps to the next in place. Every option shares one grid cell, so the
 * width is always the longest name and the dock never shifts.
 */
export function SwapLabel({ options, value }: SwapLabelProps) {
  const [shown, setShown] = useState({ value, previous: '' });
  if (shown.value !== value) setShown({ value, previous: shown.value });

  const state = (id: string) =>
    id === value ? 'current' : id === shown.previous ? 'leaving' : undefined;

  return (
    <>
      {options.some((option) => option.swatch) && (
        <span className="swap swap-swatch" aria-hidden="true">
          {options.map(({ id, swatch }) => (
            <span key={id} className="dock-swatch" style={{ background: swatch }} data-state={state(id)} />
          ))}
        </span>
      )}
      {options.some((option) => option.icon) && (
        <span className="swap swap-name swap-icon" aria-hidden="true">
          {options.map(({ id, icon }) => (
            <span key={id} data-state={state(id)}>
              {icon && <Icon icon={icon} />}
            </span>
          ))}
        </span>
      )}
      <span className="swap swap-name" aria-hidden="true">
        {options.map(({ id, label }) => (
          <span key={id} data-state={state(id)}>
            {label}
          </span>
        ))}
      </span>
    </>
  );
}
