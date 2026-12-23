// Date maths for the content calendar. Dates are plain "YYYY-MM-DD" strings (a publish day, not an
// instant), computed in UTC so they never shift with the viewer's time zone.

const pad = (n) => String(n).padStart(2, '0');
export const isoDay = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

/** Today in the viewer's local calendar, as YYYY-MM-DD. */
export function localToday(now = new Date()) {
  return isoDay(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** Weeks (Monday first) covering the given month; days outside it are included to fill the grid. */
export function monthGrid(year, month) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (first.getUTCDay() + 6) % 7; // Monday = 0
  const start = Date.UTC(year, month - 1, 1 - offset);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const weeks = Math.ceil((offset + daysInMonth) / 7);
  return Array.from({ length: weeks }, (_, w) => Array.from({ length: 7 }, (_, d) => {
    const t = new Date(start + (w * 7 + d) * 86400000);
    return { day: isoDay(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()), inMonth: t.getUTCMonth() === month - 1 };
  }));
}

export function addMonths(year, month, delta) {
  const t = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1 };
}

/** Whole days from `from` to `to` (both YYYY-MM-DD); negative when `to` is earlier. */
export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

/**
 * Scheduled projects that need attention: due within `withinDays` (or overdue) and not yet exported.
 * @returns {Array<{project: object, days: number}>} soonest first
 */
export function upcoming(projects, today, withinDays = 14) {
  return projects.filter((p) => p.plannedFor)
    .map((p) => ({ project: p, days: daysBetween(today, p.plannedFor) }))
    .filter((x) => x.days <= withinDays && !['exported', 'tested'].includes(x.project.stage))
    .sort((a, b) => a.days - b.days || a.project.title.localeCompare(b.project.title));
}
