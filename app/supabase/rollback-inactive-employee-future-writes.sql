-- Rollback for app/supabase/migration-inactive-employee-future-writes.sql
-- Removes only the inactive-employee enforcement triggers and functions.
-- Does not change employee, assignment, or vacation rows, and does not alter RLS policies.
--
-- DO NOT RUN until explicitly approved.

BEGIN;

DROP TRIGGER IF EXISTS trg_shift_assignments_inactive_future_insert ON public.shift_assignments;
DROP TRIGGER IF EXISTS trg_vacations_inactive_future_insert ON public.vacations;
DROP TRIGGER IF EXISTS trg_shift_assignments_inactive_employee_write ON public.shift_assignments;
DROP TRIGGER IF EXISTS trg_vacations_inactive_employee_write ON public.vacations;

DROP FUNCTION IF EXISTS public.enforce_inactive_employee_future_assignment();
DROP FUNCTION IF EXISTS public.enforce_inactive_employee_future_vacation();
DROP FUNCTION IF EXISTS public.enforce_inactive_employee_assignment_write();
DROP FUNCTION IF EXISTS public.enforce_inactive_employee_vacation_write();
DROP FUNCTION IF EXISTS public.montplaner_business_today();

COMMIT;
