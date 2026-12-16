import { describe, expect, it } from 'vitest';
import { calendarDays, shiftView, viewTitle } from './calendar-days';

describe('calendarDays', () => {
  it('fills a month with whole Monday-first weeks', () => {
    const days = calendarDays('month', '2027-01-15');
    expect(days.length % 7).toBe(0);
    expect(days[0]).toEqual({ date: '2026-12-28', inMonth: false });
    expect(days.at(-1)).toEqual({ date: '2027-01-31', inMonth: true });
    expect(days.filter((day) => day.inMonth)).toHaveLength(31);
  });

  it('adds no empty week to a month that fits exactly', () => {
    // February 2027 starts on a Monday and has 28 days.
    expect(calendarDays('month', '2027-02-10')).toHaveLength(28);
  });

  it('shows the week around a Sunday', () => {
    const days = calendarDays('week', '2027-01-31');
    expect([days[0]?.date, days[6]?.date]).toEqual(['2027-01-25', '2027-01-31']);
  });
});

describe('shiftView', () => {
  it('never skips a short month', () => {
    expect(shiftView('month', '2027-01-31', 1)).toBe('2027-02-01');
    expect(shiftView('month', '2027-01-31', -1)).toBe('2026-12-01');
    expect(shiftView('week', '2027-01-31', 1)).toBe('2027-02-07');
  });
});

describe('viewTitle', () => {
  it('names the month or the week', () => {
    expect(viewTitle('month', '2027-01-31')).toBe('January 2027');
    expect(viewTitle('week', '2027-01-31')).toBe('Week of January 25, 2027');
  });
});
