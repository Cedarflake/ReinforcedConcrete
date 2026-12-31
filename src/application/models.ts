import { z } from "zod"

import { integer, text } from "../contracts/model.js"
import { fingerprint, operation, page } from "../contracts/operations.js"
import type { Quantity } from "../contracts/ports.js"
import { rowEdit } from "../contracts/projects.js"
import { code, key, placed, pointGroup, reference, versionId } from "../contracts/site.js"
import type { Entity, Marker, PointGroup, Reference, Source } from "../contracts/site.js"
import { projectDiff } from "../domain/project-diff.js"
import { verifyInputs } from "./bill.js"
import { publicSource, selected } from "./drawing-data.js"
import { paginate } from "./pagination.js"
import { distinct, requireValue } from "./site.js"
import type { OpenProject, Site } from "./site.js"

const lookup = { ...reference, ...page, area: text(256).optional() }
const labelFilter = { ...lookup, handle: placed.optional(), text: text(120).optional(), marked: z.boolean().optional() }
const selection = { ...reference, codes: z.array(code).min(1).max(100).optional(), details: z.boolean().optional() }

export function summary(rows: Quantity[]) {
  const groups = new Map<string, { name: string; area: string; specification: string; unit: string; quantity: number; rows: number }>()
  const included = rows.filter(row => row.includeInSummary === true)
  for (const { name, area, specification, unit, quantity } of included) {
    const id = JSON.stringify([name, area, specification, unit])
    const group = groups.get(id) ?? { name, area, specification, unit, quantity: 0, rows: 0 }
    group.rows++
    group.quantity = Number((group.quantity + Number(quantity)).toFixed(8))
    groups.set(id, group)
  }
  return { included: included.length, excluded: rows.filter(r => r.includeInSummary === false).length,
    unknown: rows.filter(r => r.includeInSummary === undefined).length, groups: [...groups.values()] }
}

export function matchesSymbol(label: Marker, entity: Entity, project: Source, drawing: Source) {
  const offset = project.offset
  return !!(label.symbol && label.anchor && offset && entity.path === label.handle &&
    entity.kind === "BlockReference" && entity.block === label.symbol.block && entity.layer === label.symbol.layer &&
    label.anchor.every((v, i) => Math.abs(v - offset[i] - entity.at[i] * drawing.mmPerUnit) <= 0.001))
}

export function inventory(site: Site, doc: OpenProject) {
  const marked = distinct(doc.model.rows.filter(r => r.handle), r => r.handle ?? "", "设备标记")
  const manual = distinct(doc.model.rows.filter(r => r.position && !r.handle), r => r.rowId, "手绘计数")
  const labels = site.ports.labels(doc.data, doc.source)
  distinct(labels, l => l.handle, "标注句柄")
  const items = labels.map(item => {
    const row = item.symbol?.binding === "center" ? manual.get(item.symbol.rowId) : marked.get(item.handle)
    if (row && row.area !== item.area) throw new Error("底图标注和计数分区不一致")
    if (item.symbol) {
      const occupied = doc.model.rows.filter(r => r.position &&
        Math.hypot(r.position[0] - item.position[0], r.position[1] - item.position[1]) <= 0.001)
      if (row ? occupied.length !== 1 || occupied[0] !== row : occupied.length)
        throw new Error("图块中心已有其他计数点或关联点位偏移 " + item.handle)
    }
    marked.delete(item.handle)
    return { ...item, marked: !!row, rowId: row?.rowId, rowNumber: row?.rowNumber, includeInSummary: row?.includeInSummary,
      name: row?.name, unit: row?.unit, multiplier: row?.multiplier, quantity: row?.quantity, specification: row?.specification,
      canMark: item.canMark && !row && doc.model.capabilities.readLines && (doc.adapter.id !== "iaz" || !doc.model.lines.length) }
  })
  for (const row of marked.values()) {
    if (!row.handle || !row.position) continue
    items.push({ text: row.specification, area: row.area, handle: row.handle, position: row.position,
      canMark: false, marked: true, rowId: row.rowId, rowNumber: row.rowNumber, includeInSummary: row.includeInSummary,
      name: row.name, unit: row.unit, multiplier: row.multiplier, quantity: row.quantity, specification: row.specification })
  }
  return items
}

