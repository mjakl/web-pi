import { resolveBundledPi } from "@/pi-version";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

// Pi's HTML export lives behind the package's export map, so the CLI runs it,
// the same way pi-web does. It is spawned under this process's own Node binary
// (never `pi` from PATH) so the SDK that renders matches the local SDK loaded here.

const run = promisify(execFile);

function cliPath(): string {
  const manifest = resolveBundledPi().codingAgentManifest;
  return join(dirname(manifest), "dist", "bundle", "cli.js");
}

/** `output` belongs in a private folder: the CLI writes it world-readable. */
export async function exportSessionHtml(
  filePath: string,
  output: string,
): Promise<{ html: string; filename: string }> {
  await run(process.execPath, [cliPath(), "--export", filePath, output], {
    timeout: 60_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" },
  });
  return {
    html: await readFile(output, "utf8"),
    filename: `pi-session-${basename(filePath, ".jsonl")}.html`,
  };
}
