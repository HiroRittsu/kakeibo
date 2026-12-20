import { useMemo } from 'react'
import { HistoryStyleGroupedEntries } from '../../history/components/HistoryStyleGroupedEntries'
import styles from '../../../shared/styles/App.module.css'
import { getReportCategoryEntries } from '../../../shared/utils/report'
import type { ReportCategoryEntitySeed } from '../../../app/types'
import type { Entry, EntryCategory, PaymentMethod } from '../../../types'

type ReportCategoryEntitiesPageProps = {
  seed: ReportCategoryEntitySeed
  entries: Entry[]
  categoryMap: Map<string, EntryCategory>
  paymentMap: Map<string, PaymentMethod>
  onEdit: (entry: Entry) => void
}

export const ReportCategoryEntitiesPage = ({
  seed,
  entries,
  categoryMap,
  paymentMap,
  onEdit,
}: ReportCategoryEntitiesPageProps) => {
  const filteredEntries = useMemo(
    () => getReportCategoryEntries(entries, categoryMap, seed),
    [entries, categoryMap, seed]
  )

  return (
    <section className={styles.card}>
      <HistoryStyleGroupedEntries
        entries={filteredEntries}
        categoryMap={categoryMap}
        paymentMap={paymentMap}
        onEdit={onEdit}
        emptyMessage="このカテゴリに該当する明細はありません"
      />
    </section>
  )
}
