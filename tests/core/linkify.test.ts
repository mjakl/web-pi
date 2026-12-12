import { describe, expect, it } from "vitest";
import { isSafeHttpUrl, linkifyPlainText } from "@core/linkify";

describe("linkifyPlainText", () => {
  it("escapes untrusted HTML while linkifying http(s) URLs", () => {
    const html = linkifyPlainText(
      "See <script>alert(1)</script> at https://example.com/docs?a=1&b=2.",
    );
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain(
      '<a class="tool-inline-url" href="https://example.com/docs?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">https://example.com/docs?a=1&amp;b=2</a>.',
    );
  });

  it("ignores unsafe schemes like javascript: and data:", () => {
    const html = linkifyPlainText(
      "Try javascript:alert(1) or data:text/html,hi",
    );
    expect(html).not.toContain("<a ");
    expect(html).toContain("javascript:alert(1)");
  });

  it("linkifies absolute file paths only when filePaths is enabled", () => {
    const plain = linkifyPlainText("Saved /tmp/pi-out/report.md for review");
    expect(plain).not.toContain("data-file-path");

    const linked = linkifyPlainText(
      "Saved /tmp/pi-out/report.md and https://example.com/path/to/page.html",
      { filePaths: true },
    );
    expect(linked).toContain(
      '<button type="button" class="tool-inline-file" data-file-path="/tmp/pi-out/report.md" title="Open /tmp/pi-out/report.md in file panel">/tmp/pi-out/report.md</button>',
    );
    // The URL path must stay part of the anchor, not become a separate file button.
    expect(linked).toContain(
      '<a class="tool-inline-url" href="https://example.com/path/to/page.html"',
    );
    expect(linked).not.toContain('data-file-path="/path/to/page.html"');
  });

  it("does not link the absolute-looking suffix of a home-relative path", () => {
    expect(linkifyPlainText("~/tmp/foo", { filePaths: true })).toBe(
      "~/tmp/foo",
    );
  });

  it("preserves balanced parentheses inside Wikipedia-style URLs", () => {
    const html = linkifyPlainText(
      "(see https://en.wikipedia.org/wiki/Type_(biology))",
    );
    expect(html).toContain(
      'href="https://en.wikipedia.org/wiki/Type_(biology)"',
    );
    expect(html.endsWith("</a>)")).toBe(true);
  });

  it("validates safe HTTP(S) URLs without embedded credentials", () => {
    expect(isSafeHttpUrl("https://example.com/docs")).toBe(true);
    expect(isSafeHttpUrl("http://localhost:30143/path")).toBe(true);
    expect(isSafeHttpUrl("https://user:pass@example.com/")).toBe(false);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("file:///etc/passwd")).toBe(false);
  });
});

it("validates trimmed raw links and never reinterprets a rejected URL as a file", () => {
  const text =
    "https://user:p'ass@example.com/tmp/a, http://bad:port/tmp/b https://...";
  expect(linkifyPlainText(text, { filePaths: true })).toBe(
    text.replace("'", "&#39;"),
  );
  expect(
    linkifyPlainText("[http://[::1]:30143/tmp/log].", { filePaths: true }),
  ).toContain('href="http://[::1]:30143/tmp/log"');
});

it("handles dense logs and long punctuation tails", () => {
  const tail = ")".repeat(30_000);
  const html = linkifyPlainText(
    `${"/tmp/a https://example.com/tmp/a ".repeat(2000)}https://example.com${tail}`,
    { filePaths: true },
  );
  expect(html.match(/<button /g)).toHaveLength(2000);
  expect(html.match(/<a /g)).toHaveLength(2001);
  expect(html.endsWith(`</a>${tail}`)).toBe(true);
});
