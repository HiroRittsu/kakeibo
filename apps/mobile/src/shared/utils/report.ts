import dayjs from 'dayjs'
import { CARRYOVER_CATEGORY_ID } from '../constants'
import { getEntryDateKey, getRangeBounds } from './date'
import type { CategoryTotal, ReportCategoryEntitySeed, ReportData, ReportEntry, ReportSummary } from '../../app/types'
import type { EntryCategory, EntryType } from '../../types'

const UNCATEGORIZED_ID = 'uncategorized'

const getReportCategoryId = (id: string | null, categories: ReadonlyMap<string, EntryCategory>) =>
  id && (id === CARRYOVER_CATEGORY_ID || categories.has(id)) ? id : UNCATEGORIZED_ID

const isInReportRange = (entry: ReportEntry, from: string, toExclusive: string) => {
  const date = getEntryDateKey(entry)
  return date >= from && date < toExclusive
}

export const getReportCategoryEntries = <T extends ReportEntry>(
  entries: T[],
  categories: ReadonlyMap<string, EntryCategory>,
  seed: ReportCategoryEntitySeed
): T[] => {
  if (seed.categoryId === CARRYOVER_CATEGORY_ID) return []
  return entries.filter(
    (entry) =>
      entry.entry_type === seed.entryType &&
      getReportCategoryId(entry.entry_category_id, categories) === seed.categoryId &&
      isInReportRange(entry, seed.fromDate, seed.toDateExclusive)
  )
}

const getReportCategoryMeta = (id: string, categories: ReadonlyMap<string, EntryCategory>) => {
  if (id === CARRYOVER_CATEGORY_ID) {
    return { name: '繰越し', icon_key: 'redo', color: '#8f9499' }
  }
  const category = categories.get(id)
  return {
    name: category?.name ?? '未分類',
    icon_key: category?.icon_key ?? null,
    color: category?.color ?? null,
  }
}

export const computeReport = (
  entries: ReportEntry[],
  categories: EntryCategory[],
  range: 'week' | 'month' | 'year',
  baseDate = dayjs()
): ReportData => {
  const { start, end } = getRangeBounds(range, baseDate)
  const from = start.format('YYYY-MM-DD')
  const toExclusive = end.add(1, 'day').format('YYYY-MM-DD')
  const categoryMap = new Map(categories.map((category) => [category.id, category]))

  const summaryTotals: ReportSummary = { income: 0, expense: 0 }
  const categoryMaps: Record<EntryType, Map<string, number>> = {
    income: new Map<string, number>(),
    expense: new Map<string, number>(),
  }

  entries.forEach((entry) => {
    if (!isInReportRange(entry, from, toExclusive)) return

    summaryTotals[entry.entry_type] += entry.amount
    const key = getReportCategoryId(entry.entry_category_id, categoryMap)
    const map = categoryMaps[entry.entry_type]
    map.set(key, (map.get(key) ?? 0) + entry.amount)
  })

  const categoryTotalsByType: Record<EntryType, CategoryTotal[]> = {
    income: Array.from(categoryMaps.income.entries())
      .map(([id, total]) => {
        const category = getReportCategoryMeta(id, categoryMap)
        return {
          id,
          total,
          name: category.name,
          icon_key: category.icon_key,
          color: category.color,
        }
      })
      .sort((a, b) => b.total - a.total),
    expense: Array.from(categoryMaps.expense.entries())
      .map(([id, total]) => {
        const category = getReportCategoryMeta(id, categoryMap)
        return {
          id,
          total,
          name: category.name,
          icon_key: category.icon_key,
          color: category.color,
        }
      })
      .sort((a, b) => b.total - a.total),
  }

  return { summary: summaryTotals, categoryTotalsByType }
}
