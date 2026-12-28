'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AuthGuard from '@/components/AuthGuard';
import Layout from '@/components/Layout';
import { supabase } from '@/lib/supabaseClient';
import { Employee, Store, Shift, ShiftAssignment, Vacation } from '@/types/database';
import { getDaysInMonth, formatDate, formatErrorMessage } from '@/lib/utils';
import { t } from '@/lib/translations';
import PlannerGrid from '@/components/PlannerGrid';
import { resolveStoreColor, storeTextColor } from '@/lib/storeColors';
import { getCurrentAuthProfile } from '@/lib/authProfile';
import { fetchAllPaged } from '@/lib/supabasePaged';
import {
  berlinCalendarDate,
  canCreateAssignmentOnDate,
  employeeIdsWithActivityInRange,
  filterEmployeesForPeriod,
} from '@/lib/employeeVisibility';
import { assertCanInsertAssignment, assertCanUpdateAssignment } from '@/lib/employeeStatusGuard';

type PlannerAssignmentRow = ShiftAssignment & {
  store?: (Store & { color?: string | null }) | null;
  custom_start_time?: string | null;
  custom_end_time?: string | null;
  assignment_type?: 'SHIFT' | 'FREI' | 'KRANK' | 'FERIEN';
};

type StoreWithCompanyName = Store & {
  companies?: { name: string | null } | Array<{ name: string | null }> | null;
};

function startOfISOWeek(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - day);
  return d;
}

function endOfISOWeek(date: Date): Date {
  const d = startOfISOWeek(date);
  d.setDate(d.getDate() + 6);
  return d;
}

function addDays(date: Date, daysToAdd: number): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() + daysToAdd);
  return d;
}

function getISOWeek(date: Date): number {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const week1 = new Date(d.getFullYear(), 0, 4);
  return (
    1 +
    Math.round(
      ((d.getTime() - week1.getTime()) / 86400000 - 3 + ((week1.getDay() + 6) % 7)) / 7
    )
  );
}

function getISOWeekYear(date: Date): number {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  return d.getFullYear();
}

function startOfISOWeekFromYearWeek(weekYear: number, weekNumber: number): Date {
  const jan4 = new Date(weekYear, 0, 4);
  const jan4WeekStart = startOfISOWeek(jan4);
  return addDays(jan4WeekStart, (weekNumber - 1) * 7);
}

function getISOWeeksInYear(year: number): number {
  const dec28 = new Date(year, 11, 28);
  return getISOWeek(dec28);
}

/** Advance ISO week by `delta` (may cross ISO week-year boundaries). */
function addISOWeek(weekYear: number, weekNumber: number, delta: number): { weekYear: number; weekNumber: number } {
  let y = weekYear;
  let w = weekNumber + delta;
  while (w < 1) {
    y -= 1;
    w += getISOWeeksInYear(y);
  }
  for (;;) {
    const max = getISOWeeksInYear(y);
    if (w <= max) break;
    w -= max;
    y += 1;
  }
  return { weekYear: y, weekNumber: w };
}

function formatWeekId(weekYear: number, weekNumber: number): string {
  return `${weekYear}-W${String(weekNumber).padStart(2, '0')}`;
}

type PlannerPrintWeekCount = 1 | 2 | 3 | 4 | 5;

