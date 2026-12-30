import { z } from "zod"

import { checked } from "../contracts/model.js"
import { billRow, reportItem } from "../contracts/site.js"
import type { Report } from "../contracts/site.js"
import { requireValue, sameDigest } from "./site.js"
import type { Site } from "./site.js"

const cell = z.union([z.string(), z.number(), z.null()])
const tables = z.array(z.object({
  sheet: z.string().optional(), page: z.number().optional(), table: z.number().optional(),
  rowNumbers: z.array(z.int().positive()).max(100000).optional(),
  rows: z.array(z.array(cell).max(512)).max(100000),
})).max(1500)
const names = {
  code: ["项目编码", "清单编码"], name: ["项目名称", "清单名称", "构件名称", "名称"], area: ["区域", "分区"],
  order: ["序号", "编号"], specification: ["规格型号", "规格"], unit: ["单位", "计量单位"],
  quantity: ["工程量", "清单工程量", "清单数量", "清单总量"],
  part: ["部位"], system: ["系统"], expression: ["计算式"], horizontal: ["水平量"], multiplier: ["倍数"], features: ["项目特征", "项目特征描述", "清单特征", "特征描述"],
}
const preparationNames = {
  ...names, code: [...names.code, "清单号"], unit: [...names.unit, "基本单位"], quantity: [...names.quantity, "数量"],
  type: ["类型"], quota: ["定额号"], material: ["材料代码"],
}
type Column = keyof typeof preparationNames
type Cell = z.output<typeof cell>
export interface Parsed {
  values: Partial<Record<Column, string>>
  quantity: number
  location: string
  numberCode?: boolean
  summary?: boolean
}
export interface TableResult {
  preparation?: { sections: number; quotas: number; materials: number }
  fields: Column[]
  rows: Parsed[]
  issues: string[]
}
export const keys: Column[] = ["area", "name", "specification", "unit", "part", "system"]
const clean = (value: Cell | undefined) => String(value ?? "").trim().replace(/[\r\n]+/g, "")

function header(row: Cell[], bill: boolean) {
  const columns = new Map<Column, number>()
  const labels = row.map(value => clean(value).replace(/\s/g, ""))
  const prepared = bill && ["类型", "清单号", "项目名称", "基本单位", "数量"].every(name => labels.includes(name))
  let ambiguous = false
  for (const [key, aliases] of Object.entries(prepared ? preparationNames : names) as [Column, string[]][]) {
    const cols = labels.flatMap((value, index) => aliases.includes(value) ? [index] : [])
    if (cols.length > 1) ambiguous = true
    if (cols.length) columns.set(key, cols[0])
  }
  if (!columns.has("name") || !columns.has("unit") || !columns.has("quantity") || (bill && !columns.has("code")))
    return
  if (ambiguous && bill) throw new Error("清单表头含重复列，请按编码、名称、单位、工程量和项目特征各保留一列")
  return ambiguous ? undefined : columns
}

function plain(data: unknown, bill: boolean): TableResult {
  if (bill) {
    const item = billRow.extend({ features: billRow.shape.features.unwrap().optional() })
    const entries = checked(z.array(item).min(1).max(50000), data)
    const fields: Column[] = ["code", "name", "unit", "quantity"]
    if (entries.some(r => r.features !== undefined)) fields.push("features")
    return { fields, issues: [], rows: entries.map((r, i) => ({
      values: { code: r.code, name: r.name, unit: r.unit, features: r.features },
      quantity: r.quantity, location: "第" + (i + 1) + "项",
    })) }
  }
  const entries = checked(z.array(reportItem).min(1).max(50000), data)
  const fields = keys.filter(k => k === "area" || k === "name" || k === "specification" || k === "unit" ||
    (k === "part" || k === "system") && entries.some(e => e[k] !== undefined))
  return { fields, issues: [], rows: entries.map((r, i) => ({ quantity: r.quantity,
    location: "第" + (r.row ?? i + 1) + "行", summary: r.summary, values: {
      area: r.area, name: r.name, unit: r.unit, specification: r.specification, order: r.order,
      part: r.part, system: r.system, expression: r.expression, multiplier: r.multiplier?.toString(),
    } })) }
}

