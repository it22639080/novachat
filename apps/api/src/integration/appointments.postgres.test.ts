import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const isolated = vi.hoisted(() => {
  const value = process.env.NOVACHAT_TEST_DATABASE_URL;
  if (value) { const url = new URL(value); if (url.hostname !== "127.0.0.1" || url.pathname !== "/novachat_test_appointments") throw new Error("Use the isolated appointments test runner."); }
  process.env.DATABASE_URL = value ?? "postgresql://unused@127.0.0.1:1/novachat_test_appointments";
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "isolated-test-secret-at-least-32-characters";
  process.env.NODE_ENV = "test";
  return { url: value };
});
vi.mock("../config/load-env.js", () => ({ loadApiEnv: () => undefined }));
vi.mock("../infrastructure/redis/redis.js", () => ({ redisConnection: {} }));
vi.mock("../infrastructure/realtime/realtime.js", () => ({ publishTenantEvent: vi.fn() }));
vi.mock("@novachat/database", async load => {
  const actual = await load<typeof import("@novachat/database")>();
  return { ...actual, prisma: new actual.PrismaClient({ datasourceUrl: isolated.url ?? "postgresql://unused@127.0.0.1:1/novachat_test_appointments" }) };
});
import { prisma } from "@novachat/database";
import { AppointmentService } from "../application/services/appointment-service.js";
import { MessageProcessingService } from "../application/services/message-processing-service.js";
import { appointmentInputSchema } from "@novachat/shared-types";

describe.skipIf(!isolated.url)("real PostgreSQL booking concurrency and notification transactions", () => {
  let tenantId: string, staffId: string, serviceId: string;
  const service = new AppointmentService();
  const start = () => new Date(Date.now() + 3 * 86_400_000);
  const input = (startsAt: Date) => appointmentInputSchema.parse({ title: "Test booking", serviceId, staffUserId: staffId, startsAt, timezone: "Asia/Colombo" });
  beforeEach(async () => {
    tenantId = (await prisma.tenant.create({ data: { name: "Isolated test", slug: `test-${randomUUID()}` } })).id;
    staffId = (await prisma.user.create({ data: { email: `${randomUUID()}@example.test`, name: "Test staff" } })).id;
    await prisma.tenantMember.create({ data: { tenantId, userId: staffId, role: "OWNER", status: "ACTIVE" } });
    serviceId = (await prisma.serviceOffering.create({ data: { tenantId, name: "Test service", slug: "test", durationMinutes: 30 } })).id;
  });
  afterAll(async () => { await prisma.$disconnect(); });
  it("commits exactly one of two simultaneous requests for the same staff/slot", async () => {
    const request = input(start());
    const results = await Promise.allSettled([service.createAppointment(tenantId, request, {}), service.createAppointment(tenantId, request, {})]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { statusCode: 409 } });
    expect(await prisma.appointment.count({ where: { tenantId } })).toBe(1);
    expect(await prisma.notification.count({ where: { tenantId, userId: staffId } })).toBe(1);
  });
  it("allows concurrent slots for different staff members", async () => {
    const other = await prisma.user.create({ data: { email: `${randomUUID()}@example.test` } });
    await prisma.tenantMember.create({ data: { tenantId, userId: other.id, role: "AGENT", status: "ACTIVE" } });
    const request = input(start());
    await Promise.all([service.createAppointment(tenantId, request, {}), service.createAppointment(tenantId, { ...request, staffUserId: other.id }, {})]);
    expect(await prisma.appointment.count({ where: { tenantId } })).toBe(2);
  });
  it("cancels once, clears reminders and frees the slot for a new booking", async () => {
    const request = input(start()); const booked = await service.createAppointment(tenantId, request, {});
    await prisma.appointment.update({ where: { id: booked.id }, data: { reminderScheduledAt: new Date() } });
    await service.deleteAppointment(tenantId, booked.id, {}); await service.deleteAppointment(tenantId, booked.id, {});
    expect(await prisma.appointment.findUnique({ where: { id: booked.id } })).toMatchObject({ status: "CANCELLED", reminderScheduledAt: null });
    expect(await prisma.appointmentTimelineEvent.count({ where: { appointmentId: booked.id, type: "APPOINTMENT_CANCELLED" } })).toBe(1);
    await service.createAppointment(tenantId, request, {});
  });
  it("rejects an occupied reschedule, accepts a free time and invalidates the old reminder", async () => {
    const time = start(); const first = await service.createAppointment(tenantId, input(time), {});
    const second = await service.createAppointment(tenantId, input(new Date(time.getTime() + 60 * 60_000)), {});
    await prisma.appointment.update({ where: { id: first.id }, data: { reminderScheduledAt: new Date() } });
    await expect(service.updateAppointment(tenantId, first.id, { startsAt: new Date(second.startsAt) }, {})).rejects.toMatchObject({ statusCode: 409 });
    const moved = await service.updateAppointment(tenantId, first.id, { startsAt: new Date(time.getTime() + 2 * 60 * 60_000) }, {});
    expect(moved.reminderScheduledAt).toBeNull(); expect(moved.reminderSentAt).toBeNull();
    await service.deleteAppointment(tenantId, first.id, {});
    await expect(service.updateAppointment(tenantId, first.id, { status: "CONFIRMED", startsAt: time }, {})).rejects.toMatchObject({ statusCode: 409 });
  });
  it("does not revive a booking when cancellation races rescheduling", async () => {
    const booked = await service.createAppointment(tenantId, input(start()), {});
    await Promise.allSettled([service.deleteAppointment(tenantId, booked.id, {}), service.updateAppointment(tenantId, booked.id, { status: "CONFIRMED", startsAt: new Date(Date.now() + 7 * 86_400_000) }, {})]);
    expect(await prisma.appointment.findUnique({ where: { id: booked.id } })).toMatchObject({ status: "CANCELLED", reminderScheduledAt: null });
  });
  it("rejects a booking reference from another workspace", async () => {
    const booked = await service.createAppointment(tenantId, input(start()), {});
    await expect(service.updateAppointment(randomUUID(), booked.id, { startsAt: start() }, {})).rejects.toMatchObject({ statusCode: 404 });
  });
  it("creates a personal alert for each committed incoming message and none for a duplicate rollback", async () => {
    const messages = new MessageProcessingService();
    const incoming = { tenantId, phone: "+94770000000", type: "text" as const, text: "Test message", source: "simulator" as const, externalId: randomUUID() };
    await messages.processIncoming(incoming);
    await messages.processIncoming({ ...incoming, externalId: randomUUID() });
    await expect(messages.processIncoming(incoming)).rejects.toMatchObject({ code: "P2002" });
    expect(await prisma.notification.count({ where: { tenantId, userId: staffId } })).toBe(2);
  });
});
