import { supabase } from '@/lib/supabaseClient';
import {
  canCreateAssignmentOnDate,
  canCreateVacationForEmployee,
  canUpdateAssignmentForEmployee,
  canUpdateVacationForEmployee,
} from '@/lib/employeeVisibility';
import { t } from '@/lib/translations';

async function loadEmployeeActiveFlag(employeeId: string): Promise<{ is_active?: boolean | null }> {
  // RLS employees_company_isolation limits this lookup to the caller's tenant
  // (or all companies for superadmin). Cross-tenant ids therefore look missing.
  const { data, error } = await supabase
    .from('employees')
    .select('is_active, company_id')
    .eq('id', employeeId)
    .maybeSingle();
  if (error) throw error;
  if (!data) {
    throw new Error('Mitarbeiter wurde nicht gefunden.');
  }
  return data;
}

/** Blocks new current/future assignments for inactive employees. Historical completion stays allowed. */
export async function assertCanInsertAssignment(employeeId: string, dateStr: string): Promise<void> {
  const employee = await loadEmployeeActiveFlag(employeeId);
  if (!canCreateAssignmentOnDate(employee, dateStr)) {
    throw new Error(t.plannerInactiveNoNewAssignment);
  }
}

/** Blocks new current/future vacations for inactive employees. Historical completion stays allowed. */
export async function assertCanInsertVacation(employeeId: string, endDate: string): Promise<void> {
  const employee = await loadEmployeeActiveFlag(employeeId);
  if (!canCreateVacationForEmployee(employee, endDate)) {
    throw new Error(t.inactiveEmployeeNoNewVacation);
  }
}

export async function assertCanUpdateAssignment(
  next: { employeeId: string; date: string },
  previous: { employeeId: string; date: string }
): Promise<void> {
  const employee = await loadEmployeeActiveFlag(next.employeeId);
  if (!canUpdateAssignmentForEmployee(employee, next, previous)) {
    throw new Error(t.plannerInactiveNoNewAssignment);
  }
}

export async function assertCanUpdateVacation(
  next: { employeeId: string; startDate: string; endDate: string },
  previous: { employeeId: string; startDate: string; endDate: string }
): Promise<void> {
  const employee = await loadEmployeeActiveFlag(next.employeeId);
  if (!canUpdateVacationForEmployee(employee, next, previous)) {
    throw new Error(t.inactiveEmployeeNoNewVacation);
  }
}

const EMPLOYEE_HISTORY_FK_NAMES = [
  'shift_assignments_employee_id_fkey',
  'vacations_employee_id_fkey',
] as const;

function errorText(error: unknown): string {
  if (!error || typeof error !== 'object') return String(error ?? '');
  const record = error as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown };
  return [record.code, record.message, record.details, record.hint]
    .filter((part) => typeof part === 'string' && part.trim())
    .join(' ');
}

/** True when Postgres blocked employee deletion because assignments or vacations still exist. */
export function isEmployeeHistoryForeignKeyViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (code !== '23503') return false;
  const text = errorText(error);
  if (EMPLOYEE_HISTORY_FK_NAMES.some((name) => text.includes(name))) return true;
  // PostgREST sometimes omits the constraint name and only names the child table.
  return text.includes('shift_assignments') || text.includes('vacations');
}

/**
 * Returns whether the employee still has assignments or vacations.
 * Uses the caller client, so RLS keeps the lookup inside the current tenant.
 * Throws if either dependency check fails.
 */
export async function employeeHasHistoryRecords(employeeId: string): Promise<boolean> {
  const [assignmentRes, vacationRes] = await Promise.all([
    supabase
      .from('shift_assignments')
      .select('id', { count: 'exact', head: true })
      .eq('employee_id', employeeId),
    supabase
      .from('vacations')
      .select('id', { count: 'exact', head: true })
      .eq('employee_id', employeeId),
  ]);

  if (assignmentRes.error) throw assignmentRes.error;
  if (vacationRes.error) throw vacationRes.error;
  if (assignmentRes.count == null || vacationRes.count == null) {
    throw new Error(t.employeeDependencyCheckFailed);
  }

  return assignmentRes.count > 0 || vacationRes.count > 0;
}
