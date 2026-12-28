import type { Calibration } from "../../contracts/ports.js"
import type { ProjectChanges } from "../../contracts/projects.js"
import type { Archive } from "./archive.js"
import { embedded, pairClips } from "./background.js"
import { ensure, mib, newId } from "./codec.js"
import type { Drawing, Graphic } from "./drawing.js"
import { ductPath } from "./duct-path.js"
import type { WindLine } from "./graph-writer.js"
import { calculate } from "./model.js"
import type { Layout, LinkedRow } from "./model.js"
import { checkOverlaps, draftRows, identifier, nextShapeKey, revisePipes } from "./pipes.js"
import type { RowDraft } from "./pipes.js"
import { documentStream } from "./quantities.js"
import { assemble, structuralChanges } from "./rebuild.js"
import { ventilationDocument } from "./ventilation-document.js"

interface Input { archive: Archive; layout: Layout }
type DrawingSystem = ReturnType<typeof ventilationDocument>["templates"][number]

function matching(base: Input, other: Input) {
  const a = base.layout, b = other.layout
  ensure(a.table.id === b.table.id && a.table.document === b.table.document &&
    a.table.title === b.table.title && a.canRebuild && b.canRebuild, "风管标定需要同一工程和图纸表")
  ensure(a.drawing.backgroundName === b.drawing.backgroundName &&
    embedded(base.archive, a.drawing.backgroundName).equals(embedded(other.archive, b.drawing.backgroundName)) &&
    JSON.stringify(a.drawing.areas) === JSON.stringify(b.drawing.areas) &&
    a.drawing.data.subarray(0, a.drawing.shapes - 4).equals(b.drawing.data.subarray(0, b.drawing.shapes - 4)),
  "标定样本的底图、分区或导入参数不同")
}

export function inferClips(baseline: Input, template: Input, model = ventilationDocument(template.archive, template.layout)) {
  matching(baseline, template)
  ensure(!baseline.layout.drawing.systems.size, "标定底本仍含有通风系统")
  const boards = model.templates.map(board => {
    const paths = template.layout.drawing.graphics.filter(path => path.system === board.id)
    const handles = paths.map(path => {
      const handle = board.handle(path.id)
      ensure(handle && /^[0-9a-f]{1,16}$/i.test(handle), "缺少可核对的原图中心线句柄")
      return handle
    })
    return { name: board.name, handles: [...new Set(handles)] }
  })
  return pairClips(baseline.archive, template.archive, boards)
}

function groupFor(template: Layout, system: DrawingSystem, paths: Graphic[], current: Layout) {
  const entries = template.rows.filter(row => row.record.system === system.id)
  const header = entries[0]
  ensure(header && entries.every(r => r.parent?.id === header.parent?.id), "通风系统的区域归属不唯一")
  const buckets = new Map<string, Graphic[]>()
  for (const g of paths) {
    ensure(g.size && g.included, "标定建模仅支持已计量的矩形净段")
    const spec = g.size.join("×")
    const bucket = buckets.get(spec) ?? []
    bucket.push(g)
    buckets.set(spec, bucket)
  }
  checkOverlaps(paths)
  const output: RowDraft[] = []
  for (const [spec, graphics] of buckets) {
    const source = matchingRow(template, system, spec)
    const previous = current.rows.find(r => r.record.system === system.id && r.item.specification === spec)
    const q = calculate(graphics, system.repeat)
    const sameSystem = source.record.system === system.id
    const id = previous?.item.rowId ?? (sameSystem ? source.item.rowId : newId(system.id, "section/" + spec))
    const row = previous ?? source
    ensure(row.record.included && row.record.grade === source.record.grade &&
      row.item.material === source.item.material && row.item.name === source.item.name, "原管线行和标定样本的计量参数不一致")
    output.push({ fields: { ...row.record.row, UniqueID: id, Qy: system.name, Gcl: q.amount, Jss: q.expression },
      parent: header.parent, system: system.id, grade: source.record.grade, single: q.single,
      included: true, paths: graphics, changed: true })
  }
  return output
}

function matchingRow(template: Layout, system: DrawingSystem, spec: string): LinkedRow {
  const matches = template.rows.filter(row => row.record.kind === "duct" && row.item.specification === spec)
  const local = matches.filter(row => row.record.system === system.id)
  const group = local.length ? local : matches
  const sample = group[0]
  ensure(sample && local.length <= 1 && group.every(r => r.record.grade === sample.record.grade &&
    r.item.material === sample.item.material && r.item.name === sample.item.name && r.record.included),
  "请在同工程样本中补齐可唯一核对的通风截面、材质和板厚")
  return sample
}

