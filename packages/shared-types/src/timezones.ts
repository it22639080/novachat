// Keep scheduling conversions identical in the API and dashboard, independent of host timezone.
export function isValidTimeZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function formatter(timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  });
}

function localParts(value: Date, format: Intl.DateTimeFormat) {
  const parts = Object.fromEntries(format.formatToParts(value).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export function dateTimeInTimeZone(value: Date, timeZone: string) {
  return localParts(value, formatter(timeZone)).slice(0, 16);
}

export function addCalendarDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

// A wall-clock time can map to zero instants (DST gap) or two (DST fold).
export function zonedTimeCandidates(date: string, time: string, timeZone: string): Date[] {
  const desired = `${date}T${time}:00`;
  const nominal = Date.parse(`${desired}Z`);
  if (!Number.isFinite(nominal) || new Date(nominal).toISOString().slice(0, 19) !== desired) return [];
  const format = formatter(timeZone);
  const offsets = new Set<number>();
  for (const hours of [-36, -24, -12, 0, 12, 24, 36]) {
    const sample = nominal + hours * 3_600_000;
    offsets.add(Date.parse(`${localParts(new Date(sample), format)}Z`) - sample);
  }
  return [...offsets]
    .map((offset) => new Date(nominal - offset))
    .filter((candidate) => localParts(candidate, format) === desired)
    .sort((a, b) => a.getTime() - b.getTime());
}
