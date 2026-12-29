import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { agentBrowser, fixtureUrl } from "./agent-browser.ts";

// Like settings-scroll, this exercises the real app against fictional state.
const url = fixtureUrl();
const output = resolve(process.argv[3] ?? "dist/style-scale");
mkdirSync(output, { recursive: true });
const { browser, evaluate, reachable } = agentBrowser("style-scale");
function settle() {
  evaluate(
    "Promise.all(document.getAnimations().map(a => a.finished.catch(() => {}))).then(() => document.fonts.ready).then(() => true)",
  );
}
function capture(name: string) {
  settle();
  evaluate(`(() => {
    if (document.documentElement.scrollWidth > innerWidth) throw new Error('Page overflows horizontally');
    return true;
  })()`);
  browser("screenshot", resolve(output, `${name}.png`));
  process.stdout.write(`PASS ${name}\n`);
}
function open(path: string, theme: string, width: number, height = 844) {
  // Each surface starts independently, without drafts, panel state or streams
  // from an earlier capture. Resize checks within a surface reuse its page.
  browser("close");
  browser("open", "about:blank");
  browser("set", "viewport", String(width), String(height));
  browser("open", new URL(path, url).href);
  // Saved subagent sessions render the shell without an editable composer.
  browser("wait", ".shell-main");
  browser("wait", "--fn", "!document.querySelector('.sidebar-mobile-pending')");
  evaluate(
    `document.documentElement.classList.toggle('dark', ${String(theme === "dark")})`,
  );
  settle();
}

// Exercise the same completed process in its transcript note and /ps row.
function checkProcessHeader(owner: string) {
  const selector = `${owner} .note-header:has(> .tool-badge.is-ok)`;
  browser("wait", selector);
  settle();
  evaluate(`(() => {
    const header = document.querySelector(${JSON.stringify(selector)});
    const title = header.querySelector('.note-type');
    const runtime = header.querySelector('.tool-meta');
    const chevron = header.querySelector('.card-chevron');
    const range = document.createRange();
    const lines = element => {
      range.selectNodeContents(element);
      return range.getClientRects().length;
    };
    const right = header.getBoundingClientRect().right - parseFloat(getComputedStyle(header).paddingRight);
    const metadata = header.querySelectorAll('.tool-meta, .tool-badge, .note-time');
    for (const [name, duration] of [
      ['Build', runtime.textContent],
      ['Check current production version and deployment target', '2s'],
      ['Run release checks and summarize the results for review', '5m 16s'],
    ]) {
      title.textContent = name;
      runtime.textContent = duration;
      for (const item of metadata) {
        if (lines(item) !== 1 || item.scrollWidth > item.clientWidth) throw new Error('Process metadata wraps or clips: ' + item.textContent);
      }
      if (name === 'Build' && lines(title) !== 1) throw new Error('Short process name wrapped');
      if (innerWidth <= 440 && name !== 'Build' && lines(title) < 2) throw new Error('Long process name did not wrap');
      if (header.scrollWidth > header.clientWidth || Math.abs(chevron.getBoundingClientRect().right - right) > 1) throw new Error('Process header overflows or loses trailing alignment: ' + name);
    }
    header.scrollIntoView({block: 'center'});
    return true;
  })()`);
}

