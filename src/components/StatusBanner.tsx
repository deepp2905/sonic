import { useState, type ReactNode } from 'react';
import type { IconSvgElement } from '@hugeicons/react';
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon';
import { play } from '../sound/engine';
import { Icon } from './Icon';

interface StatusBannerProps {
  kind: 'error' | 'waiting' | 'hint';
  icon: IconSvgElement;
  children: ReactNode;
  onDismiss?: () => void;
}

/** A short message at the top of the stage, on the same glass as the dock. Closed, it stays away until it is needed anew. */
export function StatusBanner({ kind, icon, children, onDismiss }: StatusBannerProps) {
  const [closed, setClosed] = useState(false);
  if (closed) return null;

  return (
    <div className={`status-banner tabular is-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon icon={icon} className="banner-icon" />
      <span>{children}</span>
      <button
        type="button"
        className="banner-dismiss pressable"
        onClick={() => {
          play('tick');
          setClosed(true);
          onDismiss?.();
        }}
        aria-label="Dismiss message"
      >
        <Icon icon={Cancel01Icon} />
      </button>
    </div>
  );
}
