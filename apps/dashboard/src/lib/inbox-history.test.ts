import { describe, expect, it } from "vitest";
import { clearSentDraft, emptyInboxDraft, mergeHistory } from "./inbox-history";

describe("inbox history and drafts", () => {
  it("merges older pages without duplicates and keeps current delivery status", () => {
    const older = [{ id: "a", createdAt: "2026-12-01", status: "SENT" }, { id: "b", createdAt: "2026-12-02", status: "SENT" }];
    const current = [{ id: "b", createdAt: "2026-12-02", status: "READ" }, { id: "c", createdAt: "2026-12-03", status: "SENT" }];
    expect(mergeHistory(older, current)).toEqual([older[0], current[0], current[1]]);
  });
  it("sorts messages sharing a timestamp by ID", () => {
    expect(mergeHistory([], [{ id: "b", createdAt: "same" }, { id: "a", createdAt: "same" }]).map(item => item.id)).toEqual(["a", "b"]);
  });
  it("clears only the successfully sent draft", () => {
    const sent = { ...emptyInboxDraft, text: "First message" };
    expect(clearSentDraft(sent, sent)).toEqual(emptyInboxDraft);
    const edited = { ...sent, text: "New text typed while sending" };
    expect(clearSentDraft(edited, sent)).toEqual(edited);
  });
  it("preserves an attachment changed while the first one was sending", () => {
    const sent = { text: "", type: "image" as const, mediaUrl: "https://example.com/first.png" };
    const changed = { ...sent, mediaUrl: "https://example.com/second.png" };
    expect(clearSentDraft(changed, sent)).toEqual(changed);
  });
});
