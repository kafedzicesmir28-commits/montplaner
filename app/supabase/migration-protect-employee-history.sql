-- Protect employee history by replacing only the two confirmed employee FKs.
-- Changes:
--   public.shift_assignments_employee_id_fkey: ON DELETE CASCADE -> ON DELETE RESTRICT
--   public.vacations_employee_id_fkey:         ON DELETE CASCADE -> ON DELETE RESTRICT
--
-- Does not delete, update, or recreate existing records.
-- Does not disable RLS or triggers.
-- Does not change shift-related, store-related, or company-related foreign keys.
-- Does not install calculate_employee_hours.
--
-- After this migration, deleting an employee who still has assignments or
-- vacations fails with PostgreSQL foreign-key violation 23503.
-- Superadmin company deletion remains compatible because that route deletes
-- assignments and vacations before employees.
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

  IF assignment_del IS DISTINCT FROM 'c'
     OR assignment_def NOT IN (
       'FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE',
       'FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE CASCADE'
     ) THEN
    RAISE EXCEPTION 'shift_assignments_employee_id_fkey differs from the verified definition: %', assignment_def;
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

  IF vacation_del IS DISTINCT FROM 'c'
     OR vacation_def NOT IN (
       'FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE',
       'FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE CASCADE'
     ) THEN
    RAISE EXCEPTION 'vacations_employee_id_fkey differs from the verified definition: %', vacation_def;
  END IF;
END $$;

ALTER TABLE public.shift_assignments
  DROP CONSTRAINT shift_assignments_employee_id_fkey;

ALTER TABLE public.shift_assignments
  ADD CONSTRAINT shift_assignments_employee_id_fkey
  FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT;

ALTER TABLE public.vacations
  DROP CONSTRAINT vacations_employee_id_fkey;

ALTER TABLE public.vacations
  ADD CONSTRAINT vacations_employee_id_fkey
  FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT;

COMMIT;
