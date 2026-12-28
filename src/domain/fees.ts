import type { Measures, UnitBill } from "../contracts/pricing-file.js"
import { cents, tally } from "./money.js"

function measures(table?: Measures) {
  if (!table) return null
  const summary = tally(table.declared, table.amounts)
  if (!table.amounts.length) return { ...summary, lineSum: null, difference: null }
  return summary
}

function expressionTotal(expression: string, known: Map<string, number | null>) {
  // 只核对文件中明确列出的加法，含费率或未知基数的公式保留原文。
  const terms = expression.trim().split(/\s*\+\s*/)
  if (!terms.length || terms.some(key => !/^[A-Z][A-Z0-9_.]*$/.test(key))) return null
  const amounts = terms.map(key => known.get(key) ?? null)
  return tally(null, amounts).lineSum
}

function difference(actual: number | null, stated: number | null) {
  const left = cents(actual), right = cents(stated)
  return left !== null && right !== null && Number.isSafeInteger(left - right) ? (left - right) / 100 : null
}

export function feeCheck(bill: UnitBill) {
  const fees = bill.fees
  if (!fees) return null
  const known = new Map<string, number | null>([
    ["FBFXGCF", bill.declared], ["DJCSF", fees.measured?.declared ?? null],
    ["ZJCSF", fees.fixed?.declared ?? null], ["AQWMSGF", fees.safety], ["QTXMHJ", fees.other],
  ])
  const external = new Map(fees.taxRows.map(row => [row.symbol, row.amount]))
  if (external.size !== fees.taxRows.length) throw new Error("规费和税金清单存在重复行变量")
  const rows = fees.lines.map(line => {
    if (known.has(line.symbol)) throw new Error("造价汇总的行变量重复或与取费基数重名")
    const calculated = expressionTotal(line.expression, known)
    const taxAmount = external.get(line.symbol) ?? null
    known.set(line.symbol, line.amount)
    return { ...line, calculated, difference: difference(calculated, line.amount),
      taxAmount, taxDifference: difference(taxAmount, line.amount) }
  })
  return { fixed: measures(fees.fixed), measured: measures(fees.measured), safety: fees.safety, other: fees.other,
    rows, formulasChecked: rows.filter(row => row.difference !== null).length,
    taxRowsChecked: rows.filter(row => row.taxDifference !== null).length,
    scope: "分项、措施和汇总分开核对。差额为复算数或规费税金表金额减汇总列示金额。未核算的公式保留原文，差额为空。" }
}