export default function PlannerPage() {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [stores, setStores] = useState<Store[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [assignments, setAssignments] = useState<PlannerAssignmentRow[]>([]);
  const [vacations, setVacations] = useState<Vacation[]>([]);
  const [loading, setLoading] = useState(true);
  const [storesLoaded, setStoresLoaded] = useState(false);
  const [currentDate, setCurrentDate] = useState(() => berlinCalendarDate());
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [selectedStartWeek, setSelectedStartWeek] = useState<string>('');
  const [selectedPrintWeekCount, setSelectedPrintWeekCount] = useState<PlannerPrintWeekCount>(1);
  const [printSelection, setPrintSelection] = useState<{
    startWeek: string;
    weekCount: PlannerPrintWeekCount;
  } | null>(null);
  const [printScale, setPrintScale] = useState(1);
  const [pendingStoreByKey, setPendingStoreByKey] = useState<Record<string, string>>({});
  const [savingEmployeeOrder, setSavingEmployeeOrder] = useState(false);
  const [companyName, setCompanyName] = useState<string>('');
  const printRootRef = useRef<HTMLDivElement>(null);
  const printScaleWrapperRef = useRef<HTMLDivElement>(null);

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const days = getDaysInMonth(year, month);

  const activeWeekMeta = useMemo(() => {
    const today = berlinCalendarDate();
    const anchorDate =
      today.getFullYear() === year && today.getMonth() === month
        ? today
        : new Date(year, month, 1);
    return {
      week: getISOWeek(anchorDate),
      weekYear: getISOWeekYear(anchorDate),
    };
  }, [year, month]);

  const printWeekOptions = useMemo(() => {
    const totalWeeks = getISOWeeksInYear(activeWeekMeta.weekYear);
    return Array.from({ length: totalWeeks }, (_, idx) => {
      const week = idx + 1;
      const id = `${activeWeekMeta.weekYear}-W${String(week).padStart(2, '0')}`;
      return { id, label: `KW${week}` };
    });
  }, [activeWeekMeta.weekYear]);

  const defaultStartWeekId = useMemo(
    () => formatWeekId(activeWeekMeta.weekYear, activeWeekMeta.week),
    [activeWeekMeta.week, activeWeekMeta.weekYear]
  );

  const printDays = useMemo(() => {
    if (!printSelection) return [];
    const [weekYearPart, weekPart] = printSelection.startWeek.split('-W');
    const weekYear = Number(weekYearPart);
    const weekNumber = Number(weekPart);
    if (!Number.isFinite(weekYear) || !Number.isFinite(weekNumber)) return [];
    const days: Date[] = [];
    for (let w = 0; w < printSelection.weekCount; w++) {
      const { weekYear: wy, weekNumber: wn } = addISOWeek(weekYear, weekNumber, w);
      const weekStart = startOfISOWeekFromYearWeek(wy, wn);
      for (let d = 0; d < 7; d++) {
        days.push(addDays(weekStart, d));
      }
    }
    return days;
  }, [printSelection]);

  const selectedPrintIsValid =
    selectedStartWeek !== '' && printWeekOptions.some((opt) => opt.id === selectedStartWeek);

  const monthStartStr = formatDate(new Date(year, month, 1));
  const monthEndStr = formatDate(new Date(year, month + 1, 0));
  const visibleEmployees = useMemo(() => {
    const activityIds = employeeIdsWithActivityInRange(
      assignments,
      vacations,
      monthStartStr,
      monthEndStr
    );
    return filterEmployeesForPeriod(employees, activityIds);
  }, [assignments, employees, monthEndStr, monthStartStr, vacations]);

  const printVisibleEmployees = useMemo(() => {
    if (printDays.length === 0) return visibleEmployees;
    const printStart = formatDate(printDays[0]!);
    const printEnd = formatDate(printDays[printDays.length - 1]!);
    const activityIds = employeeIdsWithActivityInRange(assignments, vacations, printStart, printEnd);
    return filterEmployeesForPeriod(employees, activityIds);
  }, [assignments, employees, printDays, vacations, visibleEmployees]);

  const employeeHasAssignmentOnDate = useCallback(
    (employeeId: string, dateStr: string) =>
      assignments.some((row) => row.employee_id === employeeId && row.date === dateStr),
    [assignments]
  );

  const canCreateForEmployeeOnDate = useCallback(
    (employeeId: string, dateStr: string) => {
      const employee = employees.find((row) => row.id === employeeId);
      return employee ? canCreateAssignmentOnDate(employee, dateStr) : false;
    },
    [employees]
  );

  useEffect(() => {
    const loadCompanyName = async () => {
      const profile = await getCurrentAuthProfile();
      setCompanyName(profile?.company_name ?? '');
    };
    void loadCompanyName();
  }, []);

  useEffect(() => {
    if (!printSelection || printDays.length === 0) return;
    let cancelled = false;
    let printTimer: number | undefined;

    const runPrint = () => {
      if (cancelled) return;
      const mmToPx = (mm: number) => (mm / 25.4) * 96;
      const marginMm = 8;
      const pageWidthPx = mmToPx(297);
      const pageHeightPx = mmToPx(210);
      const marginPx = mmToPx(marginMm);
      const availableWidth = pageWidthPx - 2 * marginPx;
      const availableHeight = pageHeightPx - 2 * marginPx;
      const content = printRootRef.current;
      const wrapper = printScaleWrapperRef.current;
      const safety = 0.94;
      let fit = 0.85;
      if (content && wrapper) {
        const contentWidth = Math.max(content.scrollWidth, content.offsetWidth, 1);
        const contentHeight = Math.max(content.scrollHeight, content.offsetHeight, 1);
        const fitScale = Math.min(
          1,
          (availableWidth * safety) / contentWidth,
          (availableHeight * safety) / contentHeight
        );
        fit = Number.isFinite(fitScale) && fitScale > 0 ? fitScale : 0.85;
        wrapper.style.transform = `scale(${fit})`;
        wrapper.style.transformOrigin = 'top left';
        wrapper.style.width = `${100 / Math.max(fit, 0.01)}%`;
        setPrintScale(fit);
      } else {
        setPrintScale(fit);
      }
      printTimer = window.setTimeout(() => {
        if (!cancelled) window.print();
      }, 50);
    };

    let rafNested = 0;
    const raf1 = window.requestAnimationFrame(() => {
      rafNested = window.requestAnimationFrame(runPrint);
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(rafNested);
      if (printTimer !== undefined) window.clearTimeout(printTimer);
    };
  }, [printSelection, printDays.length]);

  useEffect(() => {
    const onAfterPrint = () => {
      setPrintSelection(null);
      setPrintScale(1);
      const wrapper = printScaleWrapperRef.current;
      if (wrapper) {
        wrapper.style.transform = '';
        wrapper.style.transformOrigin = '';
        wrapper.style.width = '';
      }
    };
    window.addEventListener('afterprint', onAfterPrint);
    return () => window.removeEventListener('afterprint', onAfterPrint);
  }, []);

  const pendingStoreStorageKey = useMemo(
    () => `planner-pending-stores:${year}-${String(month + 1).padStart(2, '0')}`,
    [year, month]
  );

  useEffect(() => {
    try {
      const raw = localStorage.getItem(pendingStoreStorageKey);
      if (!raw) {
        setPendingStoreByKey({});
        return;
      }
      const parsed = JSON.parse(raw) as Record<string, string>;
      setPendingStoreByKey(parsed && typeof parsed === 'object' ? parsed : {});
    } catch {
      setPendingStoreByKey({});
    }
  }, [pendingStoreStorageKey]);

  useEffect(() => {
    localStorage.setItem(pendingStoreStorageKey, JSON.stringify(pendingStoreByKey));
  }, [pendingStoreStorageKey, pendingStoreByKey]);

  const fetchAllData = useCallback(async (options?: { preserveView?: boolean }) => {
    const preserveView = options?.preserveView ?? false;
    if (!preserveView) {
      setLoading(true);
      setStoresLoaded(false);
    }
    try {
      const today = berlinCalendarDate();
      const anchorDate =
        today.getFullYear() === year && today.getMonth() === month
          ? today
          : new Date(year, month, 1);
      const planWeekYear = getISOWeekYear(anchorDate);
      const plannerRangeStart = startOfISOWeekFromYearWeek(planWeekYear, 1);
      const plannerLastWeekStart = startOfISOWeekFromYearWeek(planWeekYear, getISOWeeksInYear(planWeekYear));
      // Buffer after ISO year end so up to 5-week prints near year boundary still load shifts.
      const plannerRangeEnd = addDays(plannerLastWeekStart, 6 + 35);
      const rangeStartStr = formatDate(plannerRangeStart);
      const rangeEndStr = formatDate(plannerRangeEnd);

      const assignmentSelect = `
            *,
            store:stores!shift_assignments_store_id_fkey(
              id,
              name,
              color,
              order_days,
              delivery_days,
              fresh_order_days,
              fresh_delivery_days
            )
          `;

      const [employeesRes, storesRes, shiftsRes, assignmentsPaged, vacationsPaged] = await Promise.all([
        supabase
          .from('employees')
          .select('*')
          .order('sort_order', { ascending: true, nullsFirst: false })
          .order('name', { ascending: true }),
        supabase
          .from('stores')
          .select('id,name,color,order_days,delivery_days,fresh_order_days,fresh_delivery_days,companies(name)')
          .order('name'),
        supabase.from('shifts').select('*').order('start_time'),
        fetchAllPaged<PlannerAssignmentRow>((from, to) =>
          supabase
            .from('shift_assignments')
            .select(assignmentSelect)
            .gte('date', rangeStartStr)
            .lte('date', rangeEndStr)
            .order('date', { ascending: true })
            .order('employee_id', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to)
        ),
        fetchAllPaged<Vacation>((from, to) =>
          supabase
            .from('vacations')
            .select('*')
            .lte('start_date', rangeEndStr)
            .gte('end_date', rangeStartStr)
            .order('start_date', { ascending: true })
            .range(from, to)
        ),
      ]);

      if (employeesRes.error) throw employeesRes.error;
      if (storesRes.error) throw storesRes.error;
      if (shiftsRes.error) throw shiftsRes.error;
      if (assignmentsPaged.error) throw assignmentsPaged.error;
      if (vacationsPaged.error) throw vacationsPaged.error;

      const assignmentsRes = { data: assignmentsPaged.data, error: null };
      const vacationsRes = { data: vacationsPaged.data, error: null };

      setEmployees(employeesRes.data || []);
      const storesWithCompany = (storesRes.data || []) as StoreWithCompanyName[];
      setStores(storesWithCompany as Store[]);
      if (!companyName) {
        const firstCompany = storesWithCompany.find((s) => {
          const ref = s.companies;
          if (!ref) return false;
          if (Array.isArray(ref)) return Boolean(ref[0]?.name);
          return Boolean(ref.name);
        })?.companies;
        const fallbackCompanyName = Array.isArray(firstCompany)
          ? firstCompany[0]?.name ?? ''
          : firstCompany?.name ?? '';
        if (fallbackCompanyName) {
          setCompanyName(fallbackCompanyName);
        }
      }
      setStoresLoaded(true);
      setShifts(shiftsRes.data || []);
      setAssignments((assignmentsRes.data || []) as PlannerAssignmentRow[]);
      const existingKeys = new Set(
        ((assignmentsRes.data || []) as PlannerAssignmentRow[]).map((a) => `${a.employee_id}:${a.date}`)
      );
      setPendingStoreByKey((prev) => {
        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (!existingKeys.has(k)) next[k] = v;
        }
        return next;
      });
      setVacations(vacationsRes.data || []);
    } catch (error: any) {
      console.error('Error fetching data:', error.message);
      alert('Error loading data: ' + error.message);
    } finally {
      if (!preserveView) {
        setLoading(false);
      }
    }
  }, [year, month, companyName]);

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

  useEffect(() => {
    const onStoresUpdated = () => {
      void fetchAllData({ preserveView: true });
    };
    window.addEventListener('stores:colors-updated', onStoresUpdated as EventListener);
    return () => window.removeEventListener('stores:colors-updated', onStoresUpdated as EventListener);
  }, [fetchAllData]);

  const changeMonth = (delta: number) => {
    setCurrentDate(new Date(year, month + delta, 1));
  };

  const handleStoreDrop = useCallback((employeeId: string, dateStr: string, storeId: string | null) => {
    if (!canCreateForEmployeeOnDate(employeeId, dateStr) && !employeeHasAssignmentOnDate(employeeId, dateStr)) {
      alert(t.plannerInactiveNoNewAssignment);
      return;
    }
    const key = `${employeeId}:${dateStr}`;
    setPendingStoreByKey((prev) => {
      const next: Record<string, string> = {};
      // Keep pending store scoped to one selected day per employee.
      // This prevents implicit carry-over to other days.
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(`${employeeId}:`)) next[k] = v;
      }
      if (storeId) next[key] = storeId;
      return next;
    });
  }, [canCreateForEmployeeOnDate, employeeHasAssignmentOnDate]);

  const handleStatusDrop = useCallback(async (
    employeeId: string,
    dateStr: string,
    statusType: 'FREI' | 'KRANK' | 'FERIEN'
  ) => {
    if (!canCreateForEmployeeOnDate(employeeId, dateStr) && !employeeHasAssignmentOnDate(employeeId, dateStr)) {
      alert(t.plannerInactiveNoNewAssignment);
      return;
    }
    try {
      const existingRows = assignments.filter(
        (row) => row.employee_id === employeeId && row.date === dateStr
      );
      if (existingRows.length > 0) {
        const [keep, ...extras] = existingRows;
        await assertCanUpdateAssignment(
          { employeeId, date: dateStr },
          { employeeId: keep!.employee_id, date: keep!.date }
        );
        const { error: updateError } = await supabase
          .from('shift_assignments')
          .update({
            assignment_type: statusType,
            shift_id: null,
            store_id: null,
            custom_start_time: null,
            custom_end_time: null,
          })
          .eq('id', keep!.id);
        if (updateError) throw updateError;
        if (extras.length > 0) {
          const { error: extraDeleteError } = await supabase
            .from('shift_assignments')
            .delete()
            .in(
              'id',
              extras.map((row) => row.id)
            );
          if (extraDeleteError) throw extraDeleteError;
        }
      } else {
        await assertCanInsertAssignment(employeeId, dateStr);
        const { error } = await supabase.from('shift_assignments').insert({
          employee_id: employeeId,
          date: dateStr,
          assignment_type: statusType,
          shift_id: null,
          store_id: null,
          custom_start_time: null,
          custom_end_time: null,
        });
        if (error) throw error;
      }
      setPendingStoreByKey((prev) => {
        const next = { ...prev };
        delete next[`${employeeId}:${dateStr}`];
        return next;
      });
      await fetchAllData({ preserveView: true });
    } catch (e: unknown) {
      const message = formatErrorMessage(e);
      console.error('Status drop save failed:', message, e);
      alert(message);
    }
  }, [assignments, canCreateForEmployeeOnDate, employeeHasAssignmentOnDate, fetchAllData]);

  const swapEmployeePosition = useCallback(async (employeeId: string, newPosition: number) => {
    if (savingEmployeeOrder) return;
    const sorted = [...visibleEmployees].sort((a, b) => {
      const ao = a.sort_order ?? Number.MAX_SAFE_INTEGER;
      const bo = b.sort_order ?? Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
      return a.name.localeCompare(b.name);
    });
    const workerA = sorted.find((w) => w.id === employeeId);
    if (!workerA) return;
    const maxPosition = sorted.length;
    const clampedPosition = Math.max(1, Math.min(newPosition, maxPosition));
    const workerB = sorted[clampedPosition - 1];
    if (!workerB || workerB.id === workerA.id) return;

    const next = sorted.map((w) => ({ ...w }));
    const indexA = next.findIndex((w) => w.id === workerA.id);
    const indexB = next.findIndex((w) => w.id === workerB.id);
    if (indexA < 0 || indexB < 0) return;
    const posA = next[indexA].sort_order ?? indexA + 1;
    const posB = next[indexB].sort_order ?? indexB + 1;
    next[indexA].sort_order = posB;
    next[indexB].sort_order = posA;

    const persistedOrder = [...next].sort((a, b) => {
      const ao = a.sort_order ?? Number.MAX_SAFE_INTEGER;
      const bo = b.sort_order ?? Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
      return a.name.localeCompare(b.name);
    });
    setEmployees((prev) => {
      const visibleIds = new Set(persistedOrder.map((row) => row.id));
      const hidden = prev.filter((row) => !visibleIds.has(row.id));
      return [...persistedOrder, ...hidden];
    });
    setSavingEmployeeOrder(true);
    try {
      const updates = [
        supabase.from('employees').update({ sort_order: posB }).eq('id', workerA.id),
        supabase.from('employees').update({ sort_order: posA }).eq('id', workerB.id),
      ];
      const results = await Promise.all(updates);
      const failed = results.find((r) => r.error);
      if (failed?.error) throw failed.error;
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Failed to swap employee positions';
      alert(message);
      await fetchAllData({ preserveView: true });
    } finally {
      setSavingEmployeeOrder(false);
    }
  }, [fetchAllData, savingEmployeeOrder, visibleEmployees]);

  const openPrintModal = useCallback(() => {
    if (printSelection) {
      setSelectedStartWeek(printSelection.startWeek);
      setSelectedPrintWeekCount(printSelection.weekCount);
    } else {
      setSelectedStartWeek(defaultStartWeekId);
      setSelectedPrintWeekCount(1);
    }
    setIsPrintModalOpen(true);
  }, [defaultStartWeekId, printSelection]);

  const closePrintModal = useCallback(() => {
    setIsPrintModalOpen(false);
  }, []);

  const confirmPrintSelection = useCallback(() => {
    if (!selectedPrintIsValid) return;
    setPrintSelection({ startWeek: selectedStartWeek, weekCount: selectedPrintWeekCount });
    setIsPrintModalOpen(false);
  }, [selectedPrintIsValid, selectedPrintWeekCount, selectedStartWeek]);

  const printTitleWeekLabels = useMemo(() => {
    if (!printSelection) return [];
    const [weekYearPart, weekPart] = printSelection.startWeek.split('-W');
    const weekYear = Number(weekYearPart);
    const weekNumber = Number(weekPart);
    if (!Number.isFinite(weekYear) || !Number.isFinite(weekNumber)) return [];
    return Array.from({ length: printSelection.weekCount }, (_, i) => {
      const { weekYear: wy, weekNumber: wn } = addISOWeek(weekYear, weekNumber, i);
      return `KW${wn} ${wy}`;
    });
  }, [printSelection]);

  if (loading || !storesLoaded) {
    return (
      <AuthGuard>
        <Layout>
          <div className="text-center">{t.loading}</div>
        </Layout>
      </AuthGuard>
    );
  }

  return (
    <AuthGuard>
      <Layout
        plannerControls={
          <>
            <h1 className="whitespace-nowrap text-sm font-semibold text-gray-900">{t.monthlyPlanner}</h1>
            <h2 className="whitespace-nowrap text-sm font-semibold text-gray-700">
              {currentDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
            </h2>
            <button
              onClick={() => changeMonth(-1)}
              className="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              {t.previous}
            </button>
            <button
              onClick={() => changeMonth(1)}
              className="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              {t.next}
            </button>
            <button
              type="button"
              onClick={openPrintModal}
              className="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
            >
              Print weeks
            </button>
          </>
        }
      >
        <div className="print:hidden space-y-3 pt-0">

          <div className="sticky top-14 z-[80] rounded-lg border border-gray-200 bg-white p-3 shadow-sm">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-600">Stores (drag to a day cell)</div>
                <div className="flex flex-wrap gap-2">
                  {stores.map((store) => (
                    <button
                      key={store.id}
                      type="button"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-store-id', store.id);
                        e.dataTransfer.setData('text/plain', store.id);
                        e.dataTransfer.setData('application/x-planner-item', JSON.stringify({ kind: 'store', id: store.id }));
                        e.dataTransfer.effectAllowed = 'copyMove';
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 px-2.5 py-1 text-xs font-semibold hover:opacity-90"
                      style={{
                        backgroundColor: resolveStoreColor(store.color),
                        color: storeTextColor(resolveStoreColor(store.color)),
                      }}
                      title={`Drag ${store.name} to planner cell`}
                    >
                      <span className="h-2 w-2 rounded-full bg-white/80" aria-hidden />
                      {store.name}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-600">Global Status</div>
                <div className="flex flex-wrap gap-2">
                  {[
                    { id: 'FREI', label: 'Frei', bg: '#d1d5db' },
                    { id: 'KRANK', label: 'KR', bg: '#f87171' },
                    { id: 'FERIEN', label: 'FE', bg: '#bbf7d0' },
                  ].map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-planner-item', JSON.stringify({ kind: 'status', id: s.id }));
                        e.dataTransfer.effectAllowed = 'copyMove';
                      }}
                      className="rounded-md border border-gray-300 px-2.5 py-1 text-xs font-semibold text-gray-800 hover:opacity-90"
                      style={{ backgroundColor: s.bg }}
                      title={`Drag ${s.label} to planner cell`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-gray-200 bg-gradient-to-r from-gray-50 to-white px-4 py-3 shadow-sm">
            <p className="text-center text-lg font-bold leading-tight text-gray-900 sm:text-xl md:text-2xl">
              {companyName || 'Company'}
            </p>
          </div>

          <PlannerGrid
            employees={visibleEmployees}
            days={days}
            assignments={assignments}
            vacations={vacations}
            stores={stores}
            shifts={shifts}
            onAssignmentsUpdated={() => fetchAllData({ preserveView: true })}
            printWeeklyTotals
            lockStoreSelection
            enableStoreDrop
            pendingStoreByKey={pendingStoreByKey}
            onStoreDrop={handleStoreDrop}
            onStatusDrop={handleStatusDrop}
            storesLoaded={storesLoaded}
            savingEmployeeOrder={savingEmployeeOrder}
            onSwapEmployeePosition={swapEmployeePosition}
            showBirthdays
          />
        </div>

        {isPrintModalOpen ? (
          <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 p-4 print:hidden">
            <div className="w-full max-w-md rounded-lg border border-gray-200 bg-white p-4 shadow-xl">
              <h3 className="text-base font-semibold text-gray-900">Print planner</h3>
              <p className="mt-1 text-xs text-gray-600">
                Choose how many consecutive weeks to include and the first calendar week (ISO). Default is one week.
              </p>
              <div className="mt-3 space-y-3">
                <fieldset>
                  <legend className="text-sm font-medium text-gray-700">Number of weeks</legend>
                  <div className="mt-2 flex flex-wrap gap-3">
                    {([1, 2, 3, 4, 5] as const).map((n) => (
                      <label key={n} className="inline-flex cursor-pointer items-center gap-2 text-sm text-gray-800">
                        <input
                          type="radio"
                          name="print-week-count"
                          checked={selectedPrintWeekCount === n}
                          onChange={() => setSelectedPrintWeekCount(n)}
                          className="h-4 w-4 border-gray-300 text-blue-600 focus:ring-blue-500"
                        />
                        <span>{n === 1 ? '1 week' : `${n} weeks`}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <label className="block text-sm font-medium text-gray-700">
                  First week (start)
                  <select
                    value={selectedStartWeek}
                    onChange={(e) => setSelectedStartWeek(e.target.value)}
                    className="mt-1 w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
                  >
                    {printWeekOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label} ({opt.id.replace('-', ' ')})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={closePrintModal}
                  className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmPrintSelection}
                  disabled={!selectedPrintIsValid}
                  className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Print
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {printSelection && printDays.length > 0 ? (
          <div
            id="planner-print-area"
            className="planner-print-area invisible pointer-events-none fixed top-0 left-[-9999px] z-[-1] w-max max-w-none overflow-visible print:visible print:pointer-events-auto print:fixed print:left-0 print:top-0 print:z-[9999] print:w-full print:max-w-none"
          >
            <div className="planner-print-company-bar hidden print:block">
              {companyName ? `Firma: ${companyName}` : 'Firma: -'}
            </div>
            <div
              id="print-scale-wrapper"
              ref={printScaleWrapperRef}
              style={{
                transform: `scale(${printScale})`,
                transformOrigin: 'top left',
                width: `${100 / Math.max(printScale, 0.01)}%`,
              }}
            >
              <div ref={printRootRef} className="space-y-2 p-2">
                <div className="planner-print-header text-center">
                  <p className="planner-print-company text-sm font-semibold text-gray-700">
                    {companyName ? `Firma: ${companyName}` : 'Firma: -'}
                  </p>
                <h1 className="planner-print-title text-lg font-bold leading-tight text-gray-900">
                  {companyName || 'Firma'}
                </h1>
                <p className="text-xs font-medium text-gray-600">
                  {t.monthlyPlanner} — {currentDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
                  {' — '}
                  {printTitleWeekLabels.join(', ')}
                </p>
                </div>
                <PlannerGrid
                  employees={printVisibleEmployees}
                  days={printDays}
                  assignments={assignments}
                  vacations={vacations}
                  stores={stores}
                  shifts={shifts}
                  onAssignmentsUpdated={() => fetchAllData({ preserveView: true })}
                  printWeeklyTotals
                  printLayout
                  readOnly
                  storesLoaded={storesLoaded}
                  showBirthdays={false}
                />
              </div>
            </div>
          </div>
        ) : null}
        <style jsx global>{`
          @media print {
            * {
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }

            html {
              width: 100%;
              height: auto !important;
              min-height: 0 !important;
              margin: 0 !important;
              padding: 0 !important;
            }

            /* Print ONLY the planner print root; remove layout flow of everything else. */
            body > div.min-h-screen,
            body > div.min-h-screen > main {
              margin: 0 !important;
              padding: 0 !important;
              max-width: none !important;
              width: 100% !important;
              min-height: 0 !important;
            }

            body > div.min-h-screen > nav,
            body > div.min-h-screen > main > *:not(#planner-print-area) {
              display: none !important;
            }

            #planner-print-area {
              position: fixed !important;
              top: 0 !important;
              left: 0 !important;
              right: 0 !important;
              bottom: auto !important;
              visibility: visible !important;
              overflow: hidden !important;
              background: #fff !important;
              page-break-before: avoid !important;
              page-break-after: avoid !important;
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }

            #planner-print-area * {
              visibility: visible !important;
            }

            #planner-print-area {
              margin: 0 !important;
              padding: 0 !important;
              position: relative !important;
              left: auto !important;
              top: auto !important;
              width: 100% !important;
              max-width: none !important;
              page-break-before: avoid !important;
              page-break-after: avoid !important;
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }

            #print-scale-wrapper {
              margin: 0 !important;
              padding: 0 !important;
              margin-top: 2.5mm !important;
              page-break-before: avoid !important;
              page-break-after: avoid !important;
              page-break-inside: avoid !important;
              break-inside: avoid !important;
              transform-origin: top left !important;
            }

            .planner-print-company-bar {
              display: block !important;
              width: 100% !important;
              text-align: center !important;
              font-size: 13px !important;
              font-weight: 700 !important;
              color: #374151 !important;
              margin: 0 0 1.5mm 0 !important;
              line-height: 1.1 !important;
              page-break-after: avoid !important;
              break-after: avoid !important;
            }

            #planner-print-area .overflow-x-auto {
              overflow: visible !important;
            }

            #planner-print-area table {
              width: 100% !important;
              font-size: clamp(11px, 2.35mm, 15px) !important;
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }

            #planner-print-area .planner-grid-print-layout table thead th {
              padding: 0.28rem 0.35rem !important;
            }

            #planner-print-area table .planner-print-day-cell {
              min-width: 15mm !important;
              padding: 0.2rem 0.25rem !important;
              vertical-align: middle !important;
            }

            #planner-print-area .planner-multi-shift-row {
              flex-wrap: nowrap !important;
            }

            #planner-print-area .planner-multi-shift-row > .planner-shift-block {
              min-width: 22mm !important;
              flex: 1 1 0 !important;
            }

            /* Larger numerics and shift times for PDF readability. */
            #planner-print-area table .planner-cell-hours {
              font-size: clamp(19px, 3.85mm, 30px) !important;
              line-height: 1.1 !important;
              font-weight: 600 !important;
            }

            #planner-print-area table .planner-cell-numeric,
            #planner-print-area table .planner-pos-input-num {
              font-size: clamp(17px, 3.45mm, 26px) !important;
              line-height: 1.1 !important;
              font-weight: 600 !important;
            }

            #planner-print-area table .planner-pos-input-num {
              border: none !important;
              background: transparent !important;
              box-shadow: none !important;
            }

            #planner-print-area table .planner-header-daynum {
              font-size: clamp(22px, 4.4mm, 34px) !important;
              line-height: 1.06 !important;
              font-weight: 800 !important;
            }

            /* Mitarbeiter column: avoid collapsed width + tiny inherited text; allow wrap on paper. */
            #planner-print-area table thead th.planner-print-employee-header-cell {
              min-width: 28mm !important;
              max-width: 54mm !important;
              width: auto !important;
              white-space: normal !important;
              word-break: break-word !important;
              font-size: clamp(12px, 2.4mm, 16px) !important;
              line-height: 1.25 !important;
            }

            #planner-print-area table tbody th.planner-print-employee-name-cell {
              min-width: 28mm !important;
              max-width: 54mm !important;
              width: auto !important;
              white-space: normal !important;
              word-break: break-word !important;
              overflow: visible !important;
              vertical-align: middle !important;
            }

            #planner-print-area table tbody th.planner-print-employee-name-cell a,
            #planner-print-area table tbody th.planner-print-employee-name-cell span {
              font-size: clamp(24px, 4.35mm, 32px) !important;
              line-height: 1.05 !important;
              font-weight: 700 !important;
              letter-spacing: 0 !important;
              white-space: nowrap !important;
              word-break: normal !important;
              text-overflow: ellipsis !important;
              overflow: hidden !important;
            }

            #planner-print-area table tbody th.planner-print-employee-name-cell a {
              text-decoration: none !important;
              color: inherit !important;
            }

            #planner-print-area thead,
            #planner-print-area tbody,
            #planner-print-area tr {
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }

            .planner-print-title {
              font-size: clamp(13px, 2.8mm, 18px) !important;
              margin: 0 0 6px !important;
            }

            .planner-print-company {
              font-size: clamp(14px, 2.9mm, 18px) !important;
              font-weight: 700 !important;
              text-align: center !important;
              margin: 0 0 4px !important;
            }

            .planner-print-header {
              display: block !important;
              margin-bottom: 3px !important;
              page-break-after: avoid !important;
              break-after: avoid !important;
            }

            #planner-print-area table {
              page-break-before: avoid !important;
              break-before: avoid !important;
            }

            #planner-print-area table th,
            #planner-print-area table td {
              padding: 0.22rem 0.38rem !important;
            }

            #planner-print-area table thead tr:first-child th {
              font-size: clamp(11px, 2.2mm, 14px) !important;
            }

            html,
            body {
              height: auto !important;
              min-height: 0 !important;
              overflow: visible !important;
            }

            @page {
              size: A4 landscape;
              margin: 5mm;
            }
          }
        `}</style>
      </Layout>
    </AuthGuard>
  );
}

