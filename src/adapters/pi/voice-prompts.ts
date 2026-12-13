import { VOICE_PROMPT } from "@core/voice";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
  AgentSession,
  PromptOptions,
} from "@earendil-works/pi-coding-agent";
import { AsyncLocalStorage } from "node:async_hooks";

type Admission = { queued?: AgentMessage; closed?: boolean };

// Pi's input source doesn't survive admission. queue_update contains only
// strings, and peekQueuedMessages exposes only the next batch. Observe the
// public Agent enqueue calls on this instance instead: the same objects come
// back at message_end, even after transformations, reordering and duplicates.
export function voicePrompts(session: AgentSession) {
  const admission = new AsyncLocalStorage<Admission>();
  const queued = new WeakSet<AgentMessage>();
  const { agent, sessionManager } = session;
  for (const mode of ["steer", "followUp"] as const) {
    const enqueue = agent[mode].bind(agent);
    agent[mode] = (message) => {
      const current = admission.getStore();
      if (current && !current.closed && message.role === "user") {
        // If a hook also enqueues user input in this same async context,
        // leave ambiguous messages unread rather than claim someone else's.
        if (current.queued) current.closed = true;
        else current.queued = message;
      }
      enqueue(message);
    };
  }
  let starting: Admission | undefined;
  return {
    async prompt(text: string, options: PromptOptions) {
      const current: Admission = {};
      try {
        await admission.run(current, () =>
          session.prompt(text, {
            ...options,
            preflightResult(disposition) {
              // Only a started prompt owns the run's first user message. A
              // handled command owns none, even if an extension sent input.
              if (disposition === "started") starting = current;
              if (disposition === "queued" && !current.closed && current.queued)
                queued.add(current.queued);
              current.closed = true;
              delete current.queued;
              options.preflightResult?.(disposition);
            },
          }),
        );
      } finally {
        if (starting === current) starting = undefined;
      }
    },
    recorded(message: AgentMessage) {
      if (!starting && !queued.delete(message)) return;
      starting = undefined;
      const entry = sessionManager.getLeafEntry();
      if (entry?.type === "message" && entry.message === message)
        sessionManager.appendCustomEntry(VOICE_PROMPT, entry.id);
    },
  };
}
