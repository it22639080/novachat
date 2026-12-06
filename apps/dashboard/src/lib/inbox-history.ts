export function mergeHistory<T extends { id: string; createdAt: string }>(previous: T[], incoming: T[]) {
  const items = new Map(previous.map(item => [item.id, item]));
  for (const item of incoming) items.set(item.id, item);
  return [...items.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export type InboxDraft = { text: string; type: "text" | "image" | "document"; mediaUrl: string };
export const emptyInboxDraft: InboxDraft = { text: "", type: "text", mediaUrl: "" };
export function clearSentDraft(current: InboxDraft, sent: InboxDraft): InboxDraft {
  return current.text === sent.text && current.type === sent.type && current.mediaUrl === sent.mediaUrl ? emptyInboxDraft : current;
}
