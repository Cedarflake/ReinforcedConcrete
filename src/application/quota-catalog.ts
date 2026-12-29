import { z } from "zod"

import { text } from "../contracts/model.js"
import { fingerprint, operation, page } from "../contracts/operations.js"
import { recordId } from "../contracts/site.js"
import type { BillRow, QuotaCatalog } from "../contracts/site.js"
import { bySpecificity, containsRate, headings, reviewRanges } from "../domain/quota-catalog.js"
import { paginate } from "./pagination.js"
import { distinct, requireValue } from "./site.js"
import type { Site } from "./site.js"

export const catalogRef = { catalog: text(210).optional(), expectedSha256: fingerprint.optional() }
type CatalogRef = { catalog?: string; expectedSha256?: string }

function registered(site: Site) {
  return distinct(site.profile.quotaCatalogs, c => c.id, "定额目录编号")
}

function directories(site: Site) {
  const sources = registered(site)
  const files = new Map<string, QuotaCatalog | string>(sources)
  for (const { file } of site.ports.workspace?.candidates() ?? []) {
    if (/\.dekx$/i.test(file) && !files.has(file)) files.set(file, file)
  }
  return files
}

export function quotaQuery(site: Site) {
  return operation(z.strictObject({
    ...catalogRef, ...page, recordId: recordId.optional(), search: text(160).optional(),
    section: z.string().regex(/^[a-zA-Z](?:\.[a-zA-Z0-9]{1,12}){0,16}$/).optional(),
    quotaId: z.string().regex(/^[a-zA-Z]{1,12}\d{1,10}$/).optional(),
  }), "列出本机定额目录。指定 catalog 后按章节、关键词、记录号或子目编号范围检索。目录编码仅供核对，不含单价。", args => {
    const files = directories(site)
    if (!args.catalog) {
      if (args.expectedSha256 || args.recordId || args.search || args.section || args.quotaId)
        throw new Error("请先指定定额目录 catalog")
      const items = [...files.values()].map(f => typeof f === "string" ? { id: f, registered: false } :
        { id: f.id, registered: true, sha256: f.sha256, assignments: f.assignments.length })
      return { files: paginate(items, args) }
    }
    const source = requireValue(files.get(args.catalog), "未找到指定的定额目录")
    const { sha256, entries } = site.ports.quotaDirectory(source, args.expectedSha256)
    const section = args.section?.toUpperCase()
    const words = args.search?.toLowerCase().split(/\s+/) ?? []
    const rows = headings(entries).filter(r => {
      if (args.recordId && r.recordId !== args.recordId) return false
      if (section && section !== r.section && !r.section?.startsWith(section + ".")) return false
      if (args.quotaId && !containsRate(r.range, args.quotaId)) return false
      const haystack = (r.title + " " + r.range).toLowerCase()
      return words.every(w => haystack.includes(w))
    })
    if (args.quotaId) rows.sort(bySpecificity)
    return { catalog: args.catalog, sha256, totalRecords: entries.length, ...paginate(rows, args) }
  })
}

export function catalogReview(site: Site, ref: CatalogRef) {
  if (!ref.catalog) {
    if (ref.expectedSha256) throw new Error("请先指定定额目录 catalog")
    return
  }
  const source = requireValue(registered(site).get(ref.catalog), "请在 quotaCatalogs 中登记目录和清单对应关系")
  const { entries, sha256 } = site.ports.quotaDirectory(source, ref.expectedSha256)
  const byId = new Map(headings(entries).map(entry => [entry.recordId, entry]))
  const assignments = distinct(source.assignments, a => a.code, "定额目录对应的清单编码")
  const bill = distinct(site.profile.bill, r => r.code, "清单编码")
  for (const { code, records } of assignments.values()) {
    if (!bill.has(code)) throw new Error("目录对应的清单编码未登记 " + code)
    if (new Set(records).size !== records.length || records.some(id => !byId.has(id)))
      throw new Error("定额目录记录重复或不存在 " + code)
  }
  const summary = { catalog: source.id, sha256, located: 0, unlocated: 0, differentCodes: 0, withoutHints: 0, outsideRanges: 0 }
  function review(row: BillRow) {
    const match = assignments.get(row.code)
    if (!match) {
      summary.unlocated++
      return
    }
    const selected = match.records.map(id => requireValue(byId.get(id), "未找到定额目录记录"))
    const result = reviewRanges(row, selected)
    summary.located++
    if (result.differingRecords.length) summary.differentCodes++
    if (selected.every(r => !r.codeHints.length)) summary.withoutHints++
    if (result.uncoveredRates.length) summary.outsideRanges++
    return { ...result, note: match.note }
  }
  return { review, summary }
}