export function calibrated(current: Input, baseline: Input, template: Input, changes: ProjectChanges, reference: Calibration) {
  const { archive, layout } = current
  const kinds = structuralChanges(layout, changes)
  ensure(kinds.size && !changes.updateRows && !changes.resizeDucts, "请独立预演通风与水管建模")
  matching(current, baseline)
  matching(current, template)
  ensure(!baseline.layout.drawing.systems.size, "标定底本仍有风管系统")
  if (!kinds.has("duct")) {
    const rows = draftRows(layout)
    revisePipes(layout, rows, changes, nextShapeKey(layout), template.layout)
    const kept = rows.filter(row => row.paths.length)
    return { content: assemble(layout, kept), fields: kept.map(r => r.fields), document: undefined, clips: undefined }
  }
  const clean = baseline.archive.read(documentStream, 64 * mib)
  const model = ventilationDocument(template.archive, template.layout)
  const prior = layout.drawing.systems.size ? ventilationDocument(archive, layout) : undefined
  ensure(prior ? prior.outside.equals(model.outside) : clean.equals(archive.read(documentStream, 64 * mib)),
    "当前工程的楼层或文档属性与标定版本不同")
  const clips = new Map(reference.clips.map(c => [c.area, c.stream]))
  const actual = inferClips(baseline, template, model)
  ensure(clips.size === actual.length && actual.every(item => clips.get(item.area) === item.stream),
    "分区底图清单与样本不一致")
  const currentSystems = new Map(prior?.templates.map(t => [t.id, t]))
  for (const old of currentSystems.values()) {
    const board = model.templates.find(t => t.id === old.id)
    ensure(board && old.name === board.name && old.height === board.height && old.repeat === board.repeat,
      "原有通风系统不在标定样本内或层高、倍数已变化")
  }

  const allocate = nextShapeKey(layout)
  const retained = draftRows(layout).filter(row => row.paths[0].kind !== "duct")
  if (kinds.has("pipe")) revisePipes(layout, retained, changes, allocate, template.layout)
  const points = retained.filter(r => r.paths[0]?.kind === "point")
  const pipes = retained.filter(r => r.paths[0]?.kind === "pipe")
  const oldPaths = new Map(layout.drawing.graphics.filter(p => p.kind === "duct").map(p => [p.id, p]))
  const registeredPaths = new Map(template.layout.drawing.graphics.filter(p => p.kind === "duct").map(p => [p.id, p]))
  const updates = [...changes.add ?? [], ...changes.replace ?? []].filter(s => s.kind === "duct")
  const removed = new Set(changes.remove ?? [])
  const chosen = new Map<string, WindLine[]>()
  const systems: Drawing["systems"] = new Map()
  const states = new Map<string, boolean>()
  const rows: RowDraft[] = [...points]
  const next = new Map(updates.map(s => [identifier(layout, s.id), s]))
  ensure(next.size === updates.length, "同一风管被多次指定")
  const paths: Graphic[] = points.flatMap(row => row.paths)
  for (const board of model.templates) {
    const system = template.layout.drawing.systems.get(board.id)
    const stream = clips.get(board.name)
    const registered = currentSystems.get(board.id)
    ensure(stream && system && archive.names().includes(stream) === !!registered, "当前工程的风管分区或底图登记有误")
    const lines: WindLine[] = []
    for (const path of oldPaths.values()) {
      if (path.system !== board.id || removed.has(path.id) || next.has(path.id)) continue
      const handle = registered?.handle(path.id)
      ensure(handle && path.included && Number(path.height) === board.height, "未能核对既有风管的图元、计量状态或高度")
      lines.push({ path, handle })
    }
    for (const [id, line] of next) {
      if (line.sheet !== board.name) continue
      const existing = oldPaths.get(id)
      ensure(line.size && (line.repeat ?? 1) === board.repeat, "请核对风管截面和楼层倍数")
      const origin = matchingRow(template.layout, board, line.size.join("×"))
      ensure(line.group === origin.item.name && (!existing || existing.system === board.id),
        "风管名称或系统与原生计量行不一致")
      const handle = reference.handles.get(line.id) ?? registered?.handle(id) ?? board.handle(id)
      ensure(handle, "标定管段需要原图中心线句柄")
      const sample = origin.paths.find(p => p.included)
      ensure(sample, "标定样本缺少计量净段")
      const original = existing ?? registeredPaths.get(id)
      if (original && board.handle(id)) ensure(board.handle(id) === handle, "图元编号与登记的风管句柄不一致")
      const path = ductPath(layout, sample, line, existing?.key ?? allocate(), board.id, board.height, original)
      lines.push({ path, handle })
      next.delete(id)
    }
    states.set(stream, lines.length > 0)
    if (!lines.length) continue
    const rank = new Map(template.layout.drawing.graphics.map((g, i) => [g.id, i]))
    lines.sort((a, b) => (rank.get(a.path.id) ?? Infinity) - (rank.get(b.path.id) ?? Infinity))
    const graphics = lines.map(line => line.path)
    paths.push(...graphics)
    systems.set(board.id, system)
    chosen.set(board.id, lines)
    rows.push(...groupFor(template.layout, board, graphics, layout))
  }
  ensure(!next.size, "有管段未匹配到标定样本的楼层")
  rows.push(...pipes)
  paths.push(...pipes.flatMap(row => row.paths))
  const drawing = { ...layout.drawing, graphics: paths, systems }
  const content = assemble({ ...layout, drawing }, rows)
  const document = chosen.size ? model.write(chosen) : clean
  return { content, document, fields: rows.map(row => row.fields), clips: { source: template.archive, states } }
}
