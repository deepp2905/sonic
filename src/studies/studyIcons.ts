import type { IconSvgElement } from '@hugeicons/react';
import type { StudyId } from './studies';

/** Drawn like Hugeicons Stroke Rounded: 24px grid, artwork about 18px, round ends, no fills. Line weight comes from <Icon>. */
const line = (d: string): IconSvgElement => [
  [
    'path',
    { d, stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: '1.5', key: '0' },
  ],
];

/** [x, y] centers. The radius is under half the line weight, so each ring closes into a solid 2.75px dot. */
const dots = (centers: readonly (readonly [number, number])[]): IconSvgElement =>
  centers.map(
    ([cx, cy], i) =>
      ['circle', { cx, cy, r: 0.625, stroke: 'currentColor', strokeWidth: '1.5', key: String(i) }] as const
  );

export const STUDY_ICONS: Record<StudyId, IconSvgElement> = {
  corridor: line(
    'M18.37 6.57Q19.85 7.4 19.83 9.1L19.76 14.7Q19.74 16.4 18.28 17.27L13.46 20.13Q12 21 10.54 20.13L5.72 17.27Q4.26 16.4 4.24 14.7L4.17 9.1Q4.15 7.4 5.63 6.57L10.52 3.83Q12 3 13.48 3.83ZM19.47 7.62L13.47 11.08Q12 11.93 10.53 11.08L4.53 7.62M12 11.51L12 20.57'
  ),
  ribbon: line('M3 12C6 1.5 9 1.5 12 12C15 22.5 18 22.5 21 12'),
  sculpture: line(
    'M9.2 3.6C12.2 1.6 16 2.6 17 5.6C17.6 7.3 18.6 7.9 19.8 9.2C22 11.6 21.4 15.6 18.4 17C16.8 17.7 16 18.4 14.8 19.6C12.4 21.9 8.4 21.4 7 18.4C6.3 16.9 5.4 16.2 4.2 15C1.9 12.6 2.6 8.8 5.6 7.4C7.2 6.6 7.6 4.7 9.2 3.6Z'
  ),
  shutter: line('M8 4.5H18M3 9.5H15M8 14.5H21M5 19.5H15'),
  membrane: dots([
    [4.5, 9.5],
    [4.5, 14.5],
    [4.5, 19.5],
    [9.5, 4.5],
    [9.5, 9.5],
    [9.5, 14.5],
    [9.5, 19.5],
    [14.5, 14.5],
    [14.5, 19.5],
    [19.5, 9.5],
    [19.5, 14.5],
    [19.5, 19.5],
  ]),
  cylinder: line(
    'M19 6C19 7.66 15.87 9 12 9C8.13 9 5 7.66 5 6C5 4.34 8.13 3 12 3C15.87 3 19 4.34 19 6ZM5 6V18C5 19.66 8.13 21 12 21C15.87 21 19 19.66 19 18V6'
  ),
  horizon: line('M3.5 13.75V20M7.75 8.25V20M12 3.5V20M16.25 8.25V20M20.5 13.75V20'),
};
