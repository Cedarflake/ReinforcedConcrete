import type { ProjectSnapshot, Quantity } from "../contracts/ports.js"
import { expressionKey } from "../domain/expressions.js"
import { normalizeUnit } from "../domain/pricing.js"
import { normalize } from "../domain/takeoff.js"
import { paginate } from "./pagination.js"
import { keys } from "./report-data.js"
import type { Parsed, TableResult } from "./report-data.js"

interface ReportOptions { all?: boolean; precision?: number; offset?: number; limit?: number }
interface Group {
  name: string
  area: string
  specification: string
  unit: string
  rows: Quantity[]
  records: Parsed[]
  details: Parsed[]
}

function value(key: string, v?: string) {
  if (key === "unit") return normalizeUnit(v ?? "")
  if (key === "specification") return (v ?? "").replace(/^(\d+)\s*[xX×*]\s*(\d+)$/, "$1×$2")
  return v?.trim() ?? ""
}

interface LineLink {
  rowId: string
  rowNumber: number
  location: string
  quantity: number
  order?: string
}

function compareDetails(group: Group, horizontal: Map<string, number>, issues: string[], links: LineLink[]) {
  const remaining = new Set(group.rows)
  const stats = { matched: 0, expressions: 0, multipliers: 0, horizontal: 0, lineGroups: 0 }
  if (!group.details.length) return stats
  for (const { quantity, values: r, location } of group.details) {
    const item = [...remaining].find(row => Number(row.quantity) === quantity &&
      (!r.expression || expressionKey(row.expression) === expressionKey(r.expression)) &&
      (r.multiplier === undefined || (row.multiplier ?? 1) === Number(r.multiplier || 1)) &&
      (r.horizontal === undefined || !horizontal.has(row.rowId) ||
        !!r.horizontal && horizontal.get(row.rowId) === Number(r.horizontal)))
    if (!item) {
      issues.push(location + " 明细数量、倍数、水平量或计算式未匹配")
      continue
    }
    remaining.delete(item)
    stats.matched++
    if (r.multiplier !== undefined) stats.multipliers++
    if (r.expression) stats.expressions++
    if (r.horizontal && horizontal.has(item.rowId)) stats.horizontal++
    if (horizontal.has(item.rowId) && group.rows.length === 1 && group.details.length === 1) {
      stats.lineGroups++
      links.push({ rowId: item.rowId, rowNumber: item.rowNumber, quantity, location, order: r.order })
    }
  }
  if (remaining.size) issues.push(group.name + " 有 " + remaining.size + " 项工程明细未找到对应报表行")
  return stats
}

