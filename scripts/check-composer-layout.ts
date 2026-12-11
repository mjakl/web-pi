import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { agentBrowser, fixtureUrl } from "./agent-browser.ts";

// Opt-in Chromium layout check against the isolated, fictional screenshot fixture.
// Start `just screenshots`, then pass its ephemeral loopback URL here.
const url = fixtureUrl();
const output = resolve(process.argv[3] ?? "dist/composer-layout");
mkdirSync(output, { recursive: true });
const { browser, evaluate, reachable } = agentBrowser("composer-layout");
function measure() {
  return Number(
    evaluate(
      "document.querySelector('#composer-text').getBoundingClientRect().height",
    ),
  );
}

try {
  for (const theme of ["light", "dark"]) {
    for (const [width, height] of [
      [390, 844],
      [640, 844],
      [641, 844],
      [667, 375],
      [844, 390],
      [932, 430],
      [1440, 1000],
    ] as const) {
      browser("close");
      browser("open", "about:blank");
      browser("set", "viewport", String(width), String(height));
      browser("open", new URL("/sessions/release", url).href);
      browser("wait", "#composer-text");
      browser(
        "wait",
        "--fn",
        "!document.querySelector('.sidebar-mobile-pending')",
      );
      browser("snapshot", "-i");
      evaluate(
        `document.documentElement.classList.toggle('dark', ${String(theme === "dark")})`,
      );
      evaluate("document.fonts.ready.then(() => true)");
      const empty = measure();
      const compact = width <= 640 || height <= 500;
      const cap = Math.min(200, 0.35 * height);
      if (compact ? empty >= 40 : empty < 70) {
        throw new Error(
          `${theme} ${String(width)}px: empty composer is not ${compact ? "compact" : "desktop-sized"} (${String(empty)}px)`,
        );
      }
      evaluate(`(() => {
        if (!document.querySelector('[data-action="send"]').disabled) throw new Error('Empty composer send must be disabled');
        return true;
      })()`);
      browser(
        "screenshot",
        resolve(output, `${theme}-${String(width)}-empty.png`),
      );

      browser("fill", "#composer-text", "A line\nB line\nC line\nD line");
      const growing = measure();
      if (!(growing > empty + 2 && growing < cap - 1)) {
        throw new Error(
          `${theme} ${String(width)}px: textarea did not grow between empty and cap (${String(empty)} → ${String(growing)}px)`,
        );
      }
      browser(
        "fill",
        "#composer-text",
        Array.from({ length: 32 }, (_, i) => `Line ${String(i + 1)}`).join(
          "\n",
        ),
      );
      const capped = measure();
      if (Math.abs(capped - cap) > 1) {
        throw new Error(
          `${theme} ${String(width)}px: textarea did not cap at ${String(cap)}px (got ${String(capped)}px)`,
        );
      }
      evaluate(`(() => {
        const text = document.querySelector('#composer-text');
        const surface = document.querySelector('.composer-surface');
        const bounds = text.getBoundingClientRect();
        const owner = surface.getBoundingClientRect();
        if (text.scrollHeight <= text.clientHeight + 10) throw new Error('Long draft does not overflow inside textarea');
        text.scrollTop = text.scrollHeight;
        if (text.scrollTop <= 0) throw new Error('Long draft cannot scroll inside textarea');
        if (bounds.left < owner.left || bounds.right > owner.right) throw new Error('Textarea escapes composer surface');
        if (document.documentElement.scrollWidth > innerWidth) throw new Error('Page overflows horizontally');
        if (document.querySelector('[data-action="send"]').disabled) throw new Error('Draft send is disabled');
        return true;
      })()`);
      for (const selector of [
        "#composer-text",
        "#attach-image",
        "#model-trigger",
        '[data-action="send"]',
      ]) {
        reachable(selector);
      }
      browser(
        "screenshot",
        resolve(output, `${theme}-${String(width)}-full.png`),
      );
      browser("focus", "#attach-image");
      evaluate(`(() => {
        if (document.activeElement?.id !== 'attach-image') throw new Error('Attachment control cannot receive focus');
        return true;
      })()`);
      browser("click", "#model-trigger");
      browser("wait", "#model-menu:popover-open");
      browser("press", "Escape");
      evaluate(`(() => {
        if (getComputedStyle(document.querySelector('#composer-controls-trigger')).display !== 'none') throw new Error('Empty session controls visible while idle');
      })()`);
      if (compact) {
        evaluate(
          "document.documentElement.style.setProperty('--app-viewport-height', '180px')",
        );
        if (Math.abs(measure() - 0.35 * 180) > 1)
          throw new Error("Keyboard viewport cap ignored");
        if (height <= 500) {
          evaluate(`(() => {
            const surface = document.querySelector('.composer-surface').getBoundingClientRect();
            if (surface.top < 0 || surface.bottom >= 180) throw new Error('Keyboard viewport clips the composer or its bottom inset');
            const list = document.querySelector('.session-list').getBoundingClientRect();
            const explorer = document.querySelector('#explorer-section').getBoundingClientRect();
            if (list.height <= 0 || list.bottom > explorer.top) throw new Error('Keyboard viewport hides the session list or overlaps the explorer');
          })()`);
        }
        evaluate(
          "document.documentElement.style.removeProperty('--app-viewport-height')",
        );
      }
      process.stdout.write(
        `PASS ${theme} ${String(width)}x${String(height)}: ${String(empty)} → ${String(growing)} → ${String(capped)}px; internal scroll and actions reachable\n`,
      );
    }
  }
} finally {
  browser("close");
}
