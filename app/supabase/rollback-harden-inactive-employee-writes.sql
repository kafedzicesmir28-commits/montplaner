-- Rollback for app/supabase/migration-harden-inactive-employee-writes.sql
--
-- Restores the previous BEFORE INSERT OR UPDATE inactive-employee triggers,
-- including their existing-id upsert bypass and company_id normalization.
-- Removes only the AFTER validation triggers and functions added by the
-- hardening migration.
--
-- Does not delete, update, or recreate existing records.
-- Does not change RLS policies.
-- Does not remove apply_tenant_company_id triggers.
-- Does not remove employee history deletion protection.
-- Does not drop montplaner_business_today.
--
-- After rollback, the previous existing-id insert bypass is restored.
--
-- DO NOT RUN until explicitly approved.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DROP TRIGGER IF EXISTS trg_shift_assignments_inactive_employee_validate ON public.shift_assignments;
DROP TRIGGER IF EXISTS trg_vacations_inactive_employee_validate ON public.vacations;

DROP FUNCTION IF EXISTS public.validate_inactive_employee_assignment_write();
DROP FUNCTION IF EXISTS public.validate_inactive_employee_vacation_write();

CREATE OR REPLACE FUNCTION public.enforce_inactive_employee_assignment_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  emp_active boolean;
  emp_company uuid;
  berlin_today date := public.montplaner_business_today();
BEGIN
  -- UPSERT fires BEFORE INSERT first. If the row already exists, skip insert rules
  -- and let the later BEFORE UPDATE trigger judge the correction.
  IF TG_OP = 'INSERT' AND NEW.id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.shift_assignments sa WHERE sa.id = NEW.id
  ) THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(e.is_active, true), e.company_id
    INTO emp_active, emp_company
  FROM public.employees e
  WHERE e.id = NEW.employee_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mitarbeiter wurde nicht gefunden.';
  END IF;

  -- Keep tenant ownership aligned even when a privileged writer omits company_id.
  IF NEW.company_id IS NULL THEN
    NEW.company_id := emp_company;
  ELSIF emp_company IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION 'Schichtzuweisung und Mitarbeiter müssen zur selben Firma gehören.';
  END IF;

  IF emp_active THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.date >= berlin_today THEN
      RAISE EXCEPTION 'Inaktive Mitarbeitende können keine neuen aktuellen oder zukünftigen Schichten erhalten.';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: allow in-place corrections. Block moving or transferring onto today/future dates.
  IF OLD.employee_id IS NOT DISTINCT FROM NEW.employee_id
     AND OLD.date IS NOT DISTINCT FROM NEW.date THEN
    RETURN NEW;
  END IF;

  IF NEW.date >= berlin_today THEN
    RAISE EXCEPTION 'Inaktive Mitarbeitende können bestehende Schichten nicht auf ein aktuelles oder zukünftiges Datum verschieben oder übertragen.';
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
  emp_active boolean;
  emp_company uuid;
  berlin_today date := public.montplaner_business_today();
  new_prohibited daterange;
  old_prohibited daterange;
BEGIN
  IF TG_OP = 'INSERT' AND NEW.id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.vacations v WHERE v.id = NEW.id
  ) THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(e.is_active, true), e.company_id
    INTO emp_active, emp_company
  FROM public.employees e
  WHERE e.id = NEW.employee_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mitarbeiter wurde nicht gefunden.';
  END IF;

  IF NEW.company_id IS NULL THEN
    NEW.company_id := emp_company;
  ELSIF emp_company IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION 'Urlaub und Mitarbeiter müssen zur selben Firma gehören.';
  END IF;

  IF emp_active THEN
    RETURN NEW;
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
    RETURN NEW;
  END IF;

  IF OLD.employee_id IS DISTINCT FROM NEW.employee_id THEN
    IF NOT isempty(new_prohibited) THEN
      RAISE EXCEPTION 'Aktueller oder zukünftiger Urlaub kann nicht auf inaktive Mitarbeitende übertragen werden.';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.end_date >= berlin_today THEN
    old_prohibited := daterange(GREATEST(OLD.start_date, berlin_today), OLD.end_date, '[]');
  ELSE
    old_prohibited := 'empty'::daterange;
  END IF;

  IF NOT (new_prohibited <@ old_prohibited) THEN
    RAISE EXCEPTION 'Urlaub inaktiver Mitarbeitender darf keine zusätzlichen aktuellen oder zukünftigen Urlaubstage erhalten.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_shift_assignments_inactive_employee_write ON public.shift_assignments;
DROP TRIGGER IF EXISTS trg_vacations_inactive_employee_write ON public.vacations;

CREATE TRIGGER trg_shift_assignments_inactive_employee_write
BEFORE INSERT OR UPDATE ON public.shift_assignments
FOR EACH ROW
EXECUTE FUNCTION public.enforce_inactive_employee_assignment_write();

CREATE TRIGGER trg_vacations_inactive_employee_write
BEFORE INSERT OR UPDATE ON public.vacations
FOR EACH ROW
EXECUTE FUNCTION public.enforce_inactive_employee_vacation_write();

COMMIT;
