import type { ProjectChanges } from "../../contracts/projects.js"
import { ensure, ints, join, text } from "./codec.js"
import type { Graphic } from "./drawing.js"
import type { ventilation } from "./ducts.js"
import type { Layout } from "./model.js"
import { draftRows, identifier, nextShapeKey, revisePipes, view } from "./pipes.js"
import type { RowDraft } from "./pipes.js"
import { record, revisePoint } from "./records.js"

export function structuralChanges(layout: Layout, changes: ProjectChanges) {
  const lines = new Map(layout.lines.map(p => [p.id, p]))
  const existingIds = new Set(layout.drawing.graphics.map(p => p.id))
  const added = new Set<string>()
  const kinds = new Set<string>()
  for (const line of changes.add ?? []) {
    const id = identifier(layout, line.id)
    ensure(!existingIds.has(id) && !added.has(id), "已有同编号图元，若需要改动请使用 replace")
    added.add(id)
    kinds.add(line.kind)
  }
  for (const item of changes.replace ?? []) {
    const old = lines.get(item.id)
    ensure(old && old.kind === item.kind, "替换管段必须使用原有图形编号和管线类型")
    kinds.add(item.kind)
  }
  for (const id of changes.remove ?? []) {
    const old = lines.get(id)
    ensure(old, "找不到需要移除的管段")
    kinds.add(old.kind)
  }
  ensure(!kinds.size || layout.canRebuild, "原工程图元编号有重排，暂不支持调整图形")
  return kinds
}

function ordered(layout: Layout, drafts: RowDraft[]) {
  const index = new Map<string, Graphic>()
  for (const draft of drafts) {
    for (const line of draft.paths) {
      ensure(!index.has(line.id), "图形编号冲突")
      index.set(line.id, line)
    }
  }
  const current = layout.drawing.graphics.flatMap(g => {
    const next = index.get(g.id)
    if (!next) return []
    index.delete(g.id)
    return [next]
  })
  const newPaths = [...index.values()]
  for (const path of newPaths) {
    if (path.kind !== "duct") current.push(path)
    else {
      const last = current.findLastIndex(g => g.system === path.system)
      ensure(last >= 0, "新增风管需要同分区的已建系统")
      current.splice(last + 1, 0, path)
    }
  }
  ensure(current.length <= 6000, "图元过多，无法在该表中继续建模")
  return current
}

export function assemble(layout: Layout, drafts: RowDraft[]) {
  const { drawing } = layout
  const data = drawing.data
  const paths = ordered(layout, drafts)
  const shapes: Buffer[] = [], links: Buffer[] = [], records: Buffer[] = []
  const lookup = new Map<string, number>(), parents = new Set<string>(), systems = new Set<string>()
  const ids = new Set<string>()
  const selected = layout.selection
  let current = ""
  for (const [index, draft] of drafts.entries()) {
    const parent = draft.parent
    if (parent && parent.id !== current) {
      ensure(!parents.has(parent.id), "同一区域父项的记录不连续")
      parents.add(parent.id)
    }
    current = parent?.id ?? ""
    const num = layout.canRebuild ? index + 1 : draft.existing?.record.number
    ensure(num && !ids.has(draft.fields.UniqueID), "计算项编号无效或重复")
    ids.add(draft.fields.UniqueID)
    for (const graphic of draft.paths) lookup.set(graphic.id, num)
  }
  const serials = new Map<string, number>()
  for (const [index, path] of paths.entries()) {
    const number = lookup.get(path.id)
    ensure(number && !serials.has(path.id), "管段缺少唯一计算项")
    if (path.system && !systems.has(path.system)) {
      const entry = drawing.systems.get(path.system)
      ensure(entry, "通风系统标记缺失")
      shapes.push(entry.header)
      systems.add(path.system)
    }
    shapes.push(path.shape)
    const updated = Buffer.from(path.link)
    updated.writeInt32LE(index + 1, 4)
    updated.writeInt32LE(number, 18)
    serials.set(path.id, index + 1)
    links.push(updated)
  }
  ensure(systems.size === drawing.systems.size, "不能移除整个已建通风系统")
  current = ""
  for (const [index, draft] of drafts.entries()) {
    const parent = draft.parent
    if (parent && parent.id !== current) records.push(parent.raw)
    current = parent?.id ?? ""
    const indices = draft.paths.map(p => {
      const serial = serials.get(p.id)
      ensure(serial, "计算项缺少图元")
      return serial
    }).sort((a, b) => a - b)
    const number = lookup.get(draft.paths[0].id)
    ensure(number, "无法匹配工程行")
    const updated = record({ number, ordinal: index + 1, row: draft.fields,
      depth: parent ? 2 : 1, indices, kind: draft.paths[0].kind, view: view(draft),
      included: draft.included, system: draft.system, grade: draft.grade, single: draft.single })
    if (!draft.changed && draft.existing && draft.existing.record.ordinal === index + 1 &&
      draft.existing.record.indices.join() === indices.join()) {
      ensure(updated.equals(draft.existing.original), "未修改的计算项发生变化")
    }
    records.push(updated)
  }
  ensure(records.length === drafts.length + parents.size, "区域父项数量异常")
  const focus = !selected || ids.has(selected) || parents.has(selected) ? selected : drafts.at(-1)?.fields.UniqueID
  return join(data.subarray(0, drawing.shapes - 4), ints(shapes.length), ...shapes,
    data.subarray(drawing.view, drawing.links - 4), ints(links.length), ...links,
    data.subarray(drawing.linkEnd, drawing.records - 4), ints(records.length), ...records, text(focus), data.subarray(-11))
}

export function rebuild(layout: Layout, changes: ProjectChanges, ventilationModel?: ReturnType<typeof ventilation>) {
  const kinds = structuralChanges(layout, changes)
  const allocate = nextShapeKey(layout)
  const rows = draftRows(layout)
  for (const change of changes.updateRows ?? []) {
    const draft = rows.find(r => r.existing?.item.rowId === change.rowId)
    ensure(draft && draft.paths[0].kind === "point", "只能直接修改已匹配的计数点")
    const result = revisePoint(draft.fields, draft.included ?? true, change)
    draft.fields = result.row
    draft.included = result.included
    draft.changed = true
  }
  ensure(!kinds.has("duct"), "原生风管请用 resizeDucts 调整已有截面")
  ensure(!changes.resizeDucts || ventilationModel, "缺少逐段核对的风管和可选截面")
  const document = changes.resizeDucts ? ventilationModel?.revise(rows, changes.resizeDucts) : undefined
  if (kinds.has("pipe")) revisePipes(layout, rows, changes, allocate)
  const kept = rows.filter(r => r.paths.length > 0)
  return { document, content: assemble(layout, kept), fields: kept.map(r => r.fields) }
}
