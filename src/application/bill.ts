import { z } from "zod"

import { code, key } from "../contracts/site.js"
import type { BillRow } from "../contracts/site.js"
import type { SheetData } from "../contracts/site-ports.js"
import { bytesOf } from "./site.js"
import type { Site } from "./site.js"

export const selection = { trade: key.optional(), codes: z.array(code).min(1).max(200).optional(), pilotOnly: z.boolean().optional() }
const query = z.strictObject(selection)
export type Filter = z.output<typeof query>

export function verifyInputs(site: Site) {
  for (const item of site.profile.inputs) site.ports.read(item, 32 * 1024 * 1024)
}

export function billData(site: Site, args: Filter) {
  if (args.codes && args.pilotOnly) throw new Error("指定编码或试验清单请择一使用")
  if (args.codes && args.codes.length !== new Set(args.codes).size) throw new Error("所选清单编码重复")
  verifyInputs(site)
  const rows = site.profile.bill.filter(r => (!args.trade || r.trade === args.trade) &&
    (!args.codes || args.codes.includes(r.code)) && (!args.pilotOnly || r.pilot))
  if (!rows.length) throw new Error("没有匹配的清单，请检查本地配置中的 bill 和专业范围")
  const registry = new Map<string, number>()
  const trades = new Map<string, number>()
  for (const row of site.profile.bill) registry.set(row.code, (registry.get(row.code) ?? 0) + 1)
  const issues: string[] = []
  const flags = rows.map(r => {
    trades.set(r.trade, (trades.get(r.trade) ?? 0) + 1)
    if (registry.get(r.code) !== 1) issues.push(r.code + " 清单编码重复")
    const list = [...(r.flags ?? [])]
    if (r.quantity === 0) list.push("工程量为零")
    if (!r.features) list.push("缺少项目特征")
    if (/[?？]|待定|待核|待查|待补|未定|未确认|暂估/.test(r.name + r.features + (r.note ?? ""))) list.push("有未决内容")
    return { ...r, flags: [...new Set(list)] }
  })
  for (const code of args.codes ?? []) if (!rows.some(r => r.code === code)) issues.push(code + " 不在所选清单内")
  const summary = [...trades].map(([trade, items]) => ({ trade, items }))
  return { rows: flags, matched: rows.length, summary, issues: [...new Set(issues)], flagged: flags.filter(r => r.flags.length).length,
    sha256: site.fingerprint({ version: 1, rows }) }
}

export function checkedBill(site: Site, args: Filter) {
  const result = billData(site, args)
  if (result.issues.length) throw new Error(result.issues.slice(0, 3).join("，"))
  return result
}

const headers = [
  { sheet: "分部分项工程量清单", values: ["序号", "项目编码", "项目名称", "计量单位", "工程量"] },
  { sheet: "措施项目清单", values: ["序号", "项  目  名  称"] },
  { sheet: "其他项目清单", values: ["序号", "项  目 名  称"] },
]
export const transfer = { ...selection, includeFeatures: z.boolean().optional() }
type Transfer = Filter & { includeFeatures?: boolean }

function tableRow(r: BillRow, i: number, includeFeatures: boolean) {
  const fields = [i + 1, r.code, r.name, r.unit, r.quantity]
  if (includeFeatures) fields.push(r.features)
  return fields
}

export function importData(site: Site, args: Transfer) {
  const data = checkedBill(site, args)
  const base = site.profile.importHeaders ?? headers
  if (base[0].sheet !== headers[0].sheet || base[0].values.length !== headers[0].values.length ||
    base[0].values.some((v, i) => v !== headers[0].values[i]))
    throw new Error("请检查分部分项工程量清单的工作表名和导入列序")
  const withFeatures = args.includeFeatures === true
  const labels = base.map((h, i) => i || !withFeatures ? h : { ...h, values: [...h.values, "项目特征描述"] })
  const format = withFeatures ? "import-features-1" : "import-1"
  const planId = site.fingerprint({ format, data: data.sha256, labels })
  const batches = data.summary.map(({ trade }) => {
    const lines = data.rows.filter(row => row.trade === trade)
    const tables: SheetData[] = labels.map(({ sheet, values }, index) => ({
      sheet, rows: index ? [values] : [values, ...lines.map((line, i) => tableRow(line, i, withFeatures))],
    }))
    const bytes = site.ports.workbook(tables)
    if (JSON.stringify(site.ports.table(bytes, "items.xlsx")) !== JSON.stringify(tables))
      throw new Error("生成的表格与清单内容不一致")
    const sha256 = site.digest(bytes)
    const file = "boq-" + sha256.slice(0, 20) + ".xlsx"
    return { bytes, info: { trade, count: lines.length, first: tables[0].rows[1], sha256, file } }
  })
  const meta = { planId, sourceSha256: data.sha256, matched: data.matched, flagged: data.flagged,
    batches: batches.map(b => b.info), headers: labels, verified: true }
  const manifest = bytesOf({ ...meta, rows: data.rows })
  return { meta, batches, manifest, rows: data.rows }
}

export function publishImport(site: Site, args: Transfer & { save?: boolean; expectedPlanId?: string }) {
  const { meta, batches, manifest } = importData(site, args)
  if (!args.save) return meta
  if (args.expectedPlanId !== meta.planId) throw new Error("请重新预演并确认清单导入计划")
  verifyInputs(site)
  const files = batches.map(batch => site.publish("boq", ".xlsx", batch.bytes))
  const mapping = site.publish("manifest", ".json", manifest)
  return { ...meta, saved: { files, mapping } }
}
