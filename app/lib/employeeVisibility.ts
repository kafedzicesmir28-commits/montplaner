/** Business calendar for Montplaner scheduling rules. */
export const BUSINESS_TIME_ZONE = 'Europe/Berlin';

/** Missing `is_active` is treated as active for legacy rows. */
export function isEmployeeActive(employee: { is_active?: boolean | null }): boolean {
  return employee.is_active ?? true;
}

/** Current date in Europe/Berlin as YYYY-MM-DD, independent of browser timezone. */
export function todayYmd(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Local Date whose Y-M-D components match the Europe/Berlin calendar day. */
export function berlinCalendarDate(now = new Date()): Date {
  const [year, month, day] = todayYmd(now).split('-').map(Number);
  return new Date(year!, (month ?? 1) - 1, day ?? 1);
}

export function berlinYear(now = new Date()): number {
  return berlinCalendarDate(now).getFullYear();
}

export function berlinMonthIndex(now = new Date()): number {
  return berlinCalendarDate(now).getMonth();
}

export function berlinYearMonth(now = new Date()): string {
  return todayYmd(now).slice(0, 7);
}

/** Dates before today are historical and may be completed after deactivation. */
export function isHistoricalDate(dateStr: string, today = todayYmd()): boolean {
  return dateStr < today;
}

/** Active employees can always be planned. Inactive employees may only receive new records on historical dates. */
export function canCreateAssignmentsForEmployee(employee: { is_active?: boolean | null }): boolean {
  return isEmployeeActive(employee);
}

export function canCreateAssignmentOnDate(
  employee: { is_active?: boolean | null },
  dateStr: string,
  today = todayYmd()
): boolean {
  return isEmployeeActive(employee) || isHistoricalDate(dateStr, today);
}

/** New vacations for inactive employees are allowed only when the whole period is historical. */
export function canCreateVacationForEmployee(
  employee: { is_active?: boolean | null },
  endDate: string,
  today = todayYmd()
): boolean {
  return isEmployeeActive(employee) || endDate < today;
}

export function addDaysYmd(dateStr: string, days: number): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(year!, month! - 1, day! + days));
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Inclusive calendar-day range as YYYY-MM-DD, without UTC conversion. */
export function eachCalendarDay(start: string, end: string): string[] {
  if (!start || !end || end < start) return [];
  const days: string[] = [];
  for (let cursor = start; cursor <= end; cursor = addDaysYmd(cursor, 1)) {
    days.push(cursor);
  }
  return days;
}

/** Today/future calendar days covered by a vacation range. */
export function vacationCurrentOrFutureDays(
  startDate: string,
  endDate: string,
  today = todayYmd()
): string[] {
  if (endDate < today) return [];
  const from = startDate > today ? startDate : today;
  const days: string[] = [];
  for (let cursor = from; cursor <= endDate; cursor = addDaysYmd(cursor, 1)) {
    days.push(cursor);
  }
  return days;
}

/**
 * Inactive employees may correct an existing assignment when employee and date stay the same.
 * Moving or transferring onto a today/future date is blocked. Historical destinations stay allowed.
 */
export function canUpdateAssignmentForEmployee(
  employee: { is_active?: boolean | null },
  next: { employeeId: string; date: string },
  previous: { employeeId: string; date: string },
  today = todayYmd()
): boolean {
  if (isEmployeeActive(employee)) return true;
  if (previous.employeeId === next.employeeId && previous.date === next.date) return true;
  return isHistoricalDate(next.date, today);
}

/**
 * Inactive employees may correct vacations when the change does not add today/future vacation days
 * and does not transfer a current/future vacation onto an inactive employee.
 */
export function canUpdateVacationForEmployee(
  employee: { is_active?: boolean | null },
  next: { employeeId: string; startDate: string; endDate: string },
  previous: { employeeId: string; startDate: string; endDate: string },
  today = todayYmd()
): boolean {
  if (isEmployeeActive(employee)) return true;
  const nextDays = vacationCurrentOrFutureDays(next.startDate, next.endDate, today);
  if (previous.employeeId !== next.employeeId) {
    return nextDays.length === 0;
  }
  const previousDays = new Set(vacationCurrentOrFutureDays(previous.startDate, previous.endDate, today));
  return nextDays.every((day) => previousDays.has(day));
}

export function vacationOverlapsRange(
  startDate: string,
  endDate: string,
  rangeStart: string,
  rangeEnd: string
): boolean {
  return startDate <= rangeEnd && endDate >= rangeStart;
}

export function employeeIdsWithActivityInRange(
  assignments: Array<{ employee_id: string; date: string }>,
  vacations: Array<{ employee_id: string; start_date: string; end_date: string }>,
  rangeStart: string,
  rangeEnd: string
): Set<string> {
  const ids = new Set<string>();
  for (const assignment of assignments) {
    if (assignment.date >= rangeStart && assignment.date <= rangeEnd) {
      ids.add(assignment.employee_id);
    }
  }
  for (const vacation of vacations) {
    if (vacationOverlapsRange(vacation.start_date, vacation.end_date, rangeStart, rangeEnd)) {
      ids.add(vacation.employee_id);
    }
  }
  return ids;
}

/** Active employees, plus inactive employees who already have activity in the viewed period. */
export function filterEmployeesForPeriod<T extends { id: string; is_active?: boolean | null }>(
  employees: T[],
  activityIds: Set<string>
): T[] {
  return employees.filter((employee) => isEmployeeActive(employee) || activityIds.has(employee.id));
}

export function employeeOptionLabel(
  employee: { name: string; is_active?: boolean | null },
  inactiveLabel: string
): string {
  return isEmployeeActive(employee) ? employee.name : `${employee.name} (${inactiveLabel})`;
}