try {
  for (const theme of ["light", "dark"]) {
    for (const width of [390, 1440]) {
      open("/sessions/release", theme, width, width === 1440 ? 1000 : 844);
      browser("focus", "#composer-text");
      reachable("#composer-text");
      evaluate(`(() => {
        if (!document.querySelector('[data-action="send"]').disabled) throw new Error('Empty composer send must be disabled');
        if (matchMedia("(max-width: 640px), (pointer: coarse) and (max-height: 500px)").matches && getComputedStyle(document.querySelector('#composer-text')).fontSize !== '16px') throw new Error('Mobile input must remain 16px');
        return true;
      })()`);
      if (width === 390) {
        evaluate(`(() => {
          for (const selector of ['.user-message-copy button', '.message-rewind', '.history-actions .message-copy', '[data-history-action="branch"]', '.history-actions > .history-action']) {
            const button = document.querySelector(selector);
            const rect = button.getBoundingClientRect();
            if (rect.height < 44 || rect.width < 44) throw new Error('Small history target: ' + selector);
            for (const y of [rect.top + 2, rect.bottom - 2]) {
              if (!button.contains(document.elementFromPoint(rect.left + rect.width / 2, y))) throw new Error('Covered history target: ' + selector);
            }
          }
          return true;
        })()`);
      }
      capture(`${theme}-${String(width)}-conversation`);
      browser("click", "#model-trigger");
      browser("wait", "#model-menu:popover-open");
      reachable("#model-menu");
      capture(`${theme}-${String(width)}-model-menu`);
      browser("press", "Escape");
    }
    // Compact toolbar and structural panel boundaries, including the old edges.
    open("/sessions/release", theme, 1440, 1000);
    browser("click", "#explorer-changes-toggle");
    browser("wait", '[data-file-path$="/src/release.ts"]');
    browser("click", '[data-file-path$="/src/release.ts"]');
    browser("wait", ".file-viewer-toolbar");
    for (const width of [320, 380, 381, 480, 481, 640, 641, 959, 960, 1440]) {
      browser("set", "viewport", String(width), "844");
      settle();
      reachable(".file-viewer-mode-button");
      reachable('[aria-label="Download file"]');
      capture(`${theme}-${String(width)}-file-panel`);
    }
    browser("click", ".right-panel-container [aria-label='Hide file panel']");
    for (const width of [320, 480, 481, 520, 521, 640, 641]) {
      open("/sessions/scale", theme, width);
      browser("wait", ".compaction-header");
      browser("scrollintoview", ".compaction-header");
      reachable(".compaction-header");
      capture(`${theme}-${String(width)}-compaction`);
    }
    open("/sessions/release", theme, 390);
    browser("click", "#sidebar-toggle");
    settle();
    browser("click", '[aria-label="Session actions for Release checklist"]');
    browser("wait", "#row-menu-release:popover-open");
    reachable("#row-menu-release button");
    capture(`${theme}-390-sidebar-menu`);
    browser("press", "Escape");
    evaluate(`(() => {
      if (!document.elementFromPoint(380, 400)?.classList.contains('sidebar-overlay-backdrop')) throw new Error('Sidebar backdrop is not reachable');
      return true;
    })()`);
    browser("mouse", "move", "380", "400");
    browser("mouse", "down");
    browser("mouse", "up");
    settle();
    browser("click", "#mobile-toolbar-more");
    settle();
    reachable("#mobile-toolbar-more");
    capture(`${theme}-390-toolbar`);
    // The optional integrations fixture includes process history in both
    // modes, but only offers the dialog when integrations are enabled.
    if (
      evaluate("!!document.querySelector('#row-processes')").trim() === "true"
    ) {
      for (const width of [320, 440, 1440]) {
        open("/sessions/processes", theme, width);
        browser("click", ".process-details > summary");
        checkProcessHeader(".transcript-note");
        capture(`${theme}-${String(width)}-process-note`);
        const opened = evaluate(`(() => {
          const button = document.querySelector('#processes-open');
          button?.click();
          return !!button;
        })()`);
        if (opened.trim() === "true") {
          checkProcessHeader(".process-list");
          capture(`${theme}-${String(width)}-process-dialog`);
        }
      }
    }
    // The moved directory picker must leave Custom path reachable even when
    // its session-derived menu is long. The fixture has only one repository;
    // repeat that rendered group to exercise overflow, not a second menu view.
    for (const [width, height] of [
      [1440, 1000],
      [390, 844],
      [320, 320],
    ] as const) {
      open("/new", theme, width, height);
      browser("focus", "#project-select");
      reachable("#project-select");
      evaluate(`(() => {
        if (document.querySelector('#sidebar #project-select')) throw new Error('Directory picker still in sidebar');
        if (!document.querySelector('[data-action="send"]').disabled) throw new Error('Empty new session must not send');
        return true;
      })()`);
      browser("click", "#project-select");
      browser("wait", ".project-folder-group");
      evaluate(`(() => {
        const list = document.querySelector('.sidebar-project-list');
        const group = list.querySelector('.project-folder-group');
        for (let i = 0; i < 25; i++) {
          const copy = group.cloneNode(true);
          copy.querySelector('.project-folder-label').textContent = 'A-long-working-directory-name-' + i;
          list.append(copy);
        }
        const filter = document.createElement('div');
        filter.className = 'menu-filter-row';
        filter.innerHTML = '<input class="menu-filter" placeholder="Filter projects…">';
        list.before(filter);
        return true;
      })()`);
      settle();
      reachable("#sidebar-project-menu");
      reachable('[hx-get="/workspaces/picker"]');
      browser("focus", '[hx-get="/workspaces/picker"]');
      capture(`${theme}-${String(width)}-directory-menu`);
    }
    open("/sessions/tools", theme, 1440, 1000);
    browser("click", ".process-details > summary");
    browser("click", ".subagent-card > summary");
    browser("wait", ".subagent-body");
    settle();
    capture(`${theme}-1440-subagent`);
  }
  // One fictional turn exercises the SSE-rendered transcript and composer.
  open("/sessions/scale", "dark", 390);
  browser("fill", "#composer-text", "Style scale streaming check.");
  browser("click", '[data-action="send"]');
  browser("wait", "--text", "You said: Style scale streaming check.");
  browser(
    "wait",
    "--fn",
    "document.querySelector('[data-action=send]').disabled",
  );
  capture("dark-390-streamed");
} finally {
  browser("close");
}
