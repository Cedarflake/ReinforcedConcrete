import { z } from "zod"

import { operation, page } from "../contracts/operations.js"
import { code, key, reference } from "../contracts/site.js"
import type { BillRow, Entity, SiteProfile } from "../contracts/site.js"
import { price } from "../domain/pricing.js"
import { checkedBill, selection } from "./bill.js"
import type { Filter } from "./bill.js"
import { selected } from "./drawing-data.js"
import { inventory, matchesSymbol } from "./models.js"
import { paginate } from "./pagination.js"
import { distinct, requireValue } from "./site.js"
import type { OpenProject, Site } from "./site.js"

type Link = SiteProfile["evidence"][number]
function loadEvidence(site: Site, codes: Set<string>) {
  const bySource = new Map<string, Set<string>>()
  const evidence = site.profile.evidence.filter(e => codes.has(e.code))
  const found = new Map<string, Map<string, Entity>>()
  const drawings = []
  for (const entry of evidence) {
    const paths = bySource.get(entry.source) ?? new Set<string>()
    for (const path of [...entry.paths, ...entry.support ?? []]) paths.add(path)
    bySource.set(entry.source, paths)
  }
  for (const [source, ids] of bySource) {
    const doc = site.open({ source }, "drawing")
    found.set(source, selected(site, doc, [...ids]))
    drawings.push({ source, sha256: doc.sha256, paths: ids.size })
  }
  return { found, evidence, drawings }
}

function verifyLinks(links: Link[], found: Map<string, Map<string, Entity>>) {
  const seen = new Set<string>()
  let quantity = 0
  const results = links.map(link => {
    const { source, paths, multiplier, each } = link
    const entities = requireValue(found.get(source), "缺少原图")
    const positions = paths.map((path, i) => {
      const id = source + "/" + path
      if (seen.has(id)) throw new Error("同一编码重复计量图元 " + path)
      seen.add(id)
      const item = requireValue(entities.get(path), "图上未找到 " + path)
      if (link.anchor && link.anchor.some((v, j) => Math.abs(v - item.at[j]) > 0.001)) throw new Error(path + " 的原图坐标已变化")
      if (link.block && item.block !== link.block || link.text && item.text !== link.text)
        throw new Error(path + " 的图块或标注与登记依据不符")
      return { path, at: item.at, text: item.text, block: item.block, marker: link.markerHandles?.[i] }
    })
    if (link.markerHandles && link.markerHandles.length !== paths.length) throw new Error("计数标注和原图未逐项配对")
    const count = positions.length * multiplier * each
    quantity += count
    return { ...link, positions, quantity: count }
  })
  return { quantity: links.length ? quantity : null, positions: seen.size, results }
}

function equipment(site: Site, doc: OpenProject) {
  const source = doc.source.drawing
  const targets = site.profile.evidence.filter(e => e.source === source && e.markerHandles?.length)
  if (!targets.length) return
  const index = distinct(inventory(site, doc), r => r.handle, "设备句柄")
  const counts = new Map<string, number>()
  for (const target of targets) for (const id of target.markerHandles ?? []) counts.set(id, (counts.get(id) ?? 0) + 1)
  return (row: BillRow, links: Link[], found: Map<string, Map<string, Entity>>) => {
    let linked = 0, missing = 0, blocked = 0, quantity = 0
    const relevant = links.filter(e => e.source === source)
    if (!relevant.some(e => e.markerHandles)) return
    for (const e of relevant) {
      for (const [i, path] of e.paths.entries()) {
        const id = e.markerHandles?.[i]
        const label = id ? index.get(id) : undefined
        if (!label?.marked) {
          missing++
          continue
        }
        const other = e.counterpart && index.get(e.counterpart.handle)
        const entity = found.get(e.source)?.get(path)
        if (!label.includeInSummary || label.area !== (e.area ?? e.sheet) || counts.get(label.handle) !== 1 ||
          label.symbol && (!entity || e.block !== entity.block || !matchesSymbol(label, entity, doc.source, site.get(e.source))) ||
          label.name !== (e.markerName ?? row.name) || label.specification !== (e.specification ?? label.text) ||
          label.unit !== row.unit || Number(label.quantity) !== e.each * e.multiplier ||
          e.counterpart && (!other || other.area !== e.counterpart.area || other.text !== label.text ||
            other.marked && other.includeInSummary !== false)) {
          blocked++
          continue
        }
        linked++
        quantity += Number(label.quantity)
      }
    }
    const state = !missing && !blocked && quantity === row.quantity ? "matched" : "incomplete"
    return { state, linked, missing, blocked, quantity }
  }
}

