-- Tenant reference integrity for Montplaner.
--
-- Adds composite foreign keys so company-scoped references must stay inside
-- the same company, including when a parent company_id later changes.
-- Adds a store-template trigger so new or changed assignments cannot place a
-- store-specific template at a different store.
--
-- Does not modify existing rows.
-- Does not change RLS policies.
-- Does not change existing inactive-employee triggers.
-- Does not change existing employee deletion protection.
-- Does not change existing single-column foreign keys or their ON DELETE actions.
-- Does not install calculate_employee_hours.
--
-- Existing same-company assignments that already use a store-specific template
-- at another store are preserved. They remain editable when shift_id and
-- store_id do not change.
--
-- Store-template compatibility is enforced AFTER INSERT OR UPDATE. An actual
-- INSERT is always checked. An actual UPDATE is checked only when shift_id or
-- store_id changes. This avoids a BEFORE INSERT existing-id bypass, which can
-- race with a concurrent delete and then insert a new incompatible assignment.
-- Compatibility checks lock the template row FOR SHARE so a concurrent template
-- store change cannot commit between the check and the assignment write.
-- Existing assignments are never rewritten when a template changes.
--
-- Non-global templates with NULL store_id remain valid. They are not treated
-- as store-specific, so an assignment may use any same-company store.
-- Global templates must keep store_id NULL. The assignment stores the selected
-- store separately.
--
-- Requires PostgreSQL 15 or later because nullable composite foreign keys use
-- column-specific ON DELETE SET NULL (store_id). A plain composite
-- ON DELETE SET NULL would also null company_id and is not used.
--
-- DO NOT RUN until explicitly approved.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  version_num integer;
  assignment_employee_del "char";
  vacation_employee_del "char";
  mismatch_count integer;
