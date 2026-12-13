import { readWebState, webStatePath, writeWebState } from "./web-state.ts";
import { isSessionId } from "@core/sessions";
import type { VoiceReads } from "@core/voice";

export function createVoiceReads(agentDir: string): VoiceReads {
  const path = webStatePath(agentDir, "voice-reads.json");
  const reads = new Map<string, Set<string>>();
  readWebState(path, (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Expected voice reads");
    for (const [id, entries] of Object.entries(value)) {
      if (
        !isSessionId(id) ||
        !Array.isArray(entries) ||
        !entries.every((item) => typeof item === "string" && item.length)
      )
        throw new Error("Invalid voice reads");
      reads.set(id, new Set(entries as string[]));
    }
  });
  return {
    seen: (id) => reads.get(id) ?? new Set(),
    mark(id, ids) {
      // Merge with the current set, not the snapshot before an RPC await.
      const previous = reads.get(id);
      if (ids.every((entry) => previous?.has(entry))) return;
      const entries = new Set([...(previous ?? []), ...ids]);
      const next = new Map(reads).set(id, entries);
      writeWebState(
        path,
        Object.fromEntries([...next].map(([key, set]) => [key, [...set]])),
      );
      reads.set(id, entries);
    },
  };
}
