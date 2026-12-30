import { z } from "zod"

import { text } from "../contracts/model.js"
import { fingerprint, operation, page } from "../contracts/operations.js"
import { key, listOfIds, reference } from "../contracts/site.js"
import type { EquipmentSchedule } from "../contracts/site.js"
import { checkPlacement, readScheduleRow, translated } from "../domain/schedule.js"
import type { Entities, SheetLocation } from "../domain/schedule.js"
import { checkedBill } from "./bill.js"
import { publicSource, selected } from "./drawing-data.js"
import { inventory } from "./models.js"
import { paginate } from "./pagination.js"
import { compareProjectReport } from "./reports.js"
import { distinct, requireValue } from "./site.js"
import type { OpenProject, Site } from "./site.js"

type Label = ReturnType<typeof inventory>[number]
type Group = ReturnType<typeof compareProjectReport>["comparisons"][number]

export function hasScheduleFields(report: ReturnType<typeof compareProjectReport>) {
  const fields = new Set<string>(report.comparedFields)
  return ["area", "name", "specification", "unit"].every(k => fields.has(k))
}

function allPositions(row: EquipmentSchedule) {
  return row.positions.flatMap(p => p.counterpart ? [p, p.counterpart] : [p])
}

function selectRows(site: Site, project: string, ids?: string[]) {
  const rows = site.profile.schedules?.filter(s => s.project === project) ?? []
  const index = distinct(rows, s => s.id, "设备表核对编号")
  distinct(rows, r => JSON.stringify([r.name, r.specification]), "同一工程设备名称及规格")
  distinct(rows, r => JSON.stringify([r.table.source, r.table.model]), "设备表型号格")
  distinct(rows, r => JSON.stringify([r.table.source, r.table.quantity]), "设备表数量格")
  distinct(rows.flatMap(allPositions), p => p.body, "跨图机体")
  distinct(rows.flatMap(allPositions), p => p.marker, "跨图设备标注")
  distinct(rows.flatMap(row => row.code ? [row.code] : []), code => code, "设备表清单编码")
  if (!ids) return rows
  distinct(ids, id => id, "指定的设备表核对编号")
  return ids.map(id => requireValue(index.get(id), "未登记设备表核对编号 " + id))
}

function readSheets(site: Site, plan: string, rows: EquipmentSchedule[]) {
  const paths = new Map<string, Set<string>>()
  function add(source: string, keys: string[]) {
    const list = paths.get(source) ?? new Set<string>()
    for (const path of keys) list.add(path)
    paths.set(source, list)
  }
  for (const row of rows) {
    const t = row.table
    add(t.source, [t.tag, t.model, t.unit, t.quantity, ...(t.parameters ?? []), ...(t.planRule ? [t.planRule.path] : [])])
    for (const p of allPositions(row)) add(plan, [p.tag, p.title, p.body, p.marker])
  }
  const sheets = new Map<string, Entities>()
  const drawings = []
  for (const [source, keys] of paths) {
    const doc = site.open({ source }, "drawing")
    sheets.set(source, selected(site, doc, [...keys]))
    drawings.push({ source, sha256: doc.sha256, paths: keys.size })
  }
  return { drawings, get: (source: string) => requireValue(sheets.get(source), "缺少登记图纸") }
}

function checkModel(doc: OpenProject, labels: Map<string, Label>, items: Entities, row: EquipmentSchedule, scale: number) {
  const issues: string[] = []
  const { name, specification, unit } = row
  const { offset } = doc.source
  const checkLabel = (p: SheetLocation) => {
    const label = labels.get(p.marker)
    const text = items.get(p.marker)
    if (!label || label.text !== specification || label.area !== p.area ||
      offset && (!text || !label.anchor || !translated(text.at, label.anchor, offset, scale)))
      issues.push(p.marker + " 工程标注、分区或坐标不符")
    return label
  }
  const positions = row.positions.map(p => {
    const { body } = checkPlacement(items, p, specification)
    const marker = checkLabel(p)
    if (!marker?.marked || !marker.includeInSummary || marker.name !== name ||
        marker.specification !== specification || marker.unit !== unit ||
        (marker.multiplier ?? 1) !== p.multiplier || Number(marker.quantity) !== p.multiplier)
      issues.push(p.marker + " 计数行、规格、单位、倍数或汇总状态不符")
    const pair = p.counterpart && checkLabel(p.counterpart)
    if (pair?.marked && pair.includeInSummary !== false) issues.push(pair.handle + " 另一平面应排除汇总")
    return { sheet: p.sheet, area: p.area, body: p.body, at: body.at, marker: p.marker, multiplier: p.multiplier,
      rowNumber: marker?.rowNumber, included: marker?.includeInSummary,
      counterpart: p.counterpart && { ...p.counterpart, rowNumber: pair?.rowNumber, included: pair?.includeInSummary } }
  })
  const ids = new Set(positions.map(p => p.marker))
  const counted = doc.model.rows.filter(r => r.name === name && r.specification === specification && r.includeInSummary !== false)
  if (counted.some(r => !r.handle || !ids.has(r.handle))) issues.push("另有未登记的同名同规格工程行参与计量")
  for (const r of counted) {
    const label = r.handle && labels.get(r.handle)
    if (label && (!r.position || !translated(label.position, r.position, [0, 0])))
      issues.push(label.handle + " 计数点与标注位置不符")
  }
  const quantity = counted.every(r => r.includeInSummary && r.quantity.trim() && Number.isSafeInteger(Number(r.quantity)))
    ? counted.reduce((n, r) => n + Number(r.quantity), 0) : null
  return { positions, issues, quantity }
}

