/** Lifecycle for the existing interactive Canvas2D 3D projections.
 * This does not claim they are WebGL scenes. It stops unnecessary frames
 * when hidden, and observes the actual scoped theme, not document defaults.
 */
function hexRgb(value: string, fallback: string): string {
  const match = /^#([a-f0-9]{6})$/i.exec(value.trim());
  if (!match) return fallback;
  const hex = match[1]!;
  return [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4, 6)]
    .map((part) => parseInt(part, 16))
    .join(",");
}

export function readSceneColors(element: HTMLElement) {
  const style = getComputedStyle(element);
  return {
    foreground: hexRgb(style.getPropertyValue("--cd-text"), "233,233,231"),
    background: hexRgb(style.getPropertyValue("--cd-bg"), "11,11,12"),
  };
}

export function observeSceneTheme(element: HTMLElement, update: () => void) {
  const root = element.closest("[data-shell]") ?? document.documentElement;
  const observer = new MutationObserver(update);
  observer.observe(root, {
    attributes: true,
    attributeFilter: ["data-theme", "data-opaque", "class"],
  });
  return () => observer.disconnect();
}

export function startVisibleSceneLoop(
  canvas: HTMLCanvasElement,
  draw: FrameRequestCallback,
  onRestore?: () => void,
) {
  let frame = 0;
  let disposed = false;
  let visible = true;
  let contextLost = false;
  let lastDraw = 0;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const canRender = () =>
    !disposed && visible && !document.hidden && !contextLost;
  const schedule = () => {
    if (!frame && canRender()) frame = requestAnimationFrame(tick);
  };
  function tick(now: number) {
    frame = 0;
    if (!canRender()) return;
    // Reduced-motion graph remains interactive but avoids a 60Hz animation loop.
    if (!motion.matches || now - lastDraw >= 125) {
      lastDraw = now;
      draw(now);
    }
    schedule();
  }
  const sync = () => {
    if (!canRender() && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    schedule();
  };
  const observer =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver((entries) => {
          visible = entries.some((entry) => entry.isIntersecting);
          sync();
        });
  observer?.observe(canvas);
  const lost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    sync();
  };
  const restored = () => {
    contextLost = false;
    onRestore?.();
    sync();
  };
  canvas.addEventListener("contextlost", lost);
  canvas.addEventListener("contextrestored", restored);
  document.addEventListener("visibilitychange", sync);
  schedule();
  return () => {
    disposed = true;
    if (frame) cancelAnimationFrame(frame);
    observer?.disconnect();
    canvas.removeEventListener("contextlost", lost);
    canvas.removeEventListener("contextrestored", restored);
    document.removeEventListener("visibilitychange", sync);
  };
}