export function audit(site: Site, args: Filter & { details?: boolean; offset?: number; limit?: number }, doc?: OpenProject) {
  const compare = doc && equipment(site, doc)
  const bill = checkedBill(site, args)
  const { found, evidence, drawings } = loadEvidence(site, new Set(bill.rows.map(r => r.code)))
  const rows = bill.rows.map(row => {
    const { quantity, positions, results } = verifyLinks(evidence.filter(e => e.code === row.code), found)
    const schedules = new Set(results.flatMap(r => r.schedule === undefined ? [] : [r.schedule]))
    if (schedules.size > 1) throw new Error(row.code + " 登记了互相矛盾的设备表数量")
    const schedule = schedules.values().next().value
    const scheduleDelta = schedule !== undefined && quantity !== null ? quantity - schedule : undefined
    const delta = quantity === null ? null : quantity - row.quantity
    return { code: row.code, trade: row.trade, name: row.name, unit: row.unit,
      model: compare?.(row, results, found), draft: row.quantity, calculated: quantity, positions, delta, schedule, scheduleDelta, flags: row.flags,
      status: delta === null ? "unverified" : delta === 0 ? "matched" : "different",
      evidence: args.details ? results : undefined }
  })
  const slice = paginate(rows, args)
  return { bill: { sha256: bill.sha256 }, drawings, summary: { checked: rows.length,
    linkedCodes: rows.filter(row => row.model?.state === "matched").length,
    incompleteCodes: rows.filter(row => row.model?.state === "incomplete").length,
    scheduleDifferences: rows.filter(r => r.scheduleDelta).length,
    scheduleDifferenceCodes: rows.filter(r => r.scheduleDelta).map(r => r.code),
    matched: rows.filter(r => r.status === "matched").length,
    different: rows.filter(r => r.status === "different").length,
    unverified: rows.filter(r => r.status === "unverified").length, flagged: bill.flagged },
    rows: slice.items, nextOffset: slice.nextOffset }
}

export function auditOperations(site: Site) {
  return {
    audit_quantities: operation(z.strictObject({ ...selection, ...reference, source: key.optional(), ...page, details: z.boolean().optional() }),
      "按原图放置路径和楼层倍数复算清单。提供 source 时逐点核对指定工程版本的已关联项目。", args => {
        if (!args.source && (args.revision || args.expectedSha256)) throw new Error("请选择工程来源")
        const doc = args.source ? site.project({ ...args, source: args.source }) : undefined
        return { ...audit(site, args, doc), projectSha256: doc?.sha256 }
      }),
    evidence_index: operation(z.strictObject({ ...reference, source: key.optional(), code, trade: key.optional(), ...page }),
      "按清单编码追溯原图位置、楼层倍数、定额和可选的工程计数行。", args => {
        const filter = { trade: args.trade, codes: [args.code] }
        const row = checkedBill(site, filter).rows[0]
        const result = audit(site, { ...filter, details: true })
        const doc = args.source ? site.project({ ...args, source: args.source }) : undefined
        if (!doc && (args.revision || args.expectedSha256)) throw new Error("请选择工程来源")
        const labels = doc ? inventory(site, doc) : []
        const rule = row.quota ? requireValue(site.profile.rates.find(r => r.id === row.quota), "没有对应的定额") : undefined
        const { evidence, ...summary } = result.rows[0]
        const positions = (evidence ?? []).flatMap(e => e.positions.map(p => {
          const found = doc?.source.drawing === e.source && labels.find(l => l.handle === (p.marker ?? p.path))
          return { ...p, sheet: e.sheet, source: e.source, multiplier: e.multiplier, each: e.each, note: e.note,
            method: e.method, support: e.support, equipment: found || undefined }
        }))
        return { row, summary, drawings: result.drawings, projectSha256: doc?.sha256, rate: rule,
          estimate: rule ? price(rule, row.quantity, row.unit) : undefined, ...paginate(positions, args) }
      }),
  }
}