export function checkSchedules(site: Site, doc: OpenProject, ids?: string[], reportGroups?: Group[]) {
  const rows = selectRows(site, doc.source.id, ids)
  if (!rows.length) return
  const codes = rows.flatMap(s => s.code ? [s.code] : [])
  const bill = codes.length ? checkedBill(site, { codes }).rows : []
  const plan = requireValue(doc.source.drawing, "请先关联工程平面图")
  const { drawings, get } = readSheets(site, plan, rows)
  const labels = distinct(inventory(site, doc), l => l.handle, "工程标注")
  const scale = site.get(plan).mmPerUnit
  const results = rows.map(row => {
    const { id, code, name, specification, table, unit } = row
    const schedule = readScheduleRow(get(table.source), row)
    const model = checkModel(doc, labels, get(plan), row, scale)
    const { positions, issues } = model
    const planned = positions.reduce((n, p) => n + p.multiplier, 0)
    const delta = schedule.quantity === null ? null : planned - schedule.quantity
    const basis = delta === null ? "reference" : delta === 0 ? "agree" : schedule.rule ? "plan" : "unresolved"
    if (basis === "unresolved") issues.push("图表数量不同，缺少已核对的平面取量说明")
    if (model.quantity !== planned) issues.push("模型与平面展开量不同")
    const draft = code ? bill.find(r => r.code === code) : undefined
    if (draft && (draft.unit !== unit || draft.quantity !== planned)) issues.push("清单单位或数量与平面不符")
    if (code) {
      const links = site.profile.evidence.filter(e => e.code === code)
      if (links.some(e => e.schedule !== undefined && e.schedule !== schedule.quantity))
        issues.push("清单底稿中的表量与原设备表不同")
      const endpoints = links.flatMap(e => e.paths.map((path, i) => ({ path, marker: e.markerHandles?.[i], e })))
      if (positions.length !== endpoints.length || positions.some(p => !endpoints.some(r =>
        r.path === p.body && r.marker === p.marker && r.e.source === plan && r.e.sheet === p.sheet &&
        r.e.multiplier === p.multiplier && r.e.each === 1 && (!r.e.area || r.e.area === p.area) &&
        (!r.e.specification || r.e.specification === specification) && (!r.e.markerName || r.e.markerName === name) &&
        (!r.e.counterpart || r.e.counterpart.handle === p.counterpart?.marker && r.e.counterpart.area === p.counterpart.area))))
        issues.push("清单与平面机体或标注未逐一对应")
    }
    const groups = reportGroups?.filter(g => g.name === name && g.specification === specification)
    if (groups) {
      const areas = new Map<string, number>()
      for (const p of positions) areas.set(p.area, (areas.get(p.area) ?? 0) + p.multiplier)
      const reported = new Map<string, number>()
      for (const g of groups) {
        if (g.unit === unit && g.status === "same" && g.report !== null)
          reported.set(g.area, (reported.get(g.area) ?? 0) + g.report)
      }
      if (reported.size !== areas.size || [...areas].some(([area, total]) => reported.get(area) !== total))
        issues.push("报表分区、规格或汇总量与平面不符")
    }
    return { id, code, name, specification, unit, schedule: { ...schedule, source: table.source,
      modelPath: table.model, quantityPath: table.quantity, unitPath: table.unit },
      planned, delta, basis, model: model.quantity, bill: draft?.quantity, positions,
      groups: groups?.map(g => ({ area: g.area, quantity: g.report, locations: g.locations })),
      issues, status: issues.length ? "needsReview" : "matched" }
  })
  return { drawings, results, summary: { checked: results.length, differences: results.filter(r => r.delta).length,
    byPlan: results.filter(r => r.basis === "plan" && !r.issues.length).length, needsReview: results.filter(r => r.issues.length).length,
    resolvedCodes: results.flatMap(r => r.code && !r.issues.length && r.basis === "plan" ? [r.code] : []) } }
}

export function scheduleOperations(site: Site) {
  const query = z.strictObject({ ...reference, ids: listOfIds.optional(), ...page, details: z.boolean().optional(),
    reportId: key.optional(), reportSha256: fingerprint.optional(), sheet: text(64).optional() })
  return {
    reconcile_schedule: operation(query, "核对设备表、平面机体、跨图重复、楼层倍数与工程计数，可按分区核对同版报表。", args => {
      const doc = site.project(args)
      if ((args.reportSha256 || args.sheet) && !args.reportId) throw new Error("请指定报表编号")
      const entry = args.reportId ? requireValue(site.reports.get(args.reportId), "未找到指定报表") : undefined
      if (entry && (!entry.projectSha256 || !entry.sha256)) throw new Error("报表缺少与工程配对的指纹")
      const report = entry && compareProjectReport(site, doc, entry, { all: true, sheet: args.sheet,
        limit: doc.model.rows.length + 1, reportSha256: args.reportSha256 })
      if (report && (report.agreement !== "matched" || !hasScheduleFields(report) || report.nextOffset !== null))
        throw new Error("请先核对同版报表的分区、名称、规格、单位和数量")
      const result = requireValue(checkSchedules(site, doc, args.ids, report?.comparisons), "请先在 schedules 登记设备表与平面机体")
      const slice = paginate(result.results, args)
      return { source: publicSource(doc), sha256: doc.sha256, drawings: result.drawings, summary: result.summary,
        report: report && { id: report.reportId, sha256: report.sha256 },
        ...slice, items: slice.items.map(row => ({ ...row, positions: args.details ? row.positions : undefined })) }
    }),
  }
}
