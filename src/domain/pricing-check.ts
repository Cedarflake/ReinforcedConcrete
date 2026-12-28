import type { PricingRow, UnitBill } from "../contracts/pricing-file.js"
import type { BillRow } from "../contracts/site.js"
import { tally } from "./money.js"
import { normalizeUnit } from "./pricing.js"

export function billTotals({ declared, rows }: UnitBill) {
  const codes = new Set<string>()
  const duplicateCodes = new Set<string>()
  for (const row of rows) {
    if (codes.has(row.code)) duplicateCodes.add(row.code)
    codes.add(row.code)
  }
  return { ...tally(declared, rows.map(row => row.total)), duplicateCodes: duplicateCodes.size,
    withoutPrice: rows.filter(row => row.unitPrice === null).length,
    withoutQuantity: rows.filter(row => row.quantity === null).length }
}

const tidy = (s: string) => s.replace(/\r\n?/g, "\n").split("\n").map(line => line.trim()).join("\n").trim()

export function compareBill(rows: BillRow[], exchange: PricingRow[]) {
  const groups = new Map<string, PricingRow[]>()
  for (const item of exchange) {
    const group = groups.get(item.code) ?? []
    group.push(item)
    groups.set(item.code, group)
  }
  const comparisons = rows.map(row => {
    const matches = groups.get(row.code) ?? []
    groups.delete(row.code)
    const issues: string[] = []
    const actual = matches.length === 1 ? matches[0] : undefined
    if (!matches.length) issues.push("交换文件缺项")
    else if (!actual) issues.push("交换文件重码")
    if (actual) {
      if (tidy(row.name) !== tidy(actual.name)) issues.push("项目名称")
      if (normalizeUnit(row.unit) !== normalizeUnit(actual.unit)) issues.push("计量单位")
      if (row.quantity !== actual.quantity) issues.push("工程量")
      if (tidy(row.features) !== tidy(actual.features)) issues.push("项目特征")
    }
    return { code: row.code, name: row.name, unit: row.unit, quantity: row.quantity, features: row.features,
      issues, matched: !issues.length, actual, candidates: matches.length }
  })
  const extra = [...groups.values()].flat()
  return { comparisons, extra, matched: comparisons.filter(item => item.matched).length }
}
