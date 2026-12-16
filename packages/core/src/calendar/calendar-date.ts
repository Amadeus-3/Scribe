import { z } from 'zod';

/**
 * Calendar days are plain YYYY-MM-DD strings everywhere outside the database.
 * "Post on the 3rd" means the 3rd wherever the reader sits; a Date would shift
 * it by a day for anyone behind UTC.
 */
export const CalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-31.')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && fromDbDate(date) === value;
  }, 'That day does not exist.');

/** Prisma reads and writes DATE columns as midnight UTC. */
export function toDbDate(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

export function fromDbDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Today's date where the brand is. An unknown timezone counts as UTC. */
export function todayIn(timezone: string, now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    return CalendarDateSchema.parse(parts);
  } catch {
    return fromDbDate(now);
  }
}
