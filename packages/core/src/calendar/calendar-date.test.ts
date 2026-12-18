import { describe, expect, it } from 'vitest';
import { CalendarDateSchema, fromDbDate, toDbDate, todayIn } from './calendar-date';

describe('calendar dates', () => {
  it('accepts real days only and survives the database round trip', () => {
    expect(CalendarDateSchema.safeParse('2028-02-29').success).toBe(true);
    expect(CalendarDateSchema.safeParse('2027-02-29').success).toBe(false);
    expect(CalendarDateSchema.safeParse('2027-1-5').success).toBe(false);
    expect(fromDbDate(toDbDate('2027-01-31'))).toBe('2027-01-31');
  });

  it("uses the brand's own day, not the server's", () => {
    const lateEvening = new Date('2027-01-31T23:30:00Z');
    expect(todayIn('Asia/Tokyo', lateEvening)).toBe('2027-02-01');
    expect(todayIn('America/New_York', lateEvening)).toBe('2027-01-31');
    expect(todayIn('Not/AZone', lateEvening)).toBe('2027-01-31');
  });
});