function preparationRow(v: Parsed["values"], counts: NonNullable<TableResult["preparation"]>) {
  if (v.type === "清单") return "bill"
  const code = v.code ?? ""
  if (!v.type && !code && !v.quantity && !v.quota && !v.material && (!v.name || v.name === "项目名称"))
    return "heading"
  if (v.type === "分部" && !v.quantity && !v.quota && !v.material && !/^\d{12}$/.test(code)) {
    counts.sections++
    return "section"
  }
  if (!code && v.type === "定额" && v.quota) {
    counts.quotas++
    return "quota"
  }
  if (!code && v.type === "材料" && v.material) {
    counts.materials++
    return "material"
  }
  return "unknown"
}

export function parseTables(data: unknown, isBill: boolean, sheet?: string): TableResult {
  const all = checked(tables, data)
  const rows: Parsed[] = [], issues: string[] = []
  let fields: Column[] | undefined
  let preparation: TableResult["preparation"]
  for (const t of all) {
    if (sheet && t.sheet !== sheet) continue
    const label = t.sheet ?? "第" + t.page + "页表" + (t.table ?? 1)
    const start = t.rows.slice(0, 60).findIndex(row => header(row, isBill))
    if (start < 0) {
      if (!isBill && (t.page || t.rows.some(r => r.some(v => clean(v))))) issues.push(label + " 没有可识别的工程量列")
      continue
    }
    const columns = requireValue(header(t.rows[start], isBill), "未找到列标题")
    const found = [...columns.keys()].sort()
    if (fields && fields.join() !== found.join()) throw new Error("不同表头请按工作表分开核对")
    fields = found
    if (columns.has("type")) preparation ??= { sections: 0, quotas: 0, materials: 0 }
    for (let i = start + 1; i < t.rows.length; i++) {
      const row = t.rows[i]
      if (!row.some(cell => clean(cell))) continue
      const repeated = header(row, isBill)
      if (repeated) {
        if (isBill && (repeated.size !== columns.size || [...columns].some(([key, index]) => repeated.get(key) !== index)))
          throw new Error(label + " 表头或列序发生变化，请拆表核对")
        continue
      }
      const values: Parsed["values"] = {}
      for (const [key, index] of columns)
        values[key] = key === "features" ? String(row[index] ?? "") : clean(row[index])
      const location = label + " 第" + (t.rowNumbers?.[i] ?? i + 1) + "行"
      if (!values.code && /^(?:本页)?(?:合计|总计|小计|累计)$/.test(values.name || values.order || "")) continue
      if (preparation) {
        const kind = preparationRow(values, preparation)
        if (kind === "unknown") issues.push(location + " 数据准备表类型缺失或与编号不符")
        if (kind !== "bill") continue
      }
      const amount = values.quantity ?? ""
      const quantity = Number(amount.replaceAll(",", ""))
      if (!values.name || !/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(amount) ||
        !Number.isFinite(quantity) || Math.abs(quantity) >= 1e12 || Object.values(values).some(t => /\uFFFD|\(cid[:]\d+\)/.test(t))) {
        issues.push(location + " 缺少名称、有效数量或可读文字")
        continue
      }
      const code = columns.get("code")
      rows.push({ values, quantity, location, numberCode: code !== undefined && typeof row[code] === "number" })
    }
  }
  if (!fields || !rows.length) throw new Error("没有可比较的报表行，请核对所选工作表和列名")
  return { rows, fields, issues, ...(preparation && { preparation }) }
}

export function readReport(site: Site, report: Report, args: { sheet?: string; reportSha256?: string }) {
  const sheet = args.sheet ?? report.sheet
  const bytes = site.ports.read(report, 32 * 1024 * 1024)
  const sha256 = site.digest(bytes)
  if (args.reportSha256 && !sameDigest(args.reportSha256, sha256)) throw new Error("报表版本已变化")
  const json = /\.json$/i.test(report.file)
  if (json && sheet) throw new Error("JSON 报表无需选择工作表")
  const data = site.ports.table(bytes, report.file, sheet)
  const bill = report.type === "boq"
  return { reportId: report.id, sha256, parsed: json ? plain(data, bill) : parseTables(data, bill, sheet) }
}
