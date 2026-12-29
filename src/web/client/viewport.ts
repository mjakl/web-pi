import { useVisualViewport } from "@core/composer";

// The phone keyboard. When it opens, the layout viewport stays the height of
// the screen and the page is simply covered; `--app-viewport-height` pins the
// app to what is still visible, so the composer sits above the keyboard
// instead of under it. Everything is rAF-coalesced because WebKit fires
// `resize` before `visualViewport.height` has settled.

const HEIGHT = "--app-viewport-height";
const TOP = "--app-viewport-top";
const SAFE_AREA = "--app-safe-area-bottom";

/** A field the keyboard types into: its keys are not the page's shortcuts. */
export function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement)
  );
}

export function setUpViewport(): void {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement;
  let scheduled = false;
  let pinned = false;

  const update = (): void => {
    const focusedEditable = isTextEntry(document.activeElement);
    // WebKit can report an empty box partway through rotation.
    if (focusedEditable && viewport.height <= 0) return;
    const use = useVisualViewport({
      focusedEditable,
      scale: viewport.scale,
      layoutHeight: root.clientHeight,
      viewportHeight: viewport.height,
    });
    root.classList.toggle("is-keyboard-pinned", use);
    if (use) {
      root.style.setProperty(HEIGHT, `${String(viewport.height)}px`);
      // Safari can pan the visual viewport within the layout viewport even
      // after the document is back at scrollY=0. Follow that separate offset.
      root.style.setProperty(
        TOP,
        `${String(Math.max(0, viewport.offsetTop))}px`,
      );
      // The keyboard already covers the inset; adding it would leave a gap.
      root.style.setProperty(SAFE_AREA, "0px");
    } else {
      root.style.removeProperty(HEIGHT);
      root.style.removeProperty(TOP);
      root.style.removeProperty(SAFE_AREA);
    }
    // iOS can scroll the document again on rotation without changing focus.
    if (
      (use !== pinned || (use && window.scrollY !== 0)) &&
      Math.abs(viewport.scale - 1) < 0.01
    )
      scrollTo(0, 0);
    pinned = use;
  };

  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      update();
    });
  };

  // Rotation can finish *after* the last resize frame. Take one trailing
  // measurement, reading the current focus and scale, never a captured pin.
  let settled: number | undefined;
  const resize = (): void => {
    schedule();
    window.clearTimeout(settled);
    if (pinned || isTextEntry(document.activeElement))
      settled = window.setTimeout(schedule, 500);
  };
  viewport.addEventListener("resize", resize);
  viewport.addEventListener("scroll", schedule);
  addEventListener("resize", resize);
  addEventListener("orientationchange", resize);
  for (const event of ["scroll", "focusin", "focusout", "pageshow"] as const) {
    addEventListener(event, schedule);
  }
  // Removing a focused field need not emit blur. Reconcile the keyboard pin
  // when history brings in a new page, without reinstalling viewport hooks.
  document.addEventListener("htmx:after:process", (event) => {
    if (event.target instanceof Element && event.target.matches("body, main"))
      schedule();
  });
  update();
}
