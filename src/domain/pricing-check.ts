import type { PricingRow, UnitBill } from "../contracts/pricing-file.js"
import type { BillRow } from "../contracts/site.js"
import { normalizeUnit } from "./pricing.js"

function cents(value: number | null) {
  if (value === null) return null
  const result = Math.round(value * 100)
  return Number.isSafeInteger(result) && Math.abs(result / 100 - value) < 1e-8 ? result : null
}

export function billTotals({ declared, rows }: UnitBill) {
  let sum = 0, missing = 0, fractional = 0, withoutPrice = 0, withoutQuantity = 0
  const codes = new Set<string>()
  const duplicateCodes = new Set<string>()
  for (const row of rows) {
    if (row.unitPrice === null) withoutPrice++
    if (row.quantity === null) withoutQuantity++
    if (codes.has(row.code)) duplicateCodes.add(row.code)
    codes.add(row.code)
    const line = cents(row.total)
    if (row.total === null) missing++
    else if (line === null) fractional++
    else sum += line
    if (!Number.isSafeInteger(sum)) throw new Error("合价汇总超出精确计算范围")
  }
  const amount = cents(declared)
  const complete = !missing && !fractional
  return { items: rows.length, missingTotals: missing, fractionalCentTotals: fractional, withoutPrice, withoutQuantity,
    duplicateCodes: duplicateCodes.size, declared, lineSum: complete ? sum / 100 : null,
    difference: complete && amount !== null ? (sum - amount) / 100 : null }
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
