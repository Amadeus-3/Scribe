/** Pure day arithmetic for the calendar. Days are YYYY-MM-DD, weeks start on Monday. */
export type CalendarView = 'month' | 'week';

export interface CalendarDay {
  date: string;
  /** False for the days of neighbouring months that fill out the grid. */
  inMonth: boolean;
}

const parse = (day: string): Date => new Date(`${day}T00:00:00Z`);
const format = (date: Date): string => date.toISOString().slice(0, 10);

export function addDays(day: string, count: number): string {
  const date = parse(day);
  date.setUTCDate(date.getUTCDate() + count);
  return format(date);
}

function startOfWeek(day: string): string {
  return addDays(day, -((parse(day).getUTCDay() + 6) % 7));
}

/** The days to draw: whole weeks, covering the month or the one week. */
export function calendarDays(view: CalendarView, day: string): CalendarDay[] {
  if (view === 'week') {
    const monday = startOfWeek(day);
    return Array.from({ length: 7 }, (_, i) => ({ date: addDays(monday, i), inMonth: true }));
  }
  const month = day.slice(0, 7);
  const days: CalendarDay[] = [];
  for (let date = startOfWeek(`${month}-01`); ; date = addDays(date, 1)) {
    if (days.length % 7 === 0 && days.length > 0 && date.slice(0, 7) !== month) return days;
    days.push({ date, inMonth: date.startsWith(month) });
  }
}

/** The same view, one step earlier or later. */
export function shiftView(view: CalendarView, day: string, step: 1 | -1): string {
  if (view === 'week') return addDays(day, step * 7);
  // From the 1st, so that going from 31 January never skips February.
  const date = parse(`${day.slice(0, 7)}-01`);
  date.setUTCMonth(date.getUTCMonth() + step);
  return format(date);
}

const intl = (day: string, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' }).format(parse(day));

export function viewTitle(view: CalendarView, day: string): string {
  if (view === 'month') return intl(day, { month: 'long', year: 'numeric' });
  const monday = startOfWeek(day);
  return `Week of ${intl(monday, { day: 'numeric', month: 'long', year: 'numeric' })}`;
}

export function longDay(day: string): string {
  return intl(day, { weekday: 'long', day: 'numeric', month: 'long' });
}