export function revisionPreview(site: Site, doc: OpenProject, data: Uint8Array, intent: object) {
  const after = doc.adapter.read(data)
  const diff = projectDiff(doc.model, after)
  if (!diff.items.length) throw new Error("本次操作不会改变工程")
  if (doc.model.capabilities.readLines && !after.capabilities.readLines) throw new Error("副本图形未通过复核")
  const outputSha256 = site.digest(data)
  const planId = site.fingerprint({ source: doc.source.id, revision: doc.revision, input: doc.sha256, intent, outputSha256 })
  const meta = { source: publicSource(doc), sha256: doc.sha256, outputSha256, planId,
    rows: diff.rows, lines: diff.lines, totalRows: after.rows.length, roundTrip: { verified: true } }
  function apply(expectedPlanId: string | undefined) {
    if (planId !== expectedPlanId) throw new Error("计划编号或工程已变化，请重新预演")
    return site.save(doc, data)
  }
  return { meta, after, diff, apply }
}

function mark(site: Site, doc: OpenProject, groups: PointGroup[], verified = false) {
  const handles = groups.flatMap(g => g.handles)
  const paths = new Set(doc.source.blockPoints?.flatMap(rule => rule.paths))
  if (!verified && handles.some(h => paths.has(h))) throw new Error("图块计数须按清单编码预演并核对原图")
  const limit = verified && handles.every(h => paths.has(h)) ? 500 : 100
  if (!handles.length || handles.length > limit || handles.length !== new Set(handles).size)
    throw new Error("请指定 1 至 " + limit + " 个不重复的标注")
  if (doc.source.labelRules.some(rule => rule.markTexts || rule.verticalTexts)) {
    const source = requireValue(doc.source.drawing, "补点前请先核对关联原图")
    site.open({ source }, "drawing")
  }
  const output = site.ports.mark(doc.data, doc.source, groups)
  const preview = revisionPreview(site, doc, output, { action: "mark", groups })
  const { rows, lines } = preview.meta
  if (rows.added !== handles.length || rows.changed || rows.removed || lines.unchanged !== doc.model.lines.length)
    throw new Error("补点批次改变了其他工程行或管线")
  return preview
}

