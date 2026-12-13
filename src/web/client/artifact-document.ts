// Only the parent fetches assets. The frame and the downloaded document get
// the same inline copies, with no dependency on a server or a parent API.
const assets = new Map<string, Promise<string>>();

async function load(file: string): Promise<string> {
  const response = await fetch(`/static/artifacts/${file}`, {
    mode: "same-origin",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  const style = file.endsWith(".css");
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !type.includes(style ? "text/css" : "javascript"))
    throw new Error(`Could not load ${file}`);
  const text = await response.text();
  if (!text || /<\/script|<!--|<\/style/i.test(text))
    throw new Error(`Invalid artifact asset: ${file}`);
  return style ? `<style>${text}</style>` : `<script>${text}\n</script>`;
}

function asset(file: string): Promise<string> {
  const cached = assets.get(file);
  if (cached) return cached;
  const pending = load(file).catch((error: unknown) => {
    assets.delete(file);
    throw error;
  });
  assets.set(file, pending);
  return pending;
}

const policy = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'`;

// Measure the flow, not the root scrollHeight (which includes the viewport).
// A height-only frame resize can resize vh content in turn; don't echo it.
const bootstrap = `(() => {
  if (window.Chart && getComputedStyle(document.documentElement).colorScheme === 'dark') {
    Chart.defaults.color = '#beb9ae';
    Chart.defaults.scale.grid.color = '#3f3d37';
  }
  const error = document.createElement('pre');
  error.setAttribute('role', 'alert');
  function showError(message) {
    error.textContent = message;
    document.body.append(error);
  }
  addEventListener('error', event => showError(event.message));
  addEventListener('unhandledrejection', event => showError(event.reason));
  if (parent === window) return;
  const measure = () => Math.ceil(document.body.getBoundingClientRect().height);
  let width, last;
  addEventListener('resize', () => {
    if (width === innerWidth) last = measure();
  });
  const observer = new ResizeObserver(() => {
    width = innerWidth;
    const height = measure();
    if (height === last) return;
    last = height;
    parent.postMessage({type: 'web-pi:artifact-height', height}, '*');
  });
  addEventListener('DOMContentLoaded', () => observer.observe(document.body, {box: 'border-box'}));
})();`;

/** A complete document for sandbox="allow-scripts" srcdoc or download only. */
export async function artifactDocument(
  source: string,
  dark: boolean,
): Promise<string> {
  // Literal references also cover window.Chart, bracket notation and handlers.
  // Versioned URLs keep the service worker's on-demand static cache current.
  const math = /\bkatex\b/.test(source);
  const [css, ...libraries] = await Promise.all([
    math ? asset("katex-0.19.1.css") : "",
    /\bChart\b/.test(source) && asset("chart-4.6.3.js"),
    /\bd3\b/.test(source) && asset("d3-7.9.2.js"),
    math && asset("katex-0.19.1.js"),
  ]);
  return `<!doctype html>
<html><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>web-pi artifact</title>
<style>
:root { color-scheme: ${dark ? "dark" : "light"}; background: light-dark(#faf9f6, #262522);
  color: light-dark(#22211e, #eae7e0); accent-color: light-dark(#2558a8, #8bb5f2);
  font: 14px/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
body { display: flow-root; margin: 0; padding: 12px; }
:where(img, svg, canvas, input, select, textarea) { max-width: 100%; }
:where(input, select, textarea, button) { box-sizing: border-box; font: inherit; }
pre[role=alert] { white-space: pre-wrap; color: light-dark(#b91c1c, #fb8a8a); }
</style>
${css}
${libraries.filter(Boolean).join("\n")}
<script>${bootstrap}</script>
</head><body>
${source}
</body></html>`;
}
