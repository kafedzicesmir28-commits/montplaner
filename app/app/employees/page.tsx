'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, Trash2, UserCheck, UserMinus } from 'lucide-react';
import AuthGuard from '@/components/AuthGuard';
import Layout from '@/components/Layout';
import { supabase } from '@/lib/supabaseClient';
import { Employee, Store } from '@/types/database';
import { t } from '@/lib/translations';
import { isEmployeeActive } from '@/lib/employeeVisibility';
import {
  employeeHasHistoryRecords,
  isEmployeeHistoryForeignKeyViolation,
} from '@/lib/employeeStatusGuard';

type StatusFilter = 'all' | 'active' | 'inactive';

const actionButtonClass =
  'inline-flex h-11 w-11 items-center justify-center rounded-md border border-gray-200 text-gray-600 hover:bg-gray-100 hover:text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50';

export default function EmployeesPage() {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [stores, setStores] = useState<Store[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null);
  const [name, setName] = useState('');
  const [employmentStartDate, setEmploymentStartDate] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [hourlyRate, setHourlyRate] = useState('');
  const [storeId, setStoreId] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    fetchEmployees();
    fetchStores();
  }, []);

  const fetchEmployees = async () => {
    try {
      const { data, error } = await supabase
        .from('employees')
        .select('*')
        .order('name', { ascending: true });

      if (error) throw error;
      setEmployees(data || []);
    } catch (error: any) {
      console.error('Error fetching employees:', error.message);
      // Show helpful error message if tables don't exist
      if (error.message?.includes('Could not find the table')) {
        alert(
          'Database tables not found!\n\n' +
          'Please set up your database:\n' +
          '1. Go to your Supabase project\n' +
          '2. Open SQL Editor\n' +
          '3. Follow app/supabase/CANONICAL_SETUP.md and run app/supabase/migration-multi-tenant-superadmin.sql\n\n' +
          'Or visit /setup-check for detailed instructions.'
        );
      } else if (error.message?.includes('sort_order') || error.message?.includes('employment_start_date')) {
        alert(
          'Employees schema is outdated.\n\n' +
          'Please run the canonical migration path:\n' +
          'app/supabase/migration-multi-tenant-superadmin.sql\n' +
          '(see app/supabase/CANONICAL_SETUP.md).'
        );
      } else if (error.message?.includes('hourly_rate')) {
        alert(
          'Employees table is missing hourly_rate.\n\n' +
          'Please run the canonical migration path:\n' +
          'app/supabase/migration-multi-tenant-superadmin.sql\n' +
          '(see app/supabase/CANONICAL_SETUP.md).'
        );
      }
    } finally {
      setLoading(false);
    }
  };

  const fetchStores = async () => {
    try {
      const { data, error } = await supabase
        .from('stores')
        .select('id,name')
        .order('name', { ascending: true });
      if (error) throw error;
      setStores((data || []) as Store[]);
    } catch (error: any) {
      console.error('Error fetching stores:', error.message);
      setStores([]);
    }
  };

  const normalizeDate = (dateValue: string) => (dateValue ? dateValue : null);

  const parseHourlyRate = (): number | null => {
    const raw = hourlyRate.trim();
    if (!raw) return null;
    const n = parseFloat(raw.replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  };

  const buildPayload = (sortOrder?: number) => ({
    name,
    employment_start_date: normalizeDate(employmentStartDate),
    birth_date: normalizeDate(birthDate),
    store_id: storeId || null,
    is_active: isActive,
    hourly_rate: parseHourlyRate(),
    ...(typeof sortOrder === 'number' ? { sort_order: sortOrder } : {}),
  });

  const beginBusy = () => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    return true;
  };

  const endBusy = () => {
    busyRef.current = false;
    setBusy(false);
  };

  const persistStatusUpdate = async (employee: Employee, nextActive: boolean) => {
    const { data, error } = await supabase
      .from('employees')
      .update({ is_active: nextActive })
      .eq('id', employee.id)
      .select('id, is_active');

    if (error) throw error;
    const row = data?.[0];
    if (
      !data ||
      data.length !== 1 ||
      row?.id !== employee.id ||
      (row?.is_active ?? true) !== nextActive
    ) {
      throw new Error(t.employeeStatusNotConfirmed);
    }
  };

  const handleStatusChange = async (employee: Employee, nextActive: boolean) => {
    if (busyRef.current) return;
    const currentlyActive = isEmployeeActive(employee);
    if (currentlyActive === nextActive) return;
    const confirmed = nextActive
      ? confirm(t.confirmReactivateEmployee)
      : confirm(t.confirmDeactivateEmployee);
    if (!confirmed) return;
    if (!beginBusy()) return;

    try {
      await persistStatusUpdate(employee, nextActive);
      await fetchEmployees();
    } catch (error: any) {
      alert('Error: ' + error.message);
    } finally {
      endBusy();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    try {
      if (editingEmployee) {
        const wasActive = isEmployeeActive(editingEmployee);
        if (wasActive && !isActive && !confirm(t.confirmDeactivateEmployee)) return;
        if (!wasActive && isActive && !confirm(t.confirmReactivateEmployee)) return;
        if (!beginBusy()) return;

        const { data, error } = await supabase
          .from('employees')
          .update(buildPayload())
          .eq('id', editingEmployee.id)
          .select('id, is_active');

        if (error) throw error;
        const row = data?.[0];
        if (
          !data ||
          data.length !== 1 ||
          row?.id !== editingEmployee.id ||
          (row?.is_active ?? true) !== isActive
        ) {
          throw new Error(t.employeeStatusNotConfirmed);
        }
      } else {
        if (!beginBusy()) return;
        const nextSortOrder = employees.length + 1;
        const { error } = await supabase
          .from('employees')
          .insert([buildPayload(nextSortOrder)]);

        if (error) throw error;
      }

      setShowModal(false);
      setEditingEmployee(null);
      setName('');
      setEmploymentStartDate('');
      setBirthDate('');
      setIsActive(true);
      setHourlyRate('');
      setStoreId('');
      await fetchEmployees();
    } catch (error: any) {
      alert('Error: ' + error.message);
    } finally {
      endBusy();
    }
  };

  const handleEdit = (employee: Employee) => {
    if (busyRef.current) return;
    setEditingEmployee(employee);
    setName(employee.name);
    setEmploymentStartDate(employee.employment_start_date || '');
    setBirthDate(employee.birth_date || '');
    setIsActive(employee.is_active ?? true);
    setHourlyRate(
      employee.hourly_rate != null && Number.isFinite(Number(employee.hourly_rate))
        ? String(employee.hourly_rate)
        : '',
    );
    setStoreId(employee.store_id ?? '');
    setShowModal(true);
  };

  const offerDeactivation = async (employee: Employee) => {
    if (!isEmployeeActive(employee)) return;
    if (!confirm(t.confirmDeactivateEmployee)) return;
    await persistStatusUpdate(employee, false);
    await fetchEmployees();
  };

  const handleDelete = async (employee: Employee) => {
    if (!beginBusy()) return;
    try {
      let hasHistory = false;
      try {
        hasHistory = await employeeHasHistoryRecords(employee.id);
      } catch (checkError: unknown) {
        console.error('Employee dependency check failed:', checkError);
        alert(t.employeeDependencyCheckFailed);
        return;
      }

      if (hasHistory) {
        alert(t.employeeDeleteBlockedByHistory);
        await offerDeactivation(employee);
        return;
      }

      if (!confirm(t.confirmDeleteEmployeeWithoutRecords)) return;

      const { data, error } = await supabase
        .from('employees')
        .delete()
        .eq('id', employee.id)
        .select('id');

      if (error) {
        if (isEmployeeHistoryForeignKeyViolation(error)) {
          alert(t.employeeDeleteBlockedByHistory);
          await offerDeactivation(employee);
          return;
        }
        throw error;
      }

      if (!data || data.length !== 1 || data[0]?.id !== employee.id) {
        alert(t.employeeDeleteNotConfirmed);
        return;
      }

      await fetchEmployees();
    } catch (error: any) {
      alert('Error: ' + error.message);
    } finally {
      endBusy();
    }
  };

  const handleCloseModal = () => {
    if (busyRef.current) return;
    setShowModal(false);
    setEditingEmployee(null);
    setName('');
    setEmploymentStartDate('');
    setBirthDate('');
    setIsActive(true);
    setHourlyRate('');
    setStoreId('');
  };

  const handleAddEmployee = () => {
    if (busyRef.current) return;
    setEditingEmployee(null);
    setName('');
    setEmploymentStartDate('');
    setBirthDate('');
    setIsActive(true);
    setHourlyRate('');
    setStoreId('');
    setShowModal(true);
  };

  const activeCount = useMemo(
    () => employees.filter((employee) => isEmployeeActive(employee)).length,
    [employees],
  );
  const inactiveCount = employees.length - activeCount;

  const filteredEmployees = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase('de');
    return employees.filter((employee) => {
      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'active' && isEmployeeActive(employee)) ||
        (statusFilter === 'inactive' && !isEmployeeActive(employee));
      const matchesSearch =
        query.length === 0 || employee.name.toLocaleLowerCase('de').includes(query);
      return matchesStatus && matchesSearch;
    });
  }, [employees, searchQuery, statusFilter]);

  if (loading) {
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
      <Layout>
        <div className="min-w-0 space-y-6 overflow-x-hidden">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <h1 className="text-3xl font-bold text-gray-900">{t.employeesTitle}</h1>
              <p className="mt-1 max-w-3xl text-sm text-gray-600">{t.inactiveEmployeesPreserved}</p>
              <p className="mt-1 max-w-3xl text-sm text-gray-600">{t.inactiveEmployeesHint}</p>
            </div>
            <button
              type="button"
              onClick={handleAddEmployee}
              disabled={busy}
              className="inline-flex h-11 shrink-0 items-center justify-center rounded-md bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t.addEmployee}
            </button>
          </div>

          <div className="flex flex-col gap-3 rounded-xl border border-blue-100 bg-white p-4 shadow sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center">
              <label className="sr-only" htmlFor="employee-search">
                {t.employeeSearchLabel}
              </label>
              <input
                id="employee-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t.employeeSearchPlaceholder}
                aria-label={t.employeeSearchLabel}
                className="h-11 w-full min-w-0 rounded-md border-2 border-gray-300 bg-white px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 sm:max-w-xs"
              />
              <div
                className="flex flex-wrap gap-2"
                role="group"
                aria-label={t.employeeFilterGroupAria}
              >
                {([
                  ['all', t.employeeFilterAll],
                  ['active', t.employeeFilterActive],
                  ['inactive', t.employeeFilterInactive],
                ] as const).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={statusFilter === value}
                    onClick={() => setStatusFilter(value)}
                    className={`inline-flex h-11 items-center rounded-md border px-3 py-2 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                      statusFilter === value
                        ? 'border-blue-600 bg-blue-50 text-blue-800'
                        : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap gap-3 text-sm text-gray-700">
              <span>
                {t.employeeCountAll}: <strong>{employees.length}</strong>
              </span>
              <span>
                {t.employeeCountActive}: <strong>{activeCount}</strong>
              </span>
              <span>
                {t.employeeCountInactive}: <strong>{inactiveCount}</strong>
              </span>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-blue-100 bg-white shadow">
            <table className="min-w-[1180px] w-full table-fixed divide-y divide-gray-200">
              <thead className="bg-gradient-to-r from-blue-50 via-indigo-50 to-cyan-50">
                <tr>
                  <th className="w-[220px] px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                    {t.employeeName}
                  </th>
                  <th className="w-[170px] px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                    {t.employmentStartDate}
                  </th>
                  <th className="w-[160px] px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                    {t.birthDate}
                  </th>
                  <th className="w-[190px] px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                    {t.employeeStore}
                  </th>
                  <th className="w-[140px] px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                    {t.status}
                  </th>
                  <th className="w-[120px] px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-gray-500">
                    {t.hourlyRateLabel}
                  </th>
                  <th className="w-[150px] px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                    {t.created}
                  </th>
                  <th className="w-[180px] px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-gray-500">
                    {t.actions}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 bg-white">
                {filteredEmployees.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-sm text-gray-600">
                      {t.employeeNoFilterMatches}
                    </td>
                  </tr>
                ) : (
                  filteredEmployees.map((employee, index) => {
                    const active = isEmployeeActive(employee);
                    return (
                      <tr
                        key={employee.id}
                        className={`transition-colors ${
                          active
                            ? index % 2 === 0
                              ? 'bg-white'
                              : 'bg-slate-50'
                            : 'bg-slate-100 text-gray-600'
                        }`}
                      >
                        <td
                          className={`truncate px-4 py-3 text-sm font-medium ${
                            active ? 'text-gray-900' : 'text-gray-700'
                          }`}
                        >
                          {employee.name}
                        </td>
                        <td className={`px-4 py-3 text-sm ${active ? 'text-gray-600' : 'text-gray-500'}`}>
                          {employee.employment_start_date
                            ? new Date(employee.employment_start_date).toLocaleDateString()
                            : '-'}
                        </td>
                        <td className={`px-4 py-3 text-sm ${active ? 'text-gray-600' : 'text-gray-500'}`}>
                          {employee.birth_date ? new Date(employee.birth_date).toLocaleDateString() : '-'}
                        </td>
                        <td className={`truncate px-4 py-3 text-sm ${active ? 'text-gray-700' : 'text-gray-600'}`}>
                          {stores.find((s) => s.id === employee.store_id)?.name || t.unassignedStore}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${
                              active
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-gray-200 text-gray-700'
                            }`}
                          >
                            {active ? t.active : t.inactive}
                          </span>
                        </td>
                        <td className={`px-4 py-3 text-right text-sm tabular-nums ${active ? 'text-gray-700' : 'text-gray-600'}`}>
                          {employee.hourly_rate != null && Number.isFinite(Number(employee.hourly_rate))
                            ? new Intl.NumberFormat('de-DE', {
                                style: 'currency',
                                currency: 'EUR',
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }).format(Number(employee.hourly_rate))
                            : '—'}
                        </td>
                        <td className={`px-4 py-3 text-sm ${active ? 'text-gray-500' : 'text-gray-500'}`}>
                          {new Date(employee.created_at).toLocaleDateString()}
                        </td>
                        <td className="px-4 py-3 text-right text-sm font-medium">
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => handleEdit(employee)}
                              disabled={busy}
                              title={t.employeeEditAria}
                              aria-label={t.employeeEditAria}
                              className={actionButtonClass}
                            >
                              <Pencil size={16} />
                            </button>
                            {active ? (
                              <button
                                type="button"
                                onClick={() => void handleStatusChange(employee, false)}
                                disabled={busy}
                                title={t.employeeDeactivateAria}
                                aria-label={t.employeeDeactivateAria}
                                className={actionButtonClass}
                              >
                                <UserMinus size={16} />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void handleStatusChange(employee, true)}
                                disabled={busy}
                                title={t.employeeReactivateAria}
                                aria-label={t.employeeReactivateAria}
                                className={actionButtonClass}
                              >
                                <UserCheck size={16} />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDelete(employee)}
                              disabled={busy}
                              title={t.employeeDeletePermanent}
                              aria-label={t.employeeDeleteAria}
                              className={`${actionButtonClass} hover:border-red-200 hover:bg-red-50 hover:text-red-700`}
                            >
                              <Trash2 size={16} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {showModal && (
            <div className="fixed inset-0 z-50 h-full w-full overflow-y-auto bg-gray-600 bg-opacity-50">
              <div className="relative top-20 mx-auto w-[min(24rem,calc(100%-1.5rem))] rounded-md border bg-white p-5 shadow-lg">
                <h3 className="mb-4 text-lg font-bold text-gray-900">
                  {editingEmployee ? t.editEmployee : t.addEmployee}
                </h3>
                <form onSubmit={handleSubmit}>
                  <div className="mb-4">
                    <label className="mb-1 block text-sm font-medium text-gray-700">
                      {t.employeeName}
                    </label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                      disabled={busy}
                      className="w-full rounded-md border-2 border-gray-300 bg-white px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
                      placeholder={t.employeeName}
                    />
                  </div>
                  <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-sm font-medium text-gray-700">
                        {t.employmentStartDate}
                      </label>
                      <input
                        type="date"
                        value={employmentStartDate}
                        onChange={(e) => setEmploymentStartDate(e.target.value)}
                        disabled={busy}
                        className="w-full rounded-md border-2 border-gray-300 bg-white px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-gray-700">{t.birthDate}</label>
                      <input
                        type="date"
                        value={birthDate}
                        onChange={(e) => setBirthDate(e.target.value)}
                        disabled={busy}
                        className="w-full rounded-md border-2 border-gray-300 bg-white px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
                      />
                    </div>
                  </div>
                  <div className="mb-4">
                    <label className="mb-1 block text-sm font-medium text-gray-700">{t.employeeStore}</label>
                    <select
                      value={storeId}
                      onChange={(e) => setStoreId(e.target.value)}
                      disabled={busy}
                      className="w-full rounded-md border-2 border-gray-300 bg-white px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
                    >
                      <option value="">{t.unassignedStore}</option>
                      {stores.map((store) => (
                        <option key={store.id} value={store.id}>
                          {store.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="mb-4">
                    <label className="mb-1 block text-sm font-medium text-gray-700">{t.status}</label>
                    <select
                      value={isActive ? 'active' : 'inactive'}
                      onChange={(e) => setIsActive(e.target.value === 'active')}
                      disabled={busy}
                      className="w-full rounded-md border-2 border-gray-300 bg-white px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
                    >
                      <option value="active">{t.active}</option>
                      <option value="inactive">{t.inactive}</option>
                    </select>
                  </div>
                  <div className="mb-4">
                    <label className="mb-1 block text-sm font-medium text-gray-700">{t.hourlyRateLabel}</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={hourlyRate}
                      onChange={(e) => setHourlyRate(e.target.value)}
                      placeholder="z. B. 24,50"
                      disabled={busy}
                      className="w-full rounded-md border-2 border-gray-300 bg-white px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
                    />
                    <p className="mt-1 text-xs text-gray-500">{t.hourlyRateHint}</p>
                  </div>
                  <div className="flex justify-end space-x-3">
                    <button
                      type="button"
                      onClick={handleCloseModal}
                      disabled={busy}
                      className="h-11 rounded-md bg-gray-200 px-4 py-2 text-gray-700 hover:bg-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {t.cancel}
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="h-11 rounded-md bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {editingEmployee ? t.update : t.create}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      </Layout>
    </AuthGuard>
  );
}