function autoMark(site: Site, args: Reference & { details?: boolean; codes?: string[] }, applyId?: string) {
  const doc = site.project(args)
  verifyInputs(site)
  const items = inventory(site, doc)
  const source = requireValue(doc.source.drawing, "请为工程配置图源")
  const drawing = site.open({ source }, "drawing")
  const evidence = site.profile.evidence.filter(r => r.source === source && (!args.codes || args.codes.includes(r.code)))
  const bills = distinct(site.profile.bill, row => row.code, "清单编码")
  const configured = evidence.filter(r => r.markerHandles)
  const symbols = new Set(doc.source.blockPoints?.flatMap(rule => rule.paths))
  const occurrences = new Map<string, number>()
  for (const link of site.profile.evidence) {
    if (link.source !== source) continue
    for (const path of link.markerHandles ?? []) {
      if (symbols.has(path)) occurrences.set(path, (occurrences.get(path) ?? 0) + 1)
    }
  }
  const symbolCodes = new Set(evidence.filter(e => [...e.paths, ...e.markerHandles ?? []].some(p => symbols.has(p))).map(e => e.code))
  const targets = args.codes ?? [...new Set((configured.length ? configured : evidence).map(r => r.code).filter(c => !symbolCodes.has(c)))]
  if (!targets.length && symbolCodes.size) throw new Error("图块计数须在 codes 中指定清单编码")
  if (!targets.length || new Set(targets).size !== targets.length) throw new Error("请指定不重复的清单编码或登记图元依据")
  const groups: PointGroup[] = []
  const required = evidence.filter(e => targets.includes(e.code)).flatMap(m => [...m.paths, ...m.support ?? [], ...m.markerHandles ?? []])
  const entities = required.length ? selected(site, drawing, required) : new Map<string, Entity>()
  const decisions = targets.map(code => {
    const bill = bills.get(code)
    const matches = evidence.filter(row => row.code === code)
    const proposed: PointGroup[] = []
    let present = 0, quantity = 0
    try {
      if (!bill || !matches.length) throw new Error("缺少清单或原图依据")
      const seen = new Set<string>()
      for (const link of matches) {
        if (link.markerHandles && link.markerHandles.length !== link.paths.length) throw new Error("计数标注和原图未逐项配对")
        for (const [i, path] of link.paths.entries()) {
          const entity = requireValue(entities.get(path), "找不到对应图元")
          const handle = link.markerHandles?.[i] ?? path
          if (link.each !== 1) throw new Error("组合数量需分开标记")
          if (seen.has(handle)) throw new Error("标注重复")
          seen.add(handle)
          const label = requireValue(items.find(row => row.handle === handle), "未匹配到可定位标注")
          const origin = entities.get(handle)
          const text = link.specification ?? origin?.text ?? entity.text
          if (symbols.has(path) && !label.symbol) throw new Error("登记的图块不能改用文字计数 " + path)
          if (label.symbol) {
            if (occurrences.get(handle) !== 1) throw new Error("图块未唯一对应清单位置 " + handle)
            if (!args.codes || link.markerHandles?.[i] !== path || link.block !== entity.block ||
              !matchesSymbol(label, entity, doc.source, drawing.source))
              throw new Error("图块路径、块名、图层或原图坐标不同 " + path)
          } else if (link.markerHandles && (!origin || origin.text !== text)) throw new Error("设备引线文字与登记规格不同")
          if (!label.symbol && doc.source.offset && label.anchor && origin) {
            const shift = doc.source.offset
            if (label.anchor.some((v, i) => Math.abs(v - shift[i] - origin.at[i] * drawing.source.mmPerUnit) > 0.001))
              throw new Error("底图与工程标注坐标未对齐")
          }
          if (link.counterpart) {
            const other = items.find(r => r.handle === link.counterpart?.handle)
            if (other?.area !== link.counterpart.area || other.text !== text || other.marked && other.includeInSummary)
              throw new Error("同一设备的另一平面标注冲突或已计量")
          }
          const name = link.markerName ?? bill.name
          if (!text || label.text !== text || label.area !== (link.area ?? link.sheet) ||
            link.block && link.block !== entity.block || link.text && entity.text !== link.text) throw new Error("原图与工程的分区或设备标注不同")
          quantity += link.multiplier
          if (label.marked) {
            if (!label.includeInSummary || label.multiplier !== link.multiplier || label.specification !== text ||
              label.unit !== bill.unit || label.name !== name) throw new Error("已有标记的规格、倍数、单位或汇总状态不同")
            present++
          } else {
            if (!label.canMark) throw new Error("标注只读")
            proposed.push({ area: label.area, handles: [handle], name, text, unit: bill.unit,
              category: link.category ?? bill.trade, multiplier: link.multiplier })
          }
        }
      }
      if (quantity !== bill.quantity) throw new Error("图上展开数量与清单不符")
      groups.push(...proposed)
      return { code, quantity, present, add: proposed.length, status: proposed.length ? "add" : "present" }
    } catch (error) {
      return { code, status: "blocked", reason: error instanceof Error ? error.message : "未通过定位核对" }
    }
  })
  if (!groups.length || targets.some(c => symbolCodes.has(c)) && decisions.some(d => d.status === "blocked")) {
    if (applyId) throw new Error("没有通过核对的新增点位")
    return { source: publicSource(doc), decisions, additions: 0, planId: null, saved: undefined }
  }
  const result = mark(site, doc, groups, true)
  const planId = site.fingerprint({ plan: result.meta.planId, drawing: drawing.sha256, decisions })
  if (applyId && applyId !== planId) throw new Error("补点计划已变化，请重新预演")
  if (applyId) site.confirm(drawing)
  return { ...result.meta, planId, additions: groups.length, decisions, groups: args.details ? groups : undefined,
    saved: applyId ? result.apply(result.meta.planId) : undefined }
}

