import { escapeHtml } from "./html.ts";

// Consume a whole URL (even a rejected one) before considering any file
// paths. A single scan keeps large logs with many links linear.
const URL_PATTERN = /https?:\/\/[^\s<>"`]+/gi;
const FILE_PATTERN =
  /(?<![A-Za-z0-9_:@.~-])\/(?:tmp|var|private|home|Users|opt|etc|usr|srv|mnt|Volumes|workspace|app|root|data|projects|repo|agent)\/[A-Za-z0-9._~+@%/-]*[A-Za-z0-9._~+-]/;
const URL_OR_FILE = new RegExp(
  `${URL_PATTERN.source}|${FILE_PATTERN.source}`,
  "gi",
);

/** Absolute HTTP(S) only; credentials in tool output must not become links. */
export function isSafeHttpUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value) || /[\s\p{Cc}<>]/u.test(value)) return false;
  try {
    const parsed = new URL(value);
    return !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function trimPunctuation(raw: string): string {
  let parens = 0;
  let brackets = 0;
  for (const ch of raw) {
    if (ch === "(") parens++;
    if (ch === ")") parens--;
    if (ch === "[") brackets++;
    if (ch === "]") brackets--;
  }
  let end = raw.length;
  while (end) {
    const ch = raw.charAt(end - 1);
    if (ch === ")" && parens < 0) parens++;
    else if (ch === "]" && brackets < 0) brackets++;
    else if (!".,;:!?'".includes(ch)) break;
    end--;
  }
  return raw.slice(0, end);
}

/** Escaped tool output, optionally with absolute paths for the file panel. */
export function linkifyPlainText(
  text: string,
  options: { filePaths?: boolean } = {},
): string {
  let out = "";
  let cursor = 0;
  for (const hit of text.matchAll(
    options.filePaths ? URL_OR_FILE : URL_PATTERN,
  )) {
    const value = trimPunctuation(hit[0]);
    const file = value.startsWith("/");
    if (!file && !isSafeHttpUrl(value)) continue;
    out += escapeHtml(text.slice(cursor, hit.index));
    const escaped = escapeHtml(value);
    out += file
      ? `<button type="button" class="tool-inline-file" data-file-path="${escaped}" title="Open ${escaped} in file panel">${escaped}</button>`
      : `<a class="tool-inline-url" href="${escaped}" target="_blank" rel="noopener noreferrer">${escaped}</a>`;
    cursor = hit.index + value.length;
  }
  return out + escapeHtml(text.slice(cursor));
}
