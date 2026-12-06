import { prisma } from "@novachat/database";
import { dateTimeInTimeZone, type AppointmentReminderInput } from "@novachat/shared-types";
import { AppError, badRequest, notFound } from "../../shared/errors/app-error.js";
import { assertConversationMessagingAccess, assertSubscriptionAccess, billingTransaction } from "./subscription-billing.js";
import { whatsappOutboundQueue, type WhatsAppOutboundQueueJob } from "../../infrastructure/queue/queue.js";
import type { OutboundTemplate } from "../whatsapp/whatsapp-provider.js";
import { createWorkspaceAlerts } from "./workspace-alerts.js";

type ReminderData = { channel: "INTERNAL" | "SIMULATOR" | "WHATSAPP"; message: string; startsAt: string; scheduledAt: string; templateId?: string; state: string };
type Reference = { appointmentId: string; eventId: string };
const stopped = (message: string) => new AppError({ statusCode: 409, code: "REMINDER_BLOCKED", message });

export class AppointmentReminderService {
  async schedule(tenantId: string, appointmentId: string, input: AppointmentReminderInput, actorUserId?: string | null) {
    await assertSubscriptionAccess(tenantId);
    const appointment = await prisma.appointment.findFirst({ where: { id: appointmentId, tenantId, deletedAt: null } });
    if (!appointment) throw notFound("Appointment not found");
    const scheduledAt = input.reminderScheduledAt ?? new Date();
    if (!["SCHEDULED", "CONFIRMED"].includes(appointment.status) || appointment.startsAt <= scheduledAt) throw badRequest("Schedule the reminder before an upcoming, active appointment.");
    if (scheduledAt.getTime() < Date.now() - 60_000) throw badRequest("Choose a reminder time in the future or leave it blank to send now.");
    const message = input.message || `Reminder: ${appointment.title} on ${dateTimeInTimeZone(appointment.startsAt, appointment.timezone).replace("T", " ")} (${appointment.timezone}).`;
    if (input.channel !== "INTERNAL") {
      if (!appointment.conversationId) throw badRequest("Link this appointment to the customer's conversation before sending a reminder.");
      await this.channel(tenantId, appointment.conversationId, appointment.customerId, input.channel);
    }
    if (input.templateId) await this.template(tenantId, input.templateId, message);
    await billingTransaction(async tx => {
      // Lock the appointment so a concurrent schedule cannot replace a newer reminder.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${appointmentId}))`;
      const current = await tx.appointment.findFirst({ where: { id: appointmentId, tenantId, deletedAt: null } });
      if (!current || current.startsAt.getTime() !== appointment.startsAt.getTime() || !["SCHEDULED", "CONFIRMED"].includes(current.status)) throw badRequest("The appointment changed. Refresh and schedule again.");
      await tx.appointment.update({ where: { id: appointmentId }, data: { reminderScheduledAt: scheduledAt, reminderSentAt: null } });
      const previous = await tx.appointmentTimelineEvent.findFirst({ where: { tenantId, appointmentId, type: "REMINDER_SCHEDULED" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
      await tx.appointmentTimelineEvent.create({ data: { tenantId, appointmentId, createdAt: new Date(Math.max(Date.now(), (previous?.createdAt.getTime() ?? 0) + 1)), actorUserId: actorUserId ?? null, type: "REMINDER_SCHEDULED", message: `Reminder scheduled via ${input.channel} for ${scheduledAt.toISOString()}`, metadata: {
        channel: input.channel, message, startsAt: appointment.startsAt.toISOString(), scheduledAt: scheduledAt.toISOString(), state: "SCHEDULED", ...(input.templateId ? { templateId: input.templateId } : {})
      } } });
    });
    return { scheduled: true, channel: input.channel, message, scheduledAt: scheduledAt.toISOString() };
  }

  private async channel(tenantId: string, conversationId: string, customerId: string | null, channel: string) {
    await assertConversationMessagingAccess(tenantId, conversationId);
    const conversation = await prisma.conversation.findFirst({ where: { id: conversationId, tenantId, deletedAt: null }, include: { customer: true, whatsappAccount: true } });
    if (!conversation || !customerId || conversation.customerId !== customerId) throw stopped("The reminder must use this customer's linked conversation.");
    const simulator = !conversation.whatsappAccount || conversation.whatsappAccount.phoneNumberId === "simulator";
    if ((channel === "SIMULATOR") !== simulator) throw stopped("The selected reminder channel does not match the conversation.");
    return conversation;
  }

  private async template(tenantId: string, templateId: string, message: string): Promise<{ template: OutboundTemplate; text: string }> {
    const template = await prisma.whatsAppTemplate.findFirst({ where: { id: templateId, tenantId, deletedAt: null, status: "APPROVED" } });
    // Reminder templates deliberately support one BODY variable containing the full reminder.
    if (!template || !template.bodyText.includes("{{1}}") || /{{(?!1}})/.test(template.bodyText)) throw stopped("Choose an approved reminder template with exactly one body variable, {{1}}.");
    const components = template.components as Array<{ type?: string }> | null;
    if (Array.isArray(components) && components.some(component => ["HEADER", "BUTTONS"].includes(component.type?.toUpperCase() ?? ""))) throw stopped("Use a body-only reminder template.");
    return { template: { name: template.name, languageCode: template.languageCode, bodyParameters: [message] }, text: template.bodyText.replaceAll("{{1}}", message) };
  }

  async current(tenantId: string, reference: Reference) {
    const appointment = await prisma.appointment.findFirst({ where: { id: reference.appointmentId, tenantId, deletedAt: null } });
    const event = await prisma.appointmentTimelineEvent.findFirst({ where: { tenantId, appointmentId: reference.appointmentId, type: "REMINDER_SCHEDULED" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    const data = event?.metadata as ReminderData | null;
    if (!appointment || !event || event.id !== reference.eventId || !data || !["SCHEDULED", "QUEUED"].includes(data.state) || !["SCHEDULED", "CONFIRMED"].includes(appointment.status) || appointment.reminderSentAt || !appointment.reminderScheduledAt || appointment.startsAt <= new Date() || appointment.startsAt.toISOString() !== data.startsAt || appointment.reminderScheduledAt.toISOString() !== data.scheduledAt) throw stopped("This reminder was cancelled, replaced, already sent, or the appointment changed.");
    if (appointment.reminderScheduledAt > new Date()) throw stopped("This reminder is not due yet.");
    await assertSubscriptionAccess(tenantId);
    return { appointment, event, data };
  }

  async assertDispatch(data: WhatsAppOutboundQueueJob) {
    if (!data.reminder) return;
    const current = await this.current(data.tenantId, data.reminder);
    if (current.appointment.conversationId !== data.conversationId) throw stopped("The appointment conversation changed.");
    const conversation = await this.channel(data.tenantId, data.conversationId, current.appointment.customerId, "WHATSAPP");
    if (data.providerType === "META_CLOUD") {
      if (current.data.templateId) {
        const resolved = await this.template(data.tenantId, current.data.templateId, current.data.message);
        if (JSON.stringify(resolved.template) !== JSON.stringify(data.template)) throw stopped("The reminder template changed. Schedule it again.");
      } else {
        const inbound = await prisma.message.findFirst({ where: { tenantId: data.tenantId, conversationId: data.conversationId, direction: "INBOUND", deletedAt: null }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
        if (!inbound || Date.now() - inbound.createdAt.getTime() >= 24 * 60 * 60_000) throw stopped("The customer reply window has closed. Schedule with an approved reminder template.");
      }
      if (conversation.whatsappAccount?.id !== data.connectionId) throw stopped("The WhatsApp account changed.");
    } else {
      const session = await prisma.whatsAppWebSession.findFirst({ where: { id: data.connectionId, tenantId: data.tenantId, whatsappAccountId: conversation.whatsappAccount!.id, deletedAt: null } });
      if (!session) throw stopped("The WhatsApp session changed.");
    }
  }

  async finish(tenantId: string, reference: Reference, sent: boolean, reason?: string) {
    await billingTransaction(async tx => {
      const event = await tx.appointmentTimelineEvent.findFirst({ where: { id: reference.eventId, tenantId, appointmentId: reference.appointmentId } });
      if (!event) return;
      const data = (event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata) ? event.metadata : {}) as Partial<ReminderData>;
      if (data.state === "SENT") return;
      await tx.appointmentTimelineEvent.update({ where: { id: event.id }, data: { metadata: { ...data, state: sent ? "SENT" : "FAILED" }, message: sent ? `Reminder sent via ${data.channel}` : `Reminder failed: ${reason ?? "Delivery failed"}` } });
      const latest = await tx.appointmentTimelineEvent.findFirst({ where: { tenantId, appointmentId: reference.appointmentId, type: "REMINDER_SCHEDULED" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
      if (latest?.id === event.id) await tx.appointment.updateMany({ where: { id: reference.appointmentId, tenantId }, data: sent ? { reminderSentAt: new Date() } : { reminderScheduledAt: null } });
    });
  }

  async dispatch(tenantId: string, reference: Reference) {
    const { appointment, data } = await this.current(tenantId, reference);
    if (data.channel === "INTERNAL") {
      await billingTransaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${appointment.id}))`;
        const latest = await tx.appointment.findFirst({ where: { id: appointment.id, tenantId, deletedAt: null } });
        if (!latest || !["SCHEDULED", "CONFIRMED"].includes(latest.status) || latest.startsAt.toISOString() !== data.startsAt || latest.reminderScheduledAt?.toISOString() !== data.scheduledAt) throw stopped("The appointment changed before notification delivery.");
        await createWorkspaceAlerts(tx, { tenantId, eventId: reference.eventId, kind: "REMINDER", assignedUserId: latest.staffUserId,
          title: "Appointment reminder", body: "An upcoming appointment needs attention. Open Appointments for details.", metadata: { appointmentId: appointment.id } });
      });
      await this.finish(tenantId, reference, true); return;
    }
    const conversation = await this.channel(tenantId, appointment.conversationId!, appointment.customerId, data.channel);
    if (data.channel === "SIMULATOR") {
      await prisma.message.upsert({ where: { id: reference.eventId }, update: {}, create: { id: reference.eventId, tenantId, conversationId: conversation.id, customerId: conversation.customerId, whatsappAccountId: conversation.whatsappAccountId, direction: "OUTBOUND", senderType: "SYSTEM", type: "TEXT", status: "SENT", text: data.message, metadata: { source: "simulator", appointmentId: appointment.id } } });
      await this.finish(tenantId, reference, true); return;
    }
    const account = conversation.whatsappAccount!;
    const providerType = account.onboardingMethod === "WHATSAPP_WEB_EXPERIMENTAL" ? "WHATSAPP_WEB_EXPERIMENTAL" : "META_CLOUD";
    const session = providerType === "WHATSAPP_WEB_EXPERIMENTAL" ? await prisma.whatsAppWebSession.findFirst({ where: { tenantId, whatsappAccountId: account.id, deletedAt: null } }) : null;
    const connectionId = providerType === "META_CLOUD" ? account.id : session?.id;
    if (!connectionId) throw stopped("No active WhatsApp connection exists for this appointment.");
    const resolved = data.templateId && providerType === "META_CLOUD" ? await this.template(tenantId, data.templateId, data.message) : null;
    const text = resolved?.text ?? data.message;
    const payload: WhatsAppOutboundQueueJob = { outboundJobId: reference.eventId, internalMessageId: reference.eventId, tenantId, conversationId: conversation.id, connectionId, providerType, recipient: providerType === "WHATSAPP_WEB_EXPERIMENTAL" ? conversation.customer.whatsappWaId ?? conversation.customer.phone : conversation.customer.phone.replace(/[^\d+]/g, ""), incomingMessageId: null, text, origin: "SYSTEM", reminder: reference, ...(resolved ? { template: resolved.template } : {}) };
    await this.assertDispatch(payload);
    await billingTransaction(async tx => {
      await tx.message.upsert({ where: { id: reference.eventId }, update: {}, create: { id: reference.eventId, tenantId, conversationId: conversation.id, customerId: conversation.customerId, whatsappAccountId: account.id, direction: "OUTBOUND", senderType: "SYSTEM", type: "TEXT", status: "QUEUED", text, metadata: { appointmentId: appointment.id, reminderEventId: reference.eventId } } });
      await tx.whatsAppOutboundJob.upsert({ where: { id: reference.eventId }, update: {}, create: { id: reference.eventId, tenantId, connectionId, providerType, conversationId: conversation.id, internalMessageId: reference.eventId, recipient: payload.recipient, text, origin: "SYSTEM", status: "QUEUED" } });
    });
    // Stable IDs make a scanner retry harmless, including a Redis outage after the DB write.
    await whatsappOutboundQueue.add("send-reminder", payload, { jobId: reference.eventId, attempts: 3 });
  }

  async scan() {
    let cursor: string | undefined;
    let checked = 0;
    let failed = false;
    do {
    const appointments = await prisma.appointment.findMany({ where: { deletedAt: null, reminderSentAt: null, reminderScheduledAt: { lte: new Date() }, ...(cursor ? { id: { gt: cursor } } : {}) }, orderBy: { id: "asc" }, take: 100 });
    if (!appointments.length) break;
    cursor = appointments[appointments.length - 1]!.id;
    checked += appointments.length;
    for (const appointment of appointments) {
      const event = await prisma.appointmentTimelineEvent.findFirst({ where: { tenantId: appointment.tenantId, appointmentId: appointment.id, type: "REMINDER_SCHEDULED" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
      if (!event) { await prisma.appointment.updateMany({ where: { id: appointment.id, tenantId: appointment.tenantId }, data: { reminderScheduledAt: null } }); continue; }
      const reference = { appointmentId: appointment.id, eventId: event.id };
      try { await this.dispatch(appointment.tenantId, reference); }
      catch (error) { if (error instanceof AppError) await this.finish(appointment.tenantId, reference, false, error.message); else failed = true; }
    }
    } while (true);
    if (failed) throw new Error("Some reminder deliveries could not be queued; retrying the scan.");
    return { checked };
  }
}
