import { assistantEntry, userEntry } from "@adapters/fake";
import { conversationBranches } from "@core/conversation-branches";
import { expect, it } from "vitest";

it("keeps every real tip beyond the rail limit and the current position above a fork", () => {
  const entries = [
    userEntry("root", null, "Begin"),
    userEntry("old", "root", "Early option"),
  ];
  let parent = "root";
  for (let i = 0; i < 500; i++) {
    const id = `u${String(i)}`;
    entries.push(userEntry(id, parent, `Question ${String(i)}`));
    parent = id;
  }
  entries.push({
    type: "custom",
    customType: "metadata",
    id: "tip",
    parentId: parent,
    timestamp: "2026-01-01",
  });
  expect(conversationBranches(entries, "root")).toEqual([
    { target: null, title: "Begin", context: "Before later messages" },
    { target: "old", title: "Early option", context: "After: Begin" },
    { target: "tip", title: "Question 0", context: "Latest: Question 499" },
  ]);
});

it("distinguishes nested repeat prompts by reply, handles separate roots and omits shared prompts from promptless tips", () => {
  const entries = [
    userEntry("root", null, "Common prompt"),
    assistantEntry("reply", "root", "No further prompt", 10),
    userEntry("nested", "root", "Plan"),
    userEntry("first", "nested", "Try again"),
    assistantEntry("a", "first", "Detailed", 10),
    userEntry("second", "nested", "Try again"),
    assistantEntry("b", "second", "Concise", 10),
    userEntry("separate", null, "Different start"),
  ];
  const rows = conversationBranches(entries, "b");
  expect(rows).toEqual([
    { target: null, title: "Try again", context: "Option 2 · Reply: Concise" },
    { target: "separate", title: "Different start", context: "From the start" },
    {
      target: "reply",
      title: "No further prompt",
      context: "After: Common prompt",
    },
    { target: "a", title: "Try again", context: "Option 1 · Reply: Detailed" },
  ]);
  expect(conversationBranches(entries, null).map((row) => row.target)).toEqual([
    null,
    "separate",
    "reply",
    "a",
    "b",
  ]);
});
