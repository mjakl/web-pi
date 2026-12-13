import { DEFAULT_WARN_TOKENS } from "@core/context-usage";

export const DEFAULT_SYSTEM_PROMPT_ADDITION =
  "Default to concise Markdown with tables, task lists, links and fenced code. Ordinary Markdown does not typeset math; use plain text or code. For visuals, computations or animations, optionally use an html-ui fenced block with a read-only, interactive, self-contained HTML/CSS/JS fragment. Chart, d3 and katex are local globals. Use no external dependencies; there is no backchannel to the model.";

export type WebSettings = {
  warnTokens: number;
  theme: "light" | "dark" | "auto";
  sound: boolean;
  /** Null follows the built-in default; an empty string disables the addition. */
  systemPromptAddition: string | null;
};

export const DEFAULT_WEB_SETTINGS: WebSettings = {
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
