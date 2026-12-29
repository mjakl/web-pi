import type { Htmx } from "htmx.org";

// A seek replaces only the previous excursion, never the contiguous live tail.
// Keep its original boundary even when the reader pages in either direction.
export async function seekHistory(
  view: HTMLElement,
  id: string,
  signal: AbortSignal,
): Promise<void> {
  const target = view.querySelector<HTMLElement>(
    "[data-history-window], .chat-load-earlier",
  );
  const url =
    target?.dataset["historyWindow"] ?? target?.getAttribute("hx-get");
  if (!target || !url) return;
  const response = await fetch(`${url}&around=${encodeURIComponent(id)}`, {
    signal,
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw new Error("History unavailable");
  const text = await response.text();
  if (signal.aborted || !target.isConnected) return;
  const { htmx } = globalThis as unknown as { htmx: Htmx };
  await htmx.swap({ sourceElement: view, target, swap: "outerHTML", text });
}