BEGIN
  version_num := current_setting('server_version_num')::integer;
  IF version_num < 150000 THEN
    RAISE EXCEPTION 'PostgreSQL 15 or later is required for column-specific ON DELETE SET NULL. Current server_version_num is %.', version_num;
  END IF;

  IF to_regclass('public.employees') IS NULL
     OR to_regclass('public.stores') IS NULL
     OR to_regclass('public.shifts') IS NULL
     OR to_regclass('public.shift_assignments') IS NULL
     OR to_regclass('public.vacations') IS NULL THEN
    RAISE EXCEPTION 'Required tenant tables are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'employees'
      AND column_name = 'company_id' AND is_nullable = 'NO'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'stores'
      AND column_name = 'company_id' AND is_nullable = 'NO'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'shifts'
      AND column_name = 'company_id' AND is_nullable = 'NO'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'shift_assignments'
      AND column_name = 'company_id' AND is_nullable = 'NO'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'vacations'
      AND column_name = 'company_id' AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'company_id must exist and be NOT NULL on employees, stores, shifts, shift_assignments, and vacations.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'employees' AND column_name = 'store_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'shifts' AND column_name = 'store_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'shifts' AND column_name = 'is_global'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'shift_assignments' AND column_name = 'store_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'shift_assignments' AND column_name = 'shift_id'
  ) THEN
    RAISE EXCEPTION 'Required store_id, shift_id, or is_global columns are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_employees_apply_company'
      AND tgrelid = 'public.employees'::regclass
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_stores_apply_company'
      AND tgrelid = 'public.stores'::regclass
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_shifts_apply_company'
      AND tgrelid = 'public.shifts'::regclass
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_shift_assignments_apply_company'
      AND tgrelid = 'public.shift_assignments'::regclass
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_vacations_apply_company'
      AND tgrelid = 'public.vacations'::regclass
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Existing apply_tenant_company_id triggers are required and were not found.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_shift_assignments_inactive_employee_write'
      AND tgrelid = 'public.shift_assignments'::regclass
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_vacations_inactive_employee_write'
      AND tgrelid = 'public.vacations'::regclass
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Existing inactive-employee write triggers are required and were not found.';
  END IF;

  SELECT c.confdeltype
    INTO assignment_employee_del
  FROM pg_constraint c
  WHERE c.conname = 'shift_assignments_employee_id_fkey'
    AND c.conrelid = 'public.shift_assignments'::regclass
    AND c.contype = 'f';

  SELECT c.confdeltype
    INTO vacation_employee_del
  FROM pg_constraint c
  WHERE c.conname = 'vacations_employee_id_fkey'
    AND c.conrelid = 'public.vacations'::regclass
    AND c.contype = 'f';

  IF assignment_employee_del IS DISTINCT FROM 'r' OR vacation_employee_del IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'Employee history protection must already be ON DELETE RESTRICT before tenant reference integrity is installed.';
  END IF;

  SELECT count(*) INTO mismatch_count
  FROM public.employees e
  JOIN public.stores s ON s.id = e.store_id
  WHERE e.store_id IS NOT NULL
    AND s.company_id IS DISTINCT FROM e.company_id;
  IF mismatch_count > 0 THEN
    RAISE EXCEPTION 'Existing cross-company employees.store_id rows were found: %.', mismatch_count;
  END IF;

  SELECT count(*) INTO mismatch_count
  FROM public.shifts sh
  JOIN public.stores s ON s.id = sh.store_id
  WHERE sh.store_id IS NOT NULL
    AND s.company_id IS DISTINCT FROM sh.company_id;
  IF mismatch_count > 0 THEN
    RAISE EXCEPTION 'Existing cross-company shifts.store_id rows were found: %.', mismatch_count;
  END IF;

  SELECT count(*) INTO mismatch_count
  FROM public.shift_assignments a
  JOIN public.employees e ON e.id = a.employee_id
  WHERE e.company_id IS DISTINCT FROM a.company_id;
  IF mismatch_count > 0 THEN
    RAISE EXCEPTION 'Existing cross-company shift_assignments.employee_id rows were found: %.', mismatch_count;
  END IF;

  SELECT count(*) INTO mismatch_count
  FROM public.shift_assignments a
  JOIN public.stores s ON s.id = a.store_id
  WHERE a.store_id IS NOT NULL
    AND s.company_id IS DISTINCT FROM a.company_id;
  IF mismatch_count > 0 THEN
    RAISE EXCEPTION 'Existing cross-company shift_assignments.store_id rows were found: %.', mismatch_count;
  END IF;

  SELECT count(*) INTO mismatch_count
  FROM public.shift_assignments a
  JOIN public.shifts sh ON sh.id = a.shift_id
  WHERE a.shift_id IS NOT NULL
    AND sh.company_id IS DISTINCT FROM a.company_id;
  IF mismatch_count > 0 THEN
    RAISE EXCEPTION 'Existing cross-company shift_assignments.shift_id rows were found: %.', mismatch_count;
  END IF;

  SELECT count(*) INTO mismatch_count
  FROM public.vacations v
  JOIN public.employees e ON e.id = v.employee_id
  WHERE e.company_id IS DISTINCT FROM v.company_id;
  IF mismatch_count > 0 THEN
    RAISE EXCEPTION 'Existing cross-company vacations.employee_id rows were found: %.', mismatch_count;
  END IF;

  SELECT count(*) INTO mismatch_count
  FROM public.shifts
  WHERE COALESCE(is_global, false) AND store_id IS NOT NULL;
  IF mismatch_count > 0 THEN
    RAISE EXCEPTION 'Existing global shift templates with a non-null store_id were found: %.', mismatch_count;
  END IF;
END $$;

ALTER TABLE public.employees
  ADD CONSTRAINT employees_id_company_id_key UNIQUE (id, company_id);

ALTER TABLE public.stores
  ADD CONSTRAINT stores_id_company_id_key UNIQUE (id, company_id);