export function modelOperations(site: Site) {
  function labels(args: z.output<typeof componentQuery>) {
    const doc = site.project(args)
    const all = inventory(site, doc)
    const rows = all.filter(item => (!args.area || item.area === args.area) && (!args.handle || item.handle === args.handle) &&
      (!args.text || item.text === args.text) && (args.marked === undefined || args.marked === item.marked) &&
      (args.included === undefined || args.included === item.includeInSummary) &&
      (args.canMark === undefined || args.canMark === item.canMark) && (args.includeReadOnly !== false || item.canMark || item.marked))
    const slice = paginate(rows, args)
    const counts = { marked: all.filter(r => r.marked).length, available: all.filter(r => r.canMark).length }
    return { source: publicSource(doc), sha256: doc.sha256, counts, labels: all.length, matched: rows.length, ...slice,
      result: { matched: rows.length, counts, ...slice } }
  }
  const componentQuery = z.strictObject({ ...labelFilter, includeReadOnly: z.boolean().optional(),
    included: z.boolean().optional(), canMark: z.boolean().optional() })
  return {
    query_quantities: operation(z.strictObject({ ...lookup, table: text(256).optional(), name: text(256).optional(),
      system: text(256).optional(), specification: text(256).optional(), contains: text(256).optional(),
      unit: text(64).optional(), rowId: text(480).optional(), includeInSummary: z.boolean().optional() }),
    "读取工程行、计算式和计量状态。按区域、规格、名称或汇总标记复查。", args => {
      const doc = site.project(args)
      const rows = doc.model.rows.filter(r => (["table", "area", "name", "system", "specification", "unit", "rowId",
        "includeInSummary"] as const).every(k => args[k] === undefined || args[k] === r[k]) &&
        (!args.contains || Object.values(r).some(v => typeof v === "string" && v.toLowerCase().includes(args.contains?.toLowerCase() ?? ""))))
      if (args.includeInSummary !== undefined && doc.model.rows.some(r => r.includeInSummary === undefined))
        throw new Error("该工程缺少可核对的汇总标记")
      const result = paginate(rows.map(r => ({ ...r, id: r.rowId })), args)
      return { source: publicSource(doc), sha256: doc.sha256, engine: doc.adapter.id, result: {
        ...result, totalRows: doc.model.rows.length, matched: rows.length, tables: doc.model.tables,
        summary: summary(rows), nativeStatus: doc.model.capabilities.notes } }
    }),
    project_capabilities: operation(z.strictObject(reference), "读取当前工程版本和可执行操作，区分共享明细与图形核验。", args => {
      const doc = site.project(args)
      return { source: publicSource(doc), sha256: doc.sha256, project: { title: doc.model.title,
        rows: doc.model.rows.length, lines: doc.model.lines.length, areas: doc.model.areas, tables: doc.model.tables },
        capabilities: doc.model.capabilities, summary: summary(doc.model.rows), profile: {
          calibrationRegistered: !!doc.source.calibration, drawing: doc.source.drawing,
          labelRules: doc.source.labelRules.length, blockPoints: doc.source.blockPoints?.flatMap(g => g.paths).length ?? 0,
          workByCopy: !!site.ports.workspace,
          routeCount: doc.source.routes.length || (doc.source.drawing ? site.get(doc.source.drawing).routes.length : 0),
        } }
    }),
    query_equipment_labels: operation(componentQuery, "查询底图标注、区域和可写状态。用 handle 对照工程点位。", labels),
    query_components: operation(componentQuery, "按标注与计数行的句柄关联筛选已标、未标及参加汇总的设备。", labels),
    edit_quantities: operation(z.strictObject({ ...reference, expectedSha256: fingerprint, changes: z.array(rowEdit).min(1).max(100),
      save: z.boolean().optional(), expectedPlanId: fingerprint.optional() }), "预演计数点修改。确认计划后用 save 和 expectedPlanId 另存。", args => {
      const doc = site.project(args)
      distinct(args.changes, r => r.rowId, "设备编号")
      const intent = { updateRows: args.changes }
      const { meta, diff, apply } = revisionPreview(site, doc, doc.adapter.revise(doc.data, intent), intent)
      if (diff.rows.changed !== args.changes.length) throw new Error("修改项中有未变化或失配的设备")
      return { ...meta, result: { changed: diff.rows.changed, items: diff.items }, saved: args.save ? apply(args.expectedPlanId) : undefined }
    }, true),
    mark_equipment: operation(z.strictObject({ ...reference, expectedSha256: fingerprint, groups: z.array(pointGroup).min(1).max(100),
      save: z.boolean().optional(), expectedPlanId: fingerprint.optional() }), "按核对过的底图句柄和分区补点。确认计划后另存副本。", args => {
      const target = mark(site, site.project(args), args.groups)
      return { ...target.meta, result: { added: target.meta.rows.added, items: target.diff.items },
        saved: args.save ? target.apply(args.expectedPlanId) : undefined }
    }, true),
    plan_model_changes: operation(z.strictObject(selection), "按清单编码、图纸位置和倍数预演补点。矩形图块需在 codes 中指定，所选项全部相符才生成计划。", a => autoMark(site, a)),
    apply_model_changes: operation(z.strictObject({ ...selection, expectedPlanId: fingerprint }),
      "复算已确认的补点计划，将通过核对的项目另存为工程副本。", a => autoMark(site, a, a.expectedPlanId), true),
    diff_project: operation(z.strictObject({ source: key, fromRevision: versionId.optional(), toRevision: versionId.optional(),
      fromSha256: fingerprint.optional(), toSha256: fingerprint.optional(), lines: z.boolean().optional(), ...page,
      lineOffset: integer(0, 200000).optional(), lineLimit: integer(1, 100).optional() }),
    "对比同一工程两个版本的记录，按稳定编号识别数量、规格和位置变化。", args => {
      const a = site.project({ source: args.source, revision: args.fromRevision, expectedSha256: args.fromSha256 })
      const b = site.project({ source: args.source, revision: args.toRevision, expectedSha256: args.toSha256 })
      const diff = projectDiff(a.model, b.model)
      const changes = diff.items.filter(c => c.type === "line")
      const lineDiff = paginate(changes, { offset: args.lineOffset, limit: args.lineLimit })
      const rows = paginate(diff.items.filter(c => c.type === "row"), args)
      return { before: a.sha256, after: b.sha256, counts: { ...diff.rows, modified: diff.rows.changed },
        ...rows, changes: rows.items, lines: args.lines ? { ...lineDiff, changes: lineDiff.items,
          compared: a.model.capabilities.readLines && b.model.capabilities.readLines, totals: diff.lines } : undefined }
    }),
    prepare_trial_copy: operation(z.strictObject({ ...reference, label: text(32).regex(/^[\p{L}\p{N}_-]+$/u).optional(),
      save: z.boolean().optional(), expectedPlanId: fingerprint.optional() }), "在指定目录另留可独立打开的工作副本，已有文件按内容核对。", args => {
      const doc = site.project(args)
      const label = args.label ?? doc.source.workingName ?? "working"
      if (!/^[\p{L}\p{N}_-]{1,90}$/u.test(label)) throw new Error("工作副本名称无效")
      const ext = doc.file.slice(doc.file.lastIndexOf("."))
      const planId = site.fingerprint({ operation: "trial", file: doc.file, label, sha256: doc.sha256 })
      if (args.save && args.expectedPlanId !== planId) throw new Error("请确认工作副本预演计划")
      if (args.save) site.confirm(doc)
      const saved = args.save ? site.publish(label, ext, doc.data) : undefined
      return { source: publicSource(doc), planId, sha256: doc.sha256, totalRows: doc.model.rows.length,
        state: !saved ? "preview" : saved.created ? "created" : "identical", saved }
    }, true),
  }
}
