import { DEFAULT_WARN_TOKENS } from "@core/context-usage";
import { isAbsolutePath, samePath } from "@core/path-access";

export const DEFAULT_SYSTEM_PROMPT_ADDITION =
  "The interface renders Markdown with tables, task lists, links and fenced code. Ordinary Markdown does not typeset math; use plain text or code. For read-only interactive visuals, an html-ui fenced block can contain a self-contained HTML/CSS/JS fragment. Local globals: Chart.js (Chart), D3.js (d3), KaTeX (katex). Use no external resources. Interactions are not reported to the model.";

export type DirectoryFavorites = [string | null, string | null];

function isFavoritePath(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === "string" &&
      !value.includes("\0") &&
      isAbsolutePath(value))
  );
}

export type WebSettings = {
  directoryFavorites: DirectoryFavorites;
  warnTokens: number;
  theme: "light" | "dark" | "auto";
  sound: boolean;
  /** Null follows the built-in default; an empty string disables the addition. */
  systemPromptAddition: string | null;
};

export const DEFAULT_WEB_SETTINGS: WebSettings = {
  directoryFavorites: [null, null],
  warnTokens: DEFAULT_WARN_TOKENS,
  theme: "auto",
  sound: true,
  systemPromptAddition: null,
};

/** Reject the whole edit rather than quietly saving only some fields. */
export function webSettingsPatch(value: unknown): Partial<WebSettings> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected web settings");
  }
  const patch: Partial<WebSettings> = {};
  for (const [key, setting] of Object.entries(value) as [string, unknown][]) {
    if (
      key === "warnTokens" &&
      typeof setting === "number" &&
      Number.isSafeInteger(setting) &&
      setting > 0
    ) {
      patch.warnTokens = setting;
    } else if (
      key === "theme" &&
      (setting === "light" || setting === "dark" || setting === "auto")
    ) {
      patch.theme = setting;
    } else if (key === "sound" && typeof setting === "boolean") {
      patch.sound = setting;
    } else if (
      key === "systemPromptAddition" &&
      (setting === null || typeof setting === "string")
    ) {
      patch.systemPromptAddition = setting;
    } else if (
      key === "directoryFavorites" &&
      Array.isArray(setting) &&
      setting.length === 2 &&
      isFavoritePath(setting[0]) &&
      isFavoritePath(setting[1]) &&
      (setting[0] === null ||
        setting[1] === null ||
        !samePath(setting[0], setting[1]))
    ) {
      patch.directoryFavorites = [setting[0], setting[1]];
    } else {
      throw new Error(`Invalid web setting: ${key}`);
    }
  }
  return patch;
}

export type WebSettingsStore = {
  get(): WebSettings;
  update(patch: Partial<WebSettings>): WebSettings;
};
