import type { WebSettings } from "@core/web-settings";
import type { StaticAssets } from "@web/assets";
import { ICONS, LATIN_FONTS, THEME_COLOUR } from "@web/pwa";
import { raw } from "hono/html";
import type { PropsWithChildren } from "hono/jsx";

export const HTMX_SRC = "/static/vendor/htmx.min-4.0.2-web-pi.1.js";
export const HTMX_SSE_SRC = "/static/vendor/hx-sse.min-4.0.2.js";

/** What every page configures htmx with; the browser tests load the same. */
export const HTMX_CONFIG = {
  extensions: "sse",
  // Keep streams connected in hidden tabs. Compaction and package actions
  // also retain v2's unlimited request time rather than v4's 60 seconds.
  sse: { pauseOnBackground: false, reconnectDelay: 100 },
  defaultTimeout: 0,
  // Disclosure choices belong to the reader, including while a tool changes.
  morphIgnore: ["data-htmx-powered", "open"],
};

// The shared preference is rendered before paint; auto resolves on this device.
const THEME_SCRIPT = `var t=document.documentElement.dataset.theme;if(t==="dark"||(t==="auto"&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.classList.add("dark");`;

/** The document around a full page load; htmx requests get the fragment. */
export function HtmlLayout({
  assets,
  settings,
  sessionLinkOrigins,
  children,
}: PropsWithChildren<{
  assets: StaticAssets;
  settings: WebSettings;
  sessionLinkOrigins?: readonly string[];
}>) {
  return (
    // `translate=no` on both elements: a page translation would rewrite the
    // transcript under the reader.
    <html
      lang="en"
      translate="no"
      class="notranslate"
      data-session-link-origins={sessionLinkOrigins?.join(",")}
      data-theme={settings.theme}
      data-sound={String(settings.sound)}
    >
      <head>
        <meta charset="UTF-8" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"
        />
        <meta name="google" content="notranslate" />
        <meta name="htmx-config" content={JSON.stringify(HTMX_CONFIG)} />
        {/* The real one is "<folder> - web-pi", set by the shell module from
            the folder on the page: only the browser knows which page won. */}
        <title>web-pi</title>
        <meta
          name="theme-color"
          media="(prefers-color-scheme: light)"
          content="#faf9f6"
        />
        <meta
          name="theme-color"
          media="(prefers-color-scheme: dark)"
          content={THEME_COLOUR}
        />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta
          name="apple-mobile-web-app-status-bar-style"
          content="black-translucent"
        />
        <meta name="apple-mobile-web-app-title" content="web-pi" />
        <meta name="format-detection" content="telephone=no" />
        <link rel="manifest" href="/manifest.webmanifest" />
        <link
          rel="icon"
          href={ICONS.faviconLight}
          media="(prefers-color-scheme: light)"
          sizes="64x64"
          type="image/png"
        />
        <link
          rel="icon"
          href={ICONS.faviconDark}
          media="(prefers-color-scheme: dark)"
          sizes="64x64"
          type="image/png"
        />
        <link rel="apple-touch-icon" href={ICONS.apple} sizes="180x180" />
        <script>{raw(THEME_SCRIPT)}</script>
        {LATIN_FONTS.map((href) => (
          <link
            rel="preload"
            as="font"
            type="font/woff2"
            href={href}
            crossorigin="anonymous"
          />
        ))}
        <link rel="stylesheet" href={assets.css} />
        {/* Core must see readyState=loading, so initialization waits for the
            deferred SSE extension and module client at DOMContentLoaded. */}
        <script src={HTMX_SRC}></script>
        <script src={HTMX_SSE_SRC} defer></script>
        <script type="module" src={assets.js}></script>
      </head>
      <body
        {...{
          "hx-status:4xx:inherited": "swap:none",
          "hx-status:5xx:inherited": "swap:none",
        }}
        translate="no"
        class="notranslate"
        // The service worker is registered with this build's asset hash, so a
        // new build replaces the worker and its cache instead of being served
        // stale assets from the old one.
        data-sw-src={`/sw.js?v=${assets.js.split("=").at(-1) ?? "dev"}`}
      >
        {children}
      </body>
    </html>
  );
}