ALTER TABLE public.shifts
  ADD CONSTRAINT shifts_id_company_id_key UNIQUE (id, company_id);

ALTER TABLE public.employees
  ADD CONSTRAINT employees_store_company_fkey
  FOREIGN KEY (store_id, company_id)
  REFERENCES public.stores (id, company_id)
  ON DELETE SET NULL (store_id)
  ON UPDATE NO ACTION;

ALTER TABLE public.shifts
  ADD CONSTRAINT shifts_store_company_fkey
  FOREIGN KEY (store_id, company_id)
  REFERENCES public.stores (id, company_id)
  ON DELETE SET NULL (store_id)
  ON UPDATE NO ACTION;

ALTER TABLE public.shift_assignments
  ADD CONSTRAINT shift_assignments_employee_company_fkey
  FOREIGN KEY (employee_id, company_id)
  REFERENCES public.employees (id, company_id)
  ON DELETE RESTRICT
  ON UPDATE NO ACTION;

ALTER TABLE public.shift_assignments
  ADD CONSTRAINT shift_assignments_store_company_fkey
  FOREIGN KEY (store_id, company_id)
  REFERENCES public.stores (id, company_id)
  ON DELETE CASCADE
  ON UPDATE NO ACTION;

ALTER TABLE public.shift_assignments
  ADD CONSTRAINT shift_assignments_shift_company_fkey
  FOREIGN KEY (shift_id, company_id)
  REFERENCES public.shifts (id, company_id)
  ON DELETE CASCADE
  ON UPDATE NO ACTION;

ALTER TABLE public.vacations
  ADD CONSTRAINT vacations_employee_company_fkey
  FOREIGN KEY (employee_id, company_id)
  REFERENCES public.employees (id, company_id)
  ON DELETE RESTRICT
  ON UPDATE NO ACTION;

ALTER TABLE public.shifts
  ADD CONSTRAINT shifts_global_store_null_check
  CHECK (NOT COALESCE(is_global, false) OR store_id IS NULL);

CREATE OR REPLACE FUNCTION public.enforce_assignment_store_template()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  shift_store uuid;
  shift_global boolean;
BEGIN
  -- Status rows and other assignments without a template stay valid.
  IF NEW.shift_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Existing mismatched assignments remain editable when the template and
  -- store references themselves do not change. Those corrections do not
  -- re-check the template, including while a concurrent template edit runs.
  IF TG_OP = 'UPDATE'
     AND NEW.shift_id IS NOT DISTINCT FROM OLD.shift_id
     AND NEW.store_id IS NOT DISTINCT FROM OLD.store_id THEN
    RETURN NULL;
  END IF;

  SELECT sh.store_id, COALESCE(sh.is_global, false)
    INTO shift_store, shift_global
  FROM public.shifts sh
  WHERE sh.id = NEW.shift_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Die Schichtvorlage wurde nicht gefunden.';
  END IF;

  -- Global templates, and non-global templates with NULL store_id, are not
  -- bound to one store. Company identity is enforced by the composite keys.
  IF shift_global OR shift_store IS NULL THEN
    RETURN NULL;
  END IF;

  IF NEW.store_id IS NOT DISTINCT FROM shift_store THEN
    RETURN NULL;
  END IF;

  -- An actual INSERT, or an UPDATE that changes shift_id or store_id, must
  -- match the locked template store. UPSERT of an existing id becomes UPDATE,
  -- so AFTER INSERT does not fire for that path.
  RAISE EXCEPTION 'Diese Schichtvorlage ist nur für ihre zugeordnete Filiale zulässig.';
END;
$$;

DROP TRIGGER IF EXISTS trg_shift_assignments_store_template ON public.shift_assignments;
CREATE TRIGGER trg_shift_assignments_store_template
AFTER INSERT OR UPDATE ON public.shift_assignments
FOR EACH ROW
EXECUTE FUNCTION public.enforce_assignment_store_template();

COMMIT;
