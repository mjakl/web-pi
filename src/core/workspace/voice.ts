import type { LiveSnapshot } from "@core/ports";
import { isSubagentSession } from "@core/sessions";
import { voiceOverviewRow, voiceDetail, type VoicePage } from "@core/voice";
import type { Shared } from "./deps.ts";

export function voiceUseCases({
  deps,
  ownedRuntime,
  decorate,
  entriesOf,
  requireFolder,
  inspectionOnly,
}: Shared) {
  return {
    // One RPC for every owned session, including new ones not yet on disk.
    // No saved-session discovery, model preparation, or pending UI delivery.
    async voiceOverview() {
      const snapshots = new Map<string, LiveSnapshot>();
      await Promise.all(
        deps.runtime.live().map(async ({ id }) => {
          const live = await ownedRuntime(id);
          if (live) snapshots.set(id, live.snapshot());
        }),
      );
      const summaries = await decorate(
        [...snapshots.values()].map((s) => s.summary),
        snapshots,
      );
      return summaries.flatMap((summary) => {
        const snapshot = snapshots.get(summary.id);
        return snapshot && !isSubagentSession(summary)
          ? [voiceOverviewRow(summary, snapshot)]
          : [];
      });
    },
    async voiceSession(id: string, page: VoicePage) {
      if (await inspectionOnly(id)) return;
      const live = deps.runtime.get(id)?.snapshot();
      const read = live ?? (await entriesOf(id));
      if (!read || isSubagentSession(read.summary)) return;
      const [summary] = await decorate(
        [read.summary],
        live && new Map([[id, live]]),
        !live,
      );
      return summary && voiceDetail(summary, read, live?.status, page);
    },
    async interruptLive(id: string) {
      const live = await ownedRuntime(id);
      return live ? live.interrupt() : false;
    },
    // Unlike ordinary send(), never open a writer, even if Stop won a race
    // with an earlier lookup. Naming a new session also requires a live owner.
    async sendLive(
      id: string,
      text: string,
      behavior: "followUp" | "steer",
      name?: string,
    ) {
      await requireFolder(id);
      const live = deps.runtime.get(id);
      if (!live) return false;
      if (name) live.setName(name);
      await live.prompt(text, { behavior, voice: true });
      return true;
    },
  };
}
