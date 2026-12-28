import { z } from "zod"

import { integer, text } from "../contracts/model.js"
import { fingerprint, operation, page } from "../contracts/operations.js"
import { key, reference } from "../contracts/site.js"
import type { BillRow, Report } from "../contracts/site.js"
import { normalizeUnit } from "../domain/pricing.js"
import { checkedBill, importData, publishImport, selection } from "./bill.js"
import { compareReport } from "./compare-report.js"
import { parseTables, readReport } from "./report-data.js"
import type { TableResult } from "./report-data.js"
import { requireValue, sameDigest } from "./site.js"
import type { OpenProject, Site } from "./site.js"

const report = {
  source: key.optional(), sheet: text(64).optional(), reportId: key.optional(), reportSha256: fingerprint.optional(),
}
const reportQuery = z.strictObject({ ...report, ...reference, reportId: key, ...page,
  precision: integer(0, 8).optional(), all: z.boolean().optional() })
const billQuery = z.strictObject({ ...report, ...selection })

function compareBill(data: TableResult, expected: BillRow[]) {
  const byCode = new Map(expected.map(r => [r.code, r]))
  const present = new Set<string>()
  const issues = [...data.issues]
  let exact = 0
  for (const { values, quantity, numberCode, location } of data.rows) {
    const code = values.code ?? ""
    const previous = issues.length
    if (!/^\d{12}$/.test(code) || numberCode) issues.push(location + " 编码应为十二位文本，请核对前导零")
    if (present.has(code)) issues.push(location + " 编码重复 " + code)
    present.add(code)
    const row = byCode.get(code)
    if (!row) {
      issues.push(location + " 多出编码 " + code)
      continue
    }
    const wrong = []
    if (row.name !== values.name) wrong.push("名称")
    if (normalizeUnit(row.unit) !== normalizeUnit(values.unit ?? "")) wrong.push("单位")
    if (Math.abs(row.quantity - quantity) > 1e-8) wrong.push("工程量")
    if (values.features !== undefined && row.features !== values.features) wrong.push("项目特征")
    if (wrong.length) issues.push(location + " " + code + " " + wrong.join("、") + "不符")
    if (previous === issues.length) exact++
  }
  for (const code of byCode.keys()) if (!present.has(code)) issues.push("报表中缺少 " + code)
  return { agreement: issues.length ? "different" : "matched", expected: expected.length, actual: data.rows.length,
    matched: exact, issueCount: issues.length, issues: issues.slice(0, 100) }
}

function workspaceBills(site: Site, args: z.output<typeof billQuery>) {
  if (args.reportSha256 || args.sheet || args.source) throw new Error("对照指定外部报表请提供 reportId")
  const data = importData(site, args)
  const rows = data.batches.flatMap(({ info }) => {
    const bytes = site.writable().read(info.file, 32 * 1024 * 1024)
    if (site.digest(bytes) !== info.sha256) throw new Error("保存的试导入文件与预演指纹不符")
    const raw = site.ports.table(bytes, info.file, data.meta.headers[0].sheet)
    const parsed = parseTables(raw, true)
    if (parsed.issues.length) throw new Error(parsed.issues[0])
    return parsed.rows
  })
  const mapping = site.digest(data.manifest)
  if (site.digest(site.writable().read("manifest-" + mapping.slice(0, 20) + ".json", 64 * 1024 * 1024)) !== mapping)
    throw new Error("清单特征表与预演不一致")
  return { planId: data.meta.planId, ...compareBill({ rows, issues: [], fields: [] }, data.rows) }
}

export function compareProjectReport(site: Site, doc: OpenProject, entry: Report,
  args: { sheet?: string; reportSha256?: string; all?: boolean; precision?: number; offset?: number; limit?: number }) {
  if (entry.type !== "quantities" || entry.source && doc.source.id !== entry.source ||
    entry.revision && entry.revision !== doc.revision || entry.projectSha256 && !sameDigest(doc.sha256, entry.projectSha256))
    throw new Error("工程或版本与所选报表不符")
  const { parsed, ...info } = readReport(site, entry, args)
  return { ...info, projectSha256: doc.sha256, ...compareReport(parsed, doc.model, args) }
}

export function reportOperations(site: Site) {
  return {
    list_reports: operation(z.strictObject({ source: key.optional() }), "查找登记的清单或工程量报表，列出版本与指纹。", args => {
      if (args.source) site.get(args.source, "project")
      const reports = [...site.reports.values()].filter(r => !args.source || !r.source || r.source === args.source).map(r => {
        try {
          const bytes = site.ports.read(r, 32 * 1024 * 1024)
          return { ...r, reportId: r.id, available: true, sha256: site.digest(bytes), bytes: bytes.length }
        } catch {
          return { ...r, reportId: r.id, available: false }
        }
      })
      return { reports, count: reports.length }
    }),
    prepare_i20_import: operation(z.strictObject({ ...selection, save: z.boolean().optional(), expectedPlanId: fingerprint.optional() }),
      "按专业生成试导入工作簿，逐格回读编码及数量。确认计划后保存 XLSX 和项目特征对照表。",
      args => publishImport(site, args), true),
    reconcile_boq: operation(billQuery, "按十二位编码核对试导入工作簿或已登记清单报表，列出重码、缺项和差异。", args => {
      if (!args.reportId) return workspaceBills(site, args)
      const item = requireValue(site.reports.get(args.reportId), "请从 list_reports 选择清单")
      if (item.type !== "boq" || args.source && item.source && item.source !== args.source) throw new Error("清单类型或来源不匹配")
      const { parsed, ...info } = readReport(site, item, args)
      return { ...info, ...compareBill(parsed, checkedBill(site, args).rows) }
    }),
    reconcile_report: operation(reportQuery, "按报表共有列复核工程量。汇总对总量，明细逐条匹配，差额为报表减去工程。", args =>
      compareProjectReport(site, site.project(args), requireValue(site.reports.get(args.reportId), "未登记此报表"), args)),
  }
}
