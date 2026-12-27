-- Harden inactive-employee writes against concurrent delete of an existing id.
--
-- The installed BEFORE INSERT triggers skip inactive-employee checks when
-- NEW.id already exists, so a later UPDATE can judge a legitimate upsert.
-- That existing-id bypass can race with a concurrent delete: the row can
-- disappear after the check, the write becomes a real INSERT, and a forbidden
-- current or future row can be stored.
--
-- This migration keeps company_id normalization in BEFORE INSERT OR UPDATE
-- triggers, because those triggers must still rewrite NEW.company_id.
-- Inactive-employee validation moves to AFTER INSERT OR UPDATE, where an
-- actual INSERT and an actual UPDATE can be distinguished without an
-- existing-id bypass.
--
-- Employee rows are locked FOR SHARE during normalization and validation so a
-- concurrent deactivation cannot commit between the status check and the
-- assignment or vacation write.
--
-- Does not modify existing rows.
-- Does not change RLS policies.
-- Does not change employee history deletion protection.
-- Does not change Europe/Berlin business-date handling.
-- Does not drop montplaner_business_today.
--
-- DO NOT RUN until explicitly approved.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('public.employees') IS NULL
     OR to_regclass('public.shift_assignments') IS NULL
     OR to_regclass('public.vacations') IS NULL THEN
    RAISE EXCEPTION 'Required employee, assignment, or vacation tables are missing.';
  END IF;

  IF to_regprocedure('public.montplaner_business_today()') IS NULL THEN
    RAISE EXCEPTION 'montplaner_business_today() is required and was not found.';
  END IF;

  IF NOT EXISTS (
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
END $$;

CREATE OR REPLACE FUNCTION public.enforce_inactive_employee_assignment_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  emp_company uuid;
BEGIN
  -- BEFORE trigger: preserve company_id normalization only.
  -- Inactive-employee validation runs after the actual INSERT or UPDATE.
  SELECT e.company_id
    INTO emp_company
  FROM public.employees e
  WHERE e.id = NEW.employee_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mitarbeiter wurde nicht gefunden.';
  END IF;

  IF NEW.company_id IS NULL THEN
    NEW.company_id := emp_company;
  ELSIF emp_company IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION 'Schichtzuweisung und Mitarbeiter müssen zur selben Firma gehören.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_inactive_employee_vacation_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  emp_company uuid;
BEGIN
  SELECT e.company_id
    INTO emp_company
  FROM public.employees e
  WHERE e.id = NEW.employee_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mitarbeiter wurde nicht gefunden.';
  END IF;

  IF NEW.company_id IS NULL THEN
    NEW.company_id := emp_company;
  ELSIF emp_company IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION 'Urlaub und Mitarbeiter müssen zur selben Firma gehören.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_inactive_employee_assignment_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  emp_active boolean;
  berlin_today date := public.montplaner_business_today();
BEGIN
  SELECT COALESCE(e.is_active, true)
    INTO emp_active
  FROM public.employees e
  WHERE e.id = NEW.employee_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mitarbeiter wurde nicht gefunden.';
  END IF;

  IF emp_active THEN
    RETURN NULL;
  END IF;

  -- An actual INSERT is always a new assignment. UPSERT of an existing id
  -- becomes UPDATE, so AFTER INSERT does not fire for that path. If a
  -- concurrent delete removes the row first, the write is a real INSERT and
  -- must satisfy the inactive-employee insert rules.
  IF TG_OP = 'INSERT' THEN
    IF NEW.date >= berlin_today THEN
      RAISE EXCEPTION 'Inaktive Mitarbeitende können keine neuen aktuellen oder zukünftigen Schichten erhalten.';
    END IF;
    RETURN NULL;
  END IF;

  -- UPDATE: allow in-place corrections. Block moving or transferring onto today/future dates.
  IF OLD.employee_id IS NOT DISTINCT FROM NEW.employee_id
     AND OLD.date IS NOT DISTINCT FROM NEW.date THEN
    RETURN NULL;
  END IF;

  IF NEW.date >= berlin_today THEN
    RAISE EXCEPTION 'Inaktive Mitarbeitende können bestehende Schichten nicht auf ein aktuelles oder zukünftiges Datum verschieben oder übertragen.';
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_inactive_employee_vacation_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  emp_active boolean;
  berlin_today date := public.montplaner_business_today();
  new_prohibited daterange;
  old_prohibited daterange;
BEGIN
  SELECT COALESCE(e.is_active, true)
    INTO emp_active
  FROM public.employees e
  WHERE e.id = NEW.employee_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mitarbeiter wurde nicht gefunden.';
  END IF;

  IF emp_active THEN
    RETURN NULL;
  END IF;

  IF NEW.end_date >= berlin_today THEN
    new_prohibited := daterange(GREATEST(NEW.start_date, berlin_today), NEW.end_date, '[]');
  ELSE
    new_prohibited := 'empty'::daterange;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT isempty(new_prohibited) THEN
      RAISE EXCEPTION 'Für inaktive Mitarbeitende kann kein neuer aktueller oder zukünftiger Urlaub angelegt werden.';
    END IF;
    RETURN NULL;
  END IF;

  IF OLD.employee_id IS DISTINCT FROM NEW.employee_id THEN
    IF NOT isempty(new_prohibited) THEN
      RAISE EXCEPTION 'Aktueller oder zukünftiger Urlaub kann nicht auf inaktive Mitarbeitende übertragen werden.';
    END IF;
    RETURN NULL;
  END IF;

  IF OLD.end_date >= berlin_today THEN
    old_prohibited := daterange(GREATEST(OLD.start_date, berlin_today), OLD.end_date, '[]');
  ELSE
    old_prohibited := 'empty'::daterange;
  END IF;

  IF NOT (new_prohibited <@ old_prohibited) THEN
    RAISE EXCEPTION 'Urlaub inaktiver Mitarbeitender darf keine zusätzlichen aktuellen oder zukünftigen Urlaubstage erhalten.';
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_shift_assignments_inactive_employee_write ON public.shift_assignments;
DROP TRIGGER IF EXISTS trg_vacations_inactive_employee_write ON public.vacations;
DROP TRIGGER IF EXISTS trg_shift_assignments_inactive_employee_validate ON public.shift_assignments;
DROP TRIGGER IF EXISTS trg_vacations_inactive_employee_validate ON public.vacations;

CREATE TRIGGER trg_shift_assignments_inactive_employee_write
BEFORE INSERT OR UPDATE ON public.shift_assignments
FOR EACH ROW
EXECUTE FUNCTION public.enforce_inactive_employee_assignment_write();

CREATE TRIGGER trg_vacations_inactive_employee_write
BEFORE INSERT OR UPDATE ON public.vacations
FOR EACH ROW
EXECUTE FUNCTION public.enforce_inactive_employee_vacation_write();

CREATE TRIGGER trg_shift_assignments_inactive_employee_validate
AFTER INSERT OR UPDATE ON public.shift_assignments
FOR EACH ROW
EXECUTE FUNCTION public.validate_inactive_employee_assignment_write();

CREATE TRIGGER trg_vacations_inactive_employee_validate
AFTER INSERT OR UPDATE ON public.vacations
FOR EACH ROW
EXECUTE FUNCTION public.validate_inactive_employee_vacation_write();

COMMIT;
