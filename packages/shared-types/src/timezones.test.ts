import { describe, expect, it } from "vitest";
import { addCalendarDays, dateTimeInTimeZone, isValidTimeZone, zonedTimeCandidates } from "./timezones.js";
import { availabilityQuerySchema, staffAvailabilityInputSchema } from "./schemas/appointments.js";

describe("timezone scheduling contract", () => {
  it.each([
    ["Asia/Colombo", "2026-09-17", "09:00", ["2026-09-17T03:30:00.000Z"]],
    ["Asia/Kathmandu", "2026-09-17", "09:00", ["2026-09-17T03:15:00.000Z"]],
    ["UTC", "2026-09-17", "09:00", ["2026-09-17T09:00:00.000Z"]],
    ["America/New_York", "2026-03-08", "02:30", []],
    ["America/New_York", "2026-11-01", "01:30", ["2026-11-01T05:30:00.000Z", "2026-11-01T06:30:00.000Z"]],
    ["Australia/Lord_Howe", "2026-04-05", "01:45", ["2026-04-04T14:45:00.000Z", "2026-04-04T15:15:00.000Z"]]
  ])("resolves %s %s %s including fractional offsets and DST", (zone, date, time, expected) => {
    const instants = zonedTimeCandidates(date as string, time as string, zone as string);
    expect(instants.map((instant) => instant.toISOString())).toEqual(expected);
    for (const instant of instants) expect(dateTimeInTimeZone(instant, zone as string)).toBe(`${date}T${time}`);
  });
  it("rejects invalid timezone and calendar dates at the shared API boundary", () => {
    expect(isValidTimeZone("Unknown/Timezone")).toBe(false);
    expect(availabilityQuerySchema.safeParse({ date: "2026-02-30", timezone: "UTC" }).success).toBe(false);
    expect(availabilityQuerySchema.safeParse({ date: "2026-09-17", timezone: "Unknown/Timezone" }).success).toBe(false);
    expect(staffAvailabilityInputSchema.safeParse({ staffUserId: "11111111-1111-4111-8111-111111111111", dayOfWeek: 4, startsAt: "09:00", endsAt: "17:00", timezone: "Unknown/Timezone" }).success).toBe(false);
    expect(zonedTimeCandidates("2026-02-30", "09:00", "UTC")).toEqual([]);
  });
  it("round-trips a selected slot without shifting its booking time", () => {
    const selected = new Date("2026-09-17T03:30:00.000Z");
    const local = dateTimeInTimeZone(selected, "Asia/Colombo");
    const [restored] = zonedTimeCandidates(local.slice(0, 10), local.slice(11), "Asia/Colombo");
    expect(restored?.toISOString()).toBe(selected.toISOString());
  });
  it("advances calendar dates independently of the host timezone", () => {
    expect(addCalendarDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addCalendarDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

