const minute = 60_000;
export const archiveDay = 24 * 60 * minute;

export function localInput(time: number): string {
  const offset = new Date(time).getTimezoneOffset() * minute;
  return new Date(time - offset).toISOString().slice(0, 16);
}

// A datetime-local value can name zero, one, or two instants. Look on both
// sides of the local date to account for transitions of any offset step.
export function wallClockInstants(value: string): number[] {
  const wall = Date.parse(`${value}Z`);
  if (!Number.isFinite(wall)) return [];
  const offsets = new Set([wall - archiveDay, wall, wall + archiveDay].map(time => new Date(time).getTimezoneOffset()));
  return Array.from(offsets, offset => wall + offset * minute)
    .filter(time => localInput(time) === value).sort((left, right) => left - right);
}

export function utcOffset(time: number): string {
  const offset = new Date(time).getTimezoneOffset();
  const absolute = Math.abs(offset);
  const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const minutes = String(absolute % 60).padStart(2, "0");
  return `UTC${offset > 0 ? "−" : "+"}${hours}:${minutes}`;
}
