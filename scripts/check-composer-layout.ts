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

// Keep the same focused element through portrait → landscape. Chromium has
// no software keyboard here, so vary the visual box, not just the window.
function checkKeyboardRotation(path: string, theme: string) {
  browser("close");
  browser("open", "about:blank");
  browser("set", "viewport", "390", "844");
  browser("open", new URL(path, url).href);
  browser("wait", "#composer-text");
  evaluate(
    `document.documentElement.classList.toggle('dark', ${String(theme === "dark")})`,
  );
  browser("fill", "#composer-text", "A long draft\n".repeat(32));
  for (const height of [400, 180, 56]) {
    if (height === 180) browser("set", "viewport", "874", "402");
    evaluate(`(async () => {
      const area = document.querySelector('#composer-text');
      const send = document.querySelector('.composer-action-primary');
      const top = 12;
      const height = ${String(height)};
      Object.defineProperties(visualViewport, {
        height: {configurable: true, value: height},
        offsetTop: {configurable: true, value: top},
      });
      visualViewport.dispatchEvent(new Event('resize'));
      await new Promise(requestAnimationFrame);
      if (document.activeElement !== area || send.disabled) throw new Error('Lost the active draft on rotation');
      if (area.scrollHeight <= area.clientHeight) throw new Error('Long draft no longer scrolls');
      for (const control of [area, send]) {
        const box = control.getBoundingClientRect();
        if (box.top < top || box.bottom > top + height || box.height < 36) throw new Error('Keyboard clips ' + control.className + ' at ' + height);
      }
      return true;
    })()`);
    reachable("#composer-text");
    reachable(".composer-action-primary");
  }
  evaluate(`(async () => {
    delete visualViewport.height;
    delete visualViewport.offsetTop;
    visualViewport.dispatchEvent(new Event('resize'));
    await new Promise(requestAnimationFrame);
    return true;
  })()`);
  reachable("#attach-image");
  reachable(".composer-action-primary");
  process.stdout.write(
    `PASS ${theme} ${path}: keyboard rotation and recovery\n`,
  );
}

try {
  for (const theme of ["light", "dark"]) {
    checkKeyboardRotation("/new", theme);
    checkKeyboardRotation("/sessions/release", theme);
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
      if (width === 390) browser("set", "device", "iPhone 12");
      else browser("set", "viewport", String(width), String(height));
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
      browser("click", "#skills-trigger");
      browser("wait", "#skills-results [data-skill-id]");
      evaluate(
        `document.querySelectorAll('#skills-results [data-skill-id]').forEach(option => option.click())`,
      );
      browser("press", "Escape");
      evaluate(`(() => {
        const chips = document.querySelector('#skill-chips');
        if (!chips.children.length || chips.hidden) throw new Error('Skills not selected');
        if (document.documentElement.scrollWidth > innerWidth) throw new Error('Chips overflow the page');
        if (innerHeight <= 500) {
          if (chips.getBoundingClientRect().height) throw new Error('Chips consume keyboard space');
        } else {
          if (chips.scrollWidth <= chips.clientWidth || chips.clientWidth <= 0) throw new Error('Chip strip does not overflow internally');
          const tops = new Set([...chips.children].map(c => c.getBoundingClientRect().top));
          if (tops.size !== 1) throw new Error('Chips wrap');
          chips.scrollLeft = chips.scrollWidth;
          if (!chips.scrollLeft) throw new Error('Chip strip cannot scroll');
          chips.scrollLeft = 0;
        }
      })()`);
      browser(
        "screenshot",
        resolve(output, `${theme}-${String(width)}-skills.png`),
      );
      if (width === 390) {
        // Tap the label, not the ×: the pseudo-element must extend its hit area.
        evaluate(`(() => {
          const chip = document.querySelector('.composer-skill-chip');
          const rect = chip.getBoundingClientRect();
          if (rect.left + rect.width / 2 >= chip.querySelector('button').getBoundingClientRect().left) throw new Error('Test must tap outside the remove button');
          if (!matchMedia('(pointer: coarse)').matches || chip.offsetHeight !== 36) throw new Error('Expected touch chips');
        })()`);
        browser("tap", ".composer-skill-chip:first-child");
        evaluate(`(() => {
          if (document.querySelector('#skill-chips').children.length !== document.querySelectorAll('#skills-results [data-skill-id]').length - 1) throw new Error('Touch on chip label did not remove skill');
        })()`);
      }
      if (compact) {
        evaluate(`(() => {
          document.documentElement.style.setProperty('--app-viewport-height', '180px');
          const capped = document.querySelector('#composer-text').getBoundingClientRect().height;
          if (Math.abs(capped - 0.35 * 180) > 1) throw new Error('Keyboard viewport cap ignored: ' + capped);
        })()`);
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
