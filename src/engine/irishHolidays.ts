export interface IrishHolidayInfo {
  date: string; // YYYY-MM-DD
  name: string;
  isSubstitute?: boolean;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toIsoDate(year: number, month1Based: number, day: number): string {
  return `${year}-${pad2(month1Based)}-${pad2(day)}`;
}

function dayOfWeekUtc(year: number, month1Based: number, day: number): number {
  return new Date(Date.UTC(year, month1Based - 1, day)).getUTCDay(); // 0=Sun..6=Sat
}

function firstMondayOfMonth(year: number, month1Based: number): string {
  const dow = dayOfWeekUtc(year, month1Based, 1);
  const offset = (8 - dow) % 7;
  return toIsoDate(year, month1Based, 1 + offset);
}

function lastMondayOfMonth(year: number, month1Based: number): string {
  const lastDay = new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
  const dow = dayOfWeekUtc(year, month1Based, lastDay);
  const offset = (dow + 6) % 7; // days since Monday
  return toIsoDate(year, month1Based, lastDay - offset);
}

/**
 * Anonymous Gregorian Easter algorithm (Meeus/Jones/Butcher).
 * Returns Easter Sunday as { month, day } (1-based).
 */
function computeEasterSunday(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

function addDaysUtc(year: number, month1Based: number, day: number, delta: number): string {
  const d = new Date(Date.UTC(year, month1Based - 1, day));
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/**
 * Returns all statutory Republic of Ireland public / bank holidays for a given year,
 * including observed substitute weekdays when fixed-date holidays fall on a weekend.
 */
export function getIrishBankHolidays(year: number): IrishHolidayInfo[] {
  const map = new Map<string, IrishHolidayInfo>();

  const register = (date: string, name: string, isSubstitute = false) => {
    if (!map.has(date)) {
      map.set(date, { date, name, isSubstitute });
    }
  };

  // 1. New Year's Day (Jan 1 + Monday substitute if Sat/Sun)
  const nydDow = dayOfWeekUtc(year, 1, 1);
  register(toIsoDate(year, 1, 1), "New Year's Day");
  if (nydDow === 6) register(toIsoDate(year, 1, 3), "New Year's Day (Observed)", true);
  if (nydDow === 0) register(toIsoDate(year, 1, 2), "New Year's Day (Observed)", true);

  // 2. St. Brigid's Day (First Monday in Feb, or Friday Feb 1 if Feb 1 is Friday; introduced 2023)
  if (year >= 2023) {
    const feb1Dow = dayOfWeekUtc(year, 2, 1);
    const brigidDate = feb1Dow === 5 ? toIsoDate(year, 2, 1) : firstMondayOfMonth(year, 2);
    register(brigidDate, "St. Brigid's Day");
  }

  // 3. St. Patrick's Day (March 17 + Monday substitute if Sat/Sun)
  const patDow = dayOfWeekUtc(year, 3, 17);
  register(toIsoDate(year, 3, 17), "St. Patrick's Day");
  if (patDow === 6) register(toIsoDate(year, 3, 19), "St. Patrick's Day (Observed)", true);
  if (patDow === 0) register(toIsoDate(year, 3, 18), "St. Patrick's Day (Observed)", true);

  // 4. Easter Monday
  const easter = computeEasterSunday(year);
  register(addDaysUtc(year, easter.month, easter.day, 1), 'Easter Monday');

  // 5. May Bank Holiday (First Monday in May)
  register(firstMondayOfMonth(year, 5), 'May Bank Holiday');

  // 6. June Bank Holiday (First Monday in June)
  register(firstMondayOfMonth(year, 6), 'June Bank Holiday');

  // 7. August Bank Holiday (First Monday in August)
  register(firstMondayOfMonth(year, 8), 'August Bank Holiday');

  // 8. October Bank Holiday (Last Monday in October)
  register(lastMondayOfMonth(year, 10), 'October Bank Holiday');

  // 9. Christmas Day (Dec 25) & 10. St. Stephen's Day (Dec 26) + weekday substitutes
  const xmasDow = dayOfWeekUtc(year, 12, 25);
  const stephenDow = dayOfWeekUtc(year, 12, 26);
  register(toIsoDate(year, 12, 25), 'Christmas Day');
  register(toIsoDate(year, 12, 26), "St. Stephen's Day");

  if (xmasDow === 5) {
    // Dec 25 Fri, Dec 26 Sat -> Mon Dec 28 substitute for St. Stephen's Day
    register(toIsoDate(year, 12, 28), "St. Stephen's Day (Observed)", true);
  } else if (xmasDow === 6) {
    // Dec 25 Sat, Dec 26 Sun -> Mon Dec 27 & Tue Dec 28 substitutes
    register(toIsoDate(year, 12, 27), 'Christmas Day (Observed)', true);
    register(toIsoDate(year, 12, 28), "St. Stephen's Day (Observed)", true);
  } else if (xmasDow === 0) {
    // Dec 25 Sun, Dec 26 Mon -> Tue Dec 27 substitute for Christmas Day
    register(toIsoDate(year, 12, 27), 'Christmas Day (Observed)', true);
  } else if (stephenDow === 6) {
    register(toIsoDate(year, 12, 28), "St. Stephen's Day (Observed)", true);
  }

  return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
}

const holidayCache = new Map<number, Map<string, IrishHolidayInfo>>();

export function getIrishBankHoliday(isoDate: string): IrishHolidayInfo | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const year = Number(isoDate.slice(0, 4));
  let byDate = holidayCache.get(year);
  if (!byDate) {
    byDate = new Map(getIrishBankHolidays(year).map((h) => [h.date, h]));
    holidayCache.set(year, byDate);
  }
  return byDate.get(isoDate) ?? null;
}

export function isWeekendIso(isoDate: string): boolean {
  const d = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  const dow = d.getUTCDay();
  return dow === 0 || dow === 6;
}

export function isAnytimeDayIso(isoDate: string, overrideHoliday?: boolean): boolean {
  if (overrideHoliday === true) return true;
  return isWeekendIso(isoDate) || getIrishBankHoliday(isoDate) !== null;
}
