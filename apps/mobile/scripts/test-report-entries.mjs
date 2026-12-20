import assert from 'node:assert/strict'
import dayjs from 'dayjs'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
})
try {
  const { backFromPage, openEntryInput, openReportCategoryEntities } = await vite.ssrLoadModule('/src/app/state/appActions.ts')
  const { appReducer, createInitialAppState } = await vite.ssrLoadModule('/src/app/state/appReducer.ts')
  const { CARRYOVER_CATEGORY_ID } = await vite.ssrLoadModule('/src/shared/constants.ts')
  const { computeReport, getReportCategoryEntries } = await vite.ssrLoadModule('/src/shared/utils/report.ts')

  const food = {
    id: 'food',
    name: '食費',
    type: 'expense',
    family_id: 'test',
    sort_order: 0,
    created_at: '',
    updated_at: '',
  }
  const categories = new Map([[food.id, food]])
  const baseDate = dayjs('2026-12-20')
  const seed = {
    categoryId: 'uncategorized',
    categoryName: '未分類',
    rangeLabel: '2026年 12月',
    entryType: 'expense',
    fromDate: '2026-12-01',
    toDateExclusive: '2027-01-01',
  }

  const uncategorized = {
    entry_type: 'expense',
    amount: 300,
    entry_category_id: null,
    occurred_on: '2026-12-01',
    occurred_at: '2026-11-30T15:00:00Z',
  }
  const missingCategory = { ...uncategorized, amount: 100, entry_category_id: 'missing' }
  const categorized = { ...uncategorized, amount: 200, entry_category_id: food.id }
  const income = { ...uncategorized, entry_type: 'income', amount: 700 }
  const nextMonth = { ...uncategorized, occurred_on: '2027-01-01', occurred_at: '2026-12-31T15:00:00Z' }
  const carryover = { ...uncategorized, entry_category_id: CARRYOVER_CATEGORY_ID }
  const entries = [uncategorized, missingCategory, categorized, income, nextMonth, carryover]

  const report = computeReport(entries, [food], 'month', baseDate)
  assert.equal(report.summary.expense, 900)
  assert.equal(report.summary.income, 700)
  assert.equal(report.categoryTotalsByType.expense.find((item) => item.id === seed.categoryId)?.total, 400)
  assert.deepEqual(getReportCategoryEntries(entries, categories, seed), [uncategorized, missingCategory])
  assert.deepEqual(getReportCategoryEntries(entries, categories, { ...seed, categoryId: food.id }), [categorized])
  assert.deepEqual(getReportCategoryEntries(entries, categories, { ...seed, entryType: 'income' }), [income])
  assert.deepEqual(getReportCategoryEntries(entries, categories, { ...seed, categoryId: CARRYOVER_CATEGORY_ID }), [])

  const edited = { ...uncategorized, entry_category_id: food.id }
  const updatedEntries = [edited, ...entries.slice(1)]
  assert.deepEqual(getReportCategoryEntries(updatedEntries, categories, seed), [missingCategory])
  assert.equal(
    computeReport(updatedEntries, [food], 'month', baseDate).categoryTotalsByType.expense.find((item) => item.id === food.id)?.total,
    500
  )

  const initial = createInitialAppState()
  initial.nav.activeTab = 'reports'
  const detail = appReducer(initial, openReportCategoryEntities(seed, 'main'))
  const editor = appReducer(detail, openEntryInput({
    id: 'example-entry',
    entryType: 'expense',
    amount: 300,
    entryCategoryId: null,
    paymentMethodId: null,
    memo: null,
    occurredAt: uncategorized.occurred_at,
  }, 'reports', 'report-category-entities'))
  const afterEdit = appReducer(editor, backFromPage())
  assert.equal(afterEdit.nav.page, 'report-category-entities')
  assert.equal(afterEdit.context.reportCategorySeed, seed)
  const afterDetail = appReducer(afterEdit, backFromPage())
  assert.equal(afterDetail.nav.page, 'main')
  assert.equal(afterDetail.nav.activeTab, 'reports')
  assert.equal(afterDetail.context.reportCategorySeed, null)
  console.log('Report totals, detail filtering, and edit navigation passed')
} finally {
  await vite.close()
}
