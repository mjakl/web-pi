import { bundledPiVersion } from "./pi-version.ts";
import { takeReadinessNotifier } from "./service-notifications.ts";
import type * as Runtime from "./server-runtime.ts";

// Pass the private notifier across the bundle boundary, not via module state.
const notifyReady = takeReadinessNotifier();
// Keep SDK imports behind ownership validation, including direct server starts.
bundledPiVersion();
const runtime = (await import(
  new URL("./server-runtime.js", import.meta.url).href
)) as typeof Runtime;
await runtime.startServer(notifyReady);
