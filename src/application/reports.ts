import { z } from "zod"

import { integer, text } from "../contracts/model.js"
import { fingerprint, operation, page } from "../contracts/operations.js"
import { fileRef, key, reference } from "../contracts/site.js"
import type { BillRow, Report } from "../contracts/site.js"
import { normalizeUnit } from "../domain/pricing.js"
import { checkedBill, importData, publishImport, transfer } from "./bill.js"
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
const billQuery = z.strictObject({ ...report, ...transfer,
  file: fileRef.refine(name => name.length <= 210 && !name.includes("/") && /\.xlsx?$/i.test(name)).optional(),
})

const lineBreaks = (value: string) => value.replace(/\r\n?/g, "\n")

function featureDifference(expected: string, actual: string) {
  if (!actual.trim()) return " 回传表的项目特征为空"
  if (!expected.trim()) return " 底稿的项目特征为空"
  const left = Array.from(lineBreaks(expected)), right = Array.from(lineBreaks(actual))
  let i = 0
  while (i < left.length && left[i] === right[i]) i++
  const excerpt = (chars: string[]) => chars[i] === undefined ? "文本结束" : JSON.stringify(chars.slice(i, i + 16).join(""))
  return " 项目特征从第" + (i + 1) + "个字符起不同，底稿为" + excerpt(left) + "，回传为" + excerpt(right)
}

function compareBill(data: TableResult, expected: BillRow[], required = false) {
  const byCode = new Map(expected.map(r => [r.code, r]))
  const occurrences = new Map<string, number>()
  for (const { values } of data.rows) {
    const code = values.code ?? ""
    occurrences.set(code, (occurrences.get(code) ?? 0) + 1)
  }
  const issues = [...data.issues]
  const featureAudit = { required, matched: 0, different: 0, notProvided: 0, blank: 0, unpaired: expected.length }
  let exact = 0
  for (const { values, quantity, numberCode, location } of data.rows) {
    const code = values.code ?? ""
    if (!/^\d{12}$/.test(code) || numberCode) {
      issues.push(location + " 编码应为十二位文本，请核对前导零")
      continue
    }
    const duplicate = occurrences.get(code) !== 1
    if (duplicate) issues.push(location + " 编码重复 " + code)
    const row = byCode.get(code)
    if (!row) {
      issues.push(location + " 多出编码 " + code)
      continue
    }
    const wrong = []
    if (row.name !== values.name) wrong.push("名称")
    if (normalizeUnit(row.unit) !== normalizeUnit(values.unit ?? "")) wrong.push("单位")
    if (Math.abs(row.quantity - quantity) > 1e-8) wrong.push("工程量")
    if (wrong.length) issues.push(location + " " + code + " " + wrong.join("、") + "不符")
    if (duplicate) continue

    featureAudit.unpaired--
    const label = location + " " + code
    let problem: string | undefined
    if (values.features === undefined) {
      featureAudit.notProvided++
      if (required) problem = " 未提供项目特征字段"
    } else if (!values.features.trim() && !row.features.trim()) {
      featureAudit.blank++
      if (required) problem = " 底稿和回传表的项目特征均为空"
    } else if (lineBreaks(row.features) !== lineBreaks(values.features)) {
      featureAudit.different++
      problem = featureDifference(row.features, values.features)
    } else featureAudit.matched++
    if (problem) issues.push(label + problem)
    if (!wrong.length && !problem) exact++
  }
  for (const code of byCode.keys()) if (!occurrences.has(code)) issues.push("报表中缺少 " + code)
  return { agreement: issues.length ? "different" : "matched", expected: expected.length, actual: data.rows.length,
    matched: exact, featureAudit, ...(data.preparation && { preparation: data.preparation }),
    issueCount: issues.length, issues: issues.slice(0, 100) }
}

function incomingBill(site: Site, args: z.output<typeof billQuery>, file: string) {
  if (args.reportId || args.source) throw new Error("指定工作目录文件时请省略 reportId 和 source")
  const bytes = site.writable().read(file, 32 * 1024 * 1024)
  const sha256 = site.digest(bytes)
  if (args.reportSha256 && !sameDigest(args.reportSha256, sha256)) throw new Error("报表版本已变化")
  const parsed = parseTables(site.ports.table(bytes, file, args.sheet), true, args.sheet)
  return { file, sha256, ...compareBill(parsed, checkedBill(site, args).rows, args.includeFeatures) }
}

function workspaceBills(site: Site, args: z.output<typeof billQuery>) {
  if (args.reportSha256 || args.sheet || args.source) throw new Error("对照外部报表请提供 reportId 或工作目录文件名 file")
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
  return { planId: data.meta.planId, ...compareBill({ rows, issues: [], fields: [] }, data.rows, args.includeFeatures) }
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
    prepare_i20_import: operation(z.strictObject({ ...transfer, save: z.boolean().optional(), expectedPlanId: fingerprint.optional() }),
      "按专业预演和另存试导入表。includeFeatures 为真时，在工程量后追加项目特征描述列。",
      args => publishImport(site, args), true),
    reconcile_boq: operation(billQuery, "核对试表、登记报表或工作目录下的回传表 file，支持数据准备表的清单行。includeFeatures 为真时要求逐项核对项目特征。", args => {
      if (args.file) return incomingBill(site, args, args.file)
      if (!args.reportId) return workspaceBills(site, args)
      const item = requireValue(site.reports.get(args.reportId), "请从 list_reports 选择清单")
      if (item.type !== "boq" || args.source && item.source && item.source !== args.source) throw new Error("清单类型或来源不匹配")
      const { parsed, ...info } = readReport(site, item, args)
      return { ...info, ...compareBill(parsed, checkedBill(site, args).rows, args.includeFeatures) }
    }),
    reconcile_report: operation(reportQuery, "按报表共有列复核工程量。汇总对总量，明细逐条匹配，差额为报表减去工程。", args =>
      compareProjectReport(site, site.project(args), requireValue(site.reports.get(args.reportId), "未登记此报表"), args)),
  }
}