export function compareReport(data: TableResult, model: ProjectSnapshot, args: ReportOptions) {
  if (!model.rows.length || model.rows.some(row => row.includeInSummary === undefined)) throw new Error("工程缺少汇总资格或明细")
  const groups = new Map<string, Group>()
  const issues = [...data.issues]
  const fields = keys.filter(k => data.fields.includes(k))
  function group(input: Parsed["values"]) {
    const key = JSON.stringify(fields.map(k => value(k, input[k])))
    const row: Group = groups.get(key) ?? { name: input.name ?? "", area: input.area ?? "", specification: input.specification ?? "",
      unit: input.unit ?? "", rows: [], records: [], details: [] }
    groups.set(key, row)
    return row
  }
  const included = model.rows.filter(row => row.includeInSummary)
  for (const row of included) {
    if (!row.quantity.trim() || !Number.isFinite(Number(row.quantity))) throw new Error("计量行的数量无效")
    group({ name: row.name, unit: row.unit, specification: row.specification, area: row.area, system: row.system, part: row.part })
      .rows.push(row)
  }
  const hierarchical = data.rows.some(r => /^\d+\.\d+$/.test(r.values.order ?? "") || r.summary)
  let parent: Parsed | undefined
  let children: Parsed[] = []
  function closeGroup() {
    if (!parent) return
    if (!children.length || normalize(children.reduce((sum, r) => sum + r.quantity, 0) - parent.quantity) !== 0)
      issues.push(parent.location + " 下级明细缺失或与汇总不符")
    group(parent.values).details.push(...children)
    children = []
  }
  for (const row of data.rows) {
    const order = row.values.order ?? ""
    if (!hierarchical || row.summary || (/^\d+$/.test(order) && row.summary !== false)) {
      closeGroup()
      group(row.values).records.push(row)
      if (hierarchical) parent = row
    } else if (parent && (row.summary === false || /^\d+\.\d+$/.test(order) && parent.values.order === order.split(".")[0])) {
      const reference = parent.values
      for (const k of fields) {
        if (reference[k] && row.values[k] && value(k, reference[k]) !== value(k, row.values[k])) {
          issues.push(row.location + " 明细和上级属性不同")
          break
        }
      }
      children.push(row)
    } else issues.push(row.location + " 序号或层级无法识别")
  }
  closeGroup()
  const precision = args.precision ?? 6
  const horizontal = new Map<string, number>()
  for (const line of model.lines) if (line.includeInSummary) {
    const factor = line.size ? 2 * (line.size[0] + line.size[1]) : 1000
    const units = Math.round(line.storedM * 100) * factor
    horizontal.set(line.rowId, (horizontal.get(line.rowId) ?? 0) + units)
  }
  for (const [id, units] of horizontal) horizontal.set(id, Math.round(units / 1000) / 100)
  const lineLinks: LineLink[] = []
  const stats = { rows: 0, matched: 0, expressions: 0, multipliers: 0, horizontal: 0, lineGroups: 0 }
  const counts = { same: 0, different: 0, missingInModel: 0, missingInReport: 0 }
  const comparisons = [...groups.values()].flatMap(g => {
    const { records, rows, details, ...labels } = g
    const checked = compareDetails(g, horizontal, issues, lineLinks)
    stats.rows += details.length
    for (const k of ["matched", "expressions", "multipliers", "horizontal", "lineGroups"] as const) stats[k] += checked[k]
    const reported = records.length ? normalize(records.reduce((s, r) => s + r.quantity, 0)) : null
    const actual = rows.length ? normalize(rows.reduce((s, r) => s + Number(r.quantity), 0)) : null
    const delta = reported === null || actual === null ? null : normalize(reported - actual)
    const integer = !g.unit || /^(台|个|组|套|樘|根|只|处|支)$/.test(g.unit)
    const same = delta !== null && (integer ? delta === 0 : Math.abs(delta) < 0.5 * 10 ** -precision)
    const status = reported === null ? "missingInReport" : actual === null ? "missingInModel" : same ? "same" : "different"
    counts[status]++
    if (records.length > 1) issues.push(records[0].location + " 对应多行汇总，请核对分组")
    if (!args.all && status === "same") return []
    return [{ ...labels, status, model: actual, report: reported, delta, modelRows: rows.length, reportRows: records.length,
      ids: rows.map(r => r.rowId).slice(0, 20), locations: records.map(r => r.location).slice(0, 20) }]
  })
  const slice = paginate(comparisons, args)
  return { agreement: issues.length ? "needsReview" : counts.same === groups.size ? "matched" : "different",
    comparedFields: fields, counts, precision, reportGroups: data.rows.length - stats.rows,
    checkedDetails: stats.rows, detailAudit: { ...stats, lineLinks: lineLinks.slice(0, 100), more: lineLinks.length > 100 },
    summaryRows: included.length, excluded: model.rows.length - included.length,
    issueCount: issues.length, issues: issues.slice(0, 40), warnings: fields.includes("area") && fields.includes("specification")
      ? [] : ["按报表已有列比较，缺少分区或规格。"], matched: slice.count, nextOffset: slice.nextOffset, comparisons: slice.items }
}
