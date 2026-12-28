-- Rollback for app/supabase/migration-protect-employee-history.sql
-- Restores only:
--   public.shift_assignments_employee_id_fkey to ON DELETE CASCADE
--   public.vacations_employee_id_fkey to ON DELETE CASCADE
--
-- WARNING: rollback removes historical deletion protection.
-- After rollback, deleting an employee again cascades to that employee's
-- shift assignments and vacations.
--
-- Does not delete, update, or recreate existing records.
-- Does not disable RLS or triggers.
-- Does not change shift-related, store-related, or company-related foreign keys.
--
-- DO NOT RUN until explicitly approved.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  assignment_def text;
  vacation_def text;
  assignment_del "char";
  vacation_del "char";
  assignment_parent oid;
  vacation_parent oid;
BEGIN
  SELECT pg_get_constraintdef(c.oid), c.confdeltype, c.confrelid
    INTO assignment_def, assignment_del, assignment_parent
  FROM pg_constraint c
  WHERE c.conname = 'shift_assignments_employee_id_fkey'
    AND c.conrelid = 'public.shift_assignments'::regclass
    AND c.contype = 'f';

  IF assignment_def IS NULL THEN
    RAISE EXCEPTION 'Expected constraint shift_assignments_employee_id_fkey was not found on public.shift_assignments.';
  END IF;

  IF assignment_parent IS DISTINCT FROM 'public.employees'::regclass THEN
    RAISE EXCEPTION 'shift_assignments_employee_id_fkey does not reference public.employees.';
  END IF;

  IF assignment_del IS DISTINCT FROM 'r'
     OR assignment_def NOT IN (
       'FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE RESTRICT',
       'FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT'
     ) THEN
    RAISE EXCEPTION 'shift_assignments_employee_id_fkey is not the expected RESTRICT definition: %', assignment_def;
  END IF;

  SELECT pg_get_constraintdef(c.oid), c.confdeltype, c.confrelid
    INTO vacation_def, vacation_del, vacation_parent
  FROM pg_constraint c
  WHERE c.conname = 'vacations_employee_id_fkey'
    AND c.conrelid = 'public.vacations'::regclass
    AND c.contype = 'f';

  IF vacation_def IS NULL THEN
    RAISE EXCEPTION 'Expected constraint vacations_employee_id_fkey was not found on public.vacations.';
  END IF;

  IF vacation_parent IS DISTINCT FROM 'public.employees'::regclass THEN
    RAISE EXCEPTION 'vacations_employee_id_fkey does not reference public.employees.';
  END IF;

  IF vacation_del IS DISTINCT FROM 'r'
     OR vacation_def NOT IN (
       'FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE RESTRICT',
       'FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT'
     ) THEN
    RAISE EXCEPTION 'vacations_employee_id_fkey is not the expected RESTRICT definition: %', vacation_def;
  END IF;
END $$;

ALTER TABLE public.shift_assignments
  DROP CONSTRAINT shift_assignments_employee_id_fkey;

ALTER TABLE public.shift_assignments
  ADD CONSTRAINT shift_assignments_employee_id_fkey
  FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE CASCADE;

ALTER TABLE public.vacations
  DROP CONSTRAINT vacations_employee_id_fkey;

ALTER TABLE public.vacations
  ADD CONSTRAINT vacations_employee_id_fkey
  FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE CASCADE;

COMMIT;
