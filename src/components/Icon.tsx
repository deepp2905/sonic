import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';

interface IconProps {
  icon: IconSvgElement;
  size?: number;
  className?: string;
}

/** Hugeicons Stroke Rounded at the app's line weight. Always decorative: name the button instead. */
export function Icon({ icon, size = 16, className }: IconProps) {
  return <HugeiconsIcon icon={icon} size={size} strokeWidth={1.5} className={className} aria-hidden="true" />;
}
