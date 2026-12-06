import { z } from "zod";
import { emptyStringToUndefined, paginationQuerySchema } from "./pagination.js";

export const inboxConversationStatusSchema = z.enum(["OPEN", "PENDING", "RESOLVED", "CLOSED"]);
export const inboxMessageTypeSchema = z.enum(["text", "image", "document"]);

const optionalUuidSchema = z.preprocess(emptyStringToUndefined, z.string().uuid().optional());

const optionalDateSchema = z.preprocess(emptyStringToUndefined, z.coerce.date().optional());

const optionalBooleanQuerySchema = z.preprocess((value) => {
  const normalized = emptyStringToUndefined(value);

  if (normalized === undefined || typeof normalized === "boolean") {
    return normalized;
  }

  if (typeof normalized === "string") {
    const lowerValue = normalized.toLowerCase();

    if (lowerValue === "true") {
      return true;
    }

    if (lowerValue === "false") {
      return false;
    }
  }

  return normalized;
}, z.boolean().optional());

const inboxConversationStatusQuerySchema = z.preprocess((value) => {
  const normalized = emptyStringToUndefined(value);
  return typeof normalized === "string" ? normalized.toUpperCase() : normalized;
}, inboxConversationStatusSchema.optional());

const inboxAssigneeQuerySchema = z.preprocess(
  emptyStringToUndefined,
  z.string().uuid().or(z.enum(["me", "unassigned"])).optional()
);

const inboxConversationSortByQuerySchema = z.preprocess(
  emptyStringToUndefined,
  z.enum(["lastMessageAt", "createdAt", "customerName", "status"]).default("lastMessageAt")
);

export const inboxConversationQuerySchema = paginationQuerySchema.extend({
  status: inboxConversationStatusQuerySchema,
  assigneeId: inboxAssigneeQuerySchema,
  unread: optionalBooleanQuerySchema,
  tagId: optionalUuidSchema,
  dateFrom: optionalDateSchema,
  dateTo: optionalDateSchema,
  sortBy: inboxConversationSortByQuerySchema
});

export const inboxConversationIdParamSchema = z.object({
  id: z.string().uuid()
});

export const inboxThreadQuerySchema = z.object({
  before: optionalUuidSchema,
  notesBefore: optionalUuidSchema,
  limit: z.coerce.number().int().min(1).max(100).default(50)
});

export const inboxConversationTagParamSchema = inboxConversationIdParamSchema.extend({
  tagId: z.string().uuid()
});

export const inboxSendMessageSchema = z.object({
  text: z.string().trim().max(4096).default(""),
  type: inboxMessageTypeSchema.default("text"),
  mediaUrl: z.string().trim().url().max(2048).refine(value => /^https:\/\//i.test(value), "Use a public HTTPS attachment URL.").optional()
}).superRefine((value, context) => {
  if (value.type === "text" && !value.text) context.addIssue({ code: "custom", path: ["text"], message: "Enter a message." });
  if (value.type !== "text" && !value.mediaUrl) context.addIssue({ code: "custom", path: ["mediaUrl"], message: "Enter an attachment URL." });
  if (value.type !== "text" && value.text.length > 1024) context.addIssue({ code: "custom", path: ["text"], message: "Attachment captions must be 1,024 characters or fewer." });
  if (value.type === "text" && value.mediaUrl) context.addIssue({ code: "custom", path: ["mediaUrl"], message: "Choose image or document for an attachment." });
});

export const inboxAssignConversationSchema = z.object({
  assigneeUserId: z.string().uuid().nullable()
});

export const inboxChangeConversationStatusSchema = z.object({
  status: inboxConversationStatusSchema
});

export const inboxCreateNoteSchema = z.object({
  body: z.string().trim().min(1).max(5000)
});

export const inboxTagSchema = z.object({
  tagId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(60).optional(),
  color: z.string().trim().min(3).max(30).optional()
});

export type InboxConversationQuery = z.infer<typeof inboxConversationQuerySchema>;
export type InboxThreadQuery = z.infer<typeof inboxThreadQuerySchema>;
export type InboxSendMessageInput = z.infer<typeof inboxSendMessageSchema>;
export type InboxAssignConversationInput = z.infer<typeof inboxAssignConversationSchema>;
export type InboxChangeConversationStatusInput = z.infer<
  typeof inboxChangeConversationStatusSchema
>;
export type InboxCreateNoteInput = z.infer<typeof inboxCreateNoteSchema>;
export type InboxTagInput = z.infer<typeof inboxTagSchema>;
