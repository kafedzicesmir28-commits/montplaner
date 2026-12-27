-- Rollback for app/supabase/migration-tenant-reference-integrity.sql
--
-- Removes only the composite tenant-reference constraints, the global-shift
-- store check, and the store-template trigger created by that migration.
--
-- Does not delete, update, or recreate existing records.
-- Does not change RLS policies.
-- Does not remove apply_tenant_company_id triggers.
-- Does not remove inactive-employee write triggers.
-- Does not change existing single-column foreign keys or employee
-- ON DELETE RESTRICT protection.
--
-- After rollback, cross-company references and new store-template mismatches
-- are no longer rejected by these added protections.
--
-- DO NOT RUN until explicitly approved.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DROP TRIGGER IF EXISTS trg_shift_assignments_store_template ON public.shift_assignments;
DROP FUNCTION IF EXISTS public.enforce_assignment_store_template();

ALTER TABLE public.shifts
  DROP CONSTRAINT IF EXISTS shifts_global_store_null_check;

ALTER TABLE public.vacations
  DROP CONSTRAINT IF EXISTS vacations_employee_company_fkey;

ALTER TABLE public.shift_assignments
  DROP CONSTRAINT IF EXISTS shift_assignments_shift_company_fkey;

ALTER TABLE public.shift_assignments
  DROP CONSTRAINT IF EXISTS shift_assignments_store_company_fkey;

ALTER TABLE public.shift_assignments
  DROP CONSTRAINT IF EXISTS shift_assignments_employee_company_fkey;

ALTER TABLE public.shifts
  DROP CONSTRAINT IF EXISTS shifts_store_company_fkey;

ALTER TABLE public.employees
  DROP CONSTRAINT IF EXISTS employees_store_company_fkey;

ALTER TABLE public.shifts
  DROP CONSTRAINT IF EXISTS shifts_id_company_id_key;

ALTER TABLE public.stores
  DROP CONSTRAINT IF EXISTS stores_id_company_id_key;

ALTER TABLE public.employees
  DROP CONSTRAINT IF EXISTS employees_id_company_id_key;

COMMIT;
