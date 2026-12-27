/** Widens a vertical FOV on stages narrower than minAspect so the sides are not cropped. */
export function fitVerticalFov(baseDeg: number, aspect: number, minAspect: number): number {
  if (aspect >= minAspect) return baseDeg;
  const halfTan = Math.tan((baseDeg * Math.PI) / 360) * (minAspect / aspect);
  return (Math.atan(halfTan) * 360) / Math.PI;
}

/**
 * Runs onChange when the element is resized or the pixel ratio changes. Moving the window to
 * another display changes only the ratio, which ResizeObserver does not report.
 */
export function observeStageSize(el: Element, onChange: () => void): () => void {
  const ro = new ResizeObserver(onChange);
  ro.observe(el);

  let ratioQuery: MediaQueryList;
  const watchRatio = () => {
    ratioQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    ratioQuery.addEventListener('change', onRatioChange, { once: true });
  };
  const onRatioChange = () => {
    onChange();
    watchRatio();
  };
  watchRatio();

  return () => {
    ro.disconnect();
    ratioQuery.removeEventListener('change', onRatioChange);
  };
}
