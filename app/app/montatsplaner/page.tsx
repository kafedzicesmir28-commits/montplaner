'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import AuthGuard from '@/components/AuthGuard';
import Layout from '@/components/Layout';
import { Montatsplaner, type HeaderEmployee } from '@/components/montatsplaner';
import { PlannerStateManager, usePlanner } from '@/components/montatsplaner/PlannerStateManager';
import { exportPlannerExcel, exportPlannerPdf } from '@/components/montatsplaner/exportService';
import { supabase } from '@/lib/supabaseClient';
import { t } from '@/lib/translations';
import { formatErrorMessage } from '@/lib/utils';
import { getCurrentAuthProfile } from '@/lib/authProfile';
import { fetchAllPaged } from '@/lib/supabasePaged';
import {
  berlinYear,
  employeeIdsWithActivityInRange,
  filterEmployeesForPeriod,
} from '@/lib/employeeVisibility';
import type { Vacation } from '@/types/database';

const MONTH_OPTIONS = [
  { key: 'januar', label: 'Januar' },
  { key: 'februar', label: 'Februar' },
  { key: 'märz', label: 'Marz' },
  { key: 'april', label: 'April' },
  { key: 'mai', label: 'Mai' },
  { key: 'juni', label: 'Juni' },
  { key: 'juli', label: 'Juli' },
  { key: 'august', label: 'August' },
  { key: 'september', label: 'September' },
  { key: 'oktober', label: 'Oktober' },
  { key: 'november', label: 'November' },
  { key: 'dezember', label: 'Dezember' },
] as const;

function MontatsplanerExports({ employees, companyName }: { employees: HeaderEmployee[]; companyName: string }) {
  const { data } = usePlanner();

  const onExcel = useCallback(() => {
    void exportPlannerExcel({ year: data.year, employees, data });
  }, [data, employees]);

  const onPdf = useCallback(() => {
    void exportPlannerPdf('montatsplaner-export-root', companyName);
  }, [companyName]);

  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <button
        type="button"
        onClick={onExcel}
        className="border border-gray-400 bg-white px-3 py-1.5 text-sm text-gray-900"
      >
        Export Excel
      </button>
      <button
        type="button"
        onClick={onPdf}
        className="border border-gray-400 bg-white px-3 py-1.5 text-sm text-gray-900"
      >
        Export PDF
      </button>
    </div>
  );
}

function MontatsplanerShell({
  year,
  onYearChange,
  employees,
  companyName,
}: {
  year: number;
  onYearChange: (y: number) => void;
  employees: HeaderEmployee[];
  companyName: string;
}) {
  const [selectedMonth, setSelectedMonth] = useState<string>(MONTH_OPTIONS[0].key);

  const yearOptions = useMemo(() => {
    const fromYear = Math.max(2024, new Date().getFullYear() - 2);
    const out: number[] = [];
    for (let y = fromYear; y <= 2040; y++) out.push(y);
    return out;
  }, []);

  useEffect(() => {
    const el = document.getElementById(`montatsplaner-month-${selectedMonth}`);
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [selectedMonth, year]);

  return (
    <>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-2 sm:gap-3 sm:px-3 print:hidden">
        <h1 className="text-xl font-semibold text-gray-900">{t.monthlyPlanner}</h1>
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={() => window.print()}
            className="border border-gray-400 bg-white px-3 py-1.5 text-sm text-gray-900"
          >
            {t.monthlyPlannerPrint}
          </button>
          <MontatsplanerExports employees={employees} companyName={companyName} />
          <label className="flex items-center gap-2 text-sm text-gray-800">
            <span>Monat</span>
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="border border-gray-300 bg-white px-2 py-1 text-gray-900"
            >
              {MONTH_OPTIONS.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm text-gray-800">
            <span>Jahr</span>
            <select
              value={year}
              onChange={(e) => onYearChange(Number(e.target.value))}
              className="border border-gray-300 bg-white px-2 py-1 text-gray-900"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      <div className="hidden border-b border-gray-300 pb-2 text-center print:block">
        <p className="text-sm font-semibold text-gray-700">
          {companyName ? `Firma: ${companyName}` : 'Firma: -'}
        </p>
      </div>
      <Montatsplaner year={year} employees={employees} />
    </>
  );
}

export default function MontatsplanerPage() {
  const [year, setYear] = useState(() => berlinYear());
  const [employees, setEmployees] = useState<HeaderEmployee[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [companyName, setCompanyName] = useState('');

  const employeeIds = useMemo(() => employees.map((e) => e.id), [employees]);

  const loadEmployees = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const yearStart = `${year}-01-01`;
      const yearEnd = `${year}-12-31`;
      const [empRes, assignPaged, vacPaged] = await Promise.all([
        supabase.from('employees').select('id, name, is_active').order('name'),
        fetchAllPaged<{ employee_id: string; date: string }>((from, to) =>
          supabase
            .from('shift_assignments')
            .select('employee_id, date')
            .gte('date', yearStart)
            .lte('date', yearEnd)
            .order('date', { ascending: true })
            .range(from, to)
        ),
        fetchAllPaged<Pick<Vacation, 'employee_id' | 'start_date' | 'end_date'>>((from, to) =>
          supabase
            .from('vacations')
            .select('employee_id, start_date, end_date')
            .lte('start_date', yearEnd)
            .gte('end_date', yearStart)
            .order('start_date', { ascending: true })
            .range(from, to)
        ),
      ]);
      if (empRes.error) throw empRes.error;
      if (assignPaged.error) throw assignPaged.error;
      if (vacPaged.error) throw vacPaged.error;
      const allEmployees = (empRes.data || []).map((e) => ({
        id: e.id as string,
        name: e.name as string,
        is_active: (e.is_active as boolean | null | undefined) ?? true,
      }));
      const activityIds = employeeIdsWithActivityInRange(
        assignPaged.data,
        vacPaged.data,
        yearStart,
        yearEnd
      );
      const list = filterEmployeesForPeriod(allEmployees, activityIds).map((e) => ({
        id: e.id,
        name: e.name,
        is_active: e.is_active,
      }));
      setEmployees(list);
    } catch (e) {
      setError(formatErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [year]);

  useEffect(() => {
    void loadEmployees();
  }, [loadEmployees]);

  useEffect(() => {
    const loadCompanyName = async () => {
      const profile = await getCurrentAuthProfile();
      setCompanyName(profile?.company_name ?? '');
    };
    void loadCompanyName();
  }, []);

  return (
    <AuthGuard>
      <Layout>
        <div className="print:bg-white w-full min-w-0 max-w-full print:p-0">
          {error ? (
            <p className="mb-4 text-sm text-red-600 print:hidden" role="alert">
              {error}
            </p>
          ) : null}

          {loading ? (
            <p className="text-sm text-gray-600">{t.loading}</p>
          ) : (
            <PlannerStateManager year={year} employeeIds={employeeIds}>
              <MontatsplanerShell
                year={year}
                onYearChange={setYear}
                employees={employees}
                companyName={companyName}
              />
            </PlannerStateManager>
          )}
        </div>
      </Layout>
    </AuthGuard>
  );
}

