'use client';

import { t } from '@/lib/translations';
import { isEmployeeActive } from '@/lib/employeeVisibility';
import styles from './montatsplaner.module.css';

export type HeaderEmployee = { id: string; name: string; is_active?: boolean | null };

type Props = {
  year: number;
  employees: HeaderEmployee[];
};

export function HeaderRow({ year, employees }: Props) {
  return (
    <thead>
      <tr>
        <th className={`${styles.cell} ${styles.headerCell} ${styles.headerYear}`} scope="col">
          {year}
        </th>
        <th
          className={`${styles.cell} ${styles.headerCell} ${styles.headerLabelSpacer}`}
          scope="col"
          aria-hidden
        />
        {employees.map((e) => (
          <th
            key={e.id}
            className={`${styles.cell} ${styles.headerCell} ${styles.headerEmployee}`}
            scope="col"
          >
            <span className={styles.headerEmployeeInner}>
              {e.name}
              {!isEmployeeActive(e) ? (
                <span className={styles.screenInactiveMark}> ({t.inactive})</span>
              ) : null}
            </span>
          </th>
        ))}
      </tr>
    </thead>
  );
}
