import type { Point, Segment } from "../../contracts/model.js"
import type { ProjectChanges } from "../../contracts/projects.js"
import { assertDistinct, geometryOf } from "../../domain/geometry.js"
import { encode, ensure, floats, guid, ints, join, newId, text, u16 } from "./codec.js"
import type { Graphic } from "./drawing.js"
import { within } from "./drawing.js"
import type { Layout, LinkedRow, Parent } from "./model.js"
import { calculate } from "./model.js"
import type { Fields } from "./quantities.js"
import { areaHeader, multiplier, quantityText, viewFor } from "./records.js"

const zero = Buffer.alloc

function pipeShape(id: string, key: number, from: Point, to: Point) {
  const color = join(u16(0xff00), u16(0xff00))
  const tail = zero(167)
  tail[32] = 1
  text("默认高度").copy(tail, 45)
  return join(u16(0x40da), ints(1046, key, 0, 0), text(id), zero(6), text("_Ps_AzGclModel_"),
    color, zero(10), u16(0x3e81), ints(1011), zero(22), color, floats(20), u16(0), floats(...from, ...to), tail)
}

function pipeLink(id: string, from: Point, to: Point, cents: number) {
  const head = zero(176)
  head.writeInt32LE(1006)
  head[24] = 3
  floats(...from, ...to).copy(head, 25)
  head[103] = 1
  head[105] = 13
  text(id).copy(head, 119)
  head.writeInt32LE(1008, 162)
  head[170] = 1
  const length = text(quantityText(cents))
  return join(head, length, length, zero(12), text("2"), zero(35), ints(1000), zero(28))
}

export function validateZone(layout: Layout, s: Segment) {
  const area = layout.drawing.areas.find(a => a.name === s.sheet)
  ensure(area && within(area, s.from) && within(area, s.to), "请按工程分区输入净段两端的毫米坐标")
  ensure(!s.cuts?.length, "写入工程时请给出扣长后的实际净段端点")
  ensure(encode(s.group).length <= 64 && encode(s.sheet).length <= 240, "名称超过工程格式长度限制")
}

export function lineId(table: string, label: string) {
  return /^\{[a-f0-9-]{36}\}$/i.test(label) ? guid(label) : newId(table, "line/" + label)
}
export function identifier(layout: Layout, label: string) {
  return lineId(layout.table.id, label)
}

export function pipeGraphic(layout: Layout, s: Segment, id: string, key: number): Graphic {
  validateZone(layout, s)
  ensure(s.kind === "pipe" && !s.size && s.diameter && !s.center && s.sweep === undefined,
    "长度项只接收给定公称直径的水平直段")
  const { from, to } = s
  const length = geometryOf(s).length
  const cents = Math.round(Math.round(length * 1e6) / 1e7)
  ensure(cents > 0, "该管段取至厘米后为零")
  return { id, key, from, to, length, cents, serial: 0, row: 0, kind: "pipe", included: true,
    shape: pipeShape(id, key, from, to), link: pipeLink(id, from, to, cents) }
}

export function nextShapeKey(layout: Layout) {
  const used = new Set(layout.drawing.graphics.map(g => g.key))
  let candidate = 0x21000000
  return () => {
    while (used.has(candidate)) candidate += 16
    used.add(candidate)
    return candidate
  }
}

export function checkOverlaps(paths: Graphic[]) {
  ensure(paths.length <= 2500, "单个分区管段过多，请拆分图纸")
  assertDistinct(paths.map(g => {
    const input: Segment = { id: g.id, sheet: "", group: "", kind: "pipe", from: g.from, to: g.to,
      center: g.center, sweep: g.sweep }
    return { id: g.id, p: geometryOf(input) }
  }))
}

export interface RowDraft {
  fields: Fields
  paths: Graphic[]
  parent?: Parent
  existing?: LinkedRow
  single?: string
  changed?: boolean
  included?: boolean
  grade?: string
  system?: string
}

export function draftRows(layout: Layout): RowDraft[] {
  return layout.rows.map(existing => ({
    existing, parent: existing.parent, fields: existing.record.row, paths: [...existing.paths],
    included: existing.record.included, grade: existing.record.grade, system: existing.record.system,
    single: existing.record.single,
  }))
}

function groupKey(row: Fields) {
  return JSON.stringify([row.Qy, row.Xmmc, row.Gg])
}

export function revisePipes(layout: Layout, rows: RowDraft[], changes: ProjectChanges, allocate: () => number, template?: Layout) {
  const removed = new Set(changes.remove ?? [])
  const edited = new Set((changes.replace ?? []).map(s => s.id))
  const affected = new Set<string>()
  const groups = new Map<string, RowDraft>()
  for (const row of rows) {
    if (row.paths[0].kind !== "pipe") continue
    const key = groupKey(row.fields)
    ensure(!groups.has(key), "同一区域有多行相同名称和规格的管道，无法唯一分配新管段")
    groups.set(key, row)
    const keep = row.paths.filter(g => !edited.has(g.id) && !removed.has(g.id))
    if (keep.length === row.paths.length) continue
    ensure(row.parent?.standard, "此管线没有独立的区域父项，暂不支持重组")
    row.paths = keep
    row.changed = true
    affected.add(row.fields.Qy)
  }
  for (const s of [...changes.replace ?? [], ...changes.add ?? []]) {
    if (s.kind !== "pipe") continue
    const id = identifier(layout, s.id)
    const old = layout.drawing.graphics.find(p => p.id === id)
    const path = pipeGraphic(layout, s, id, old?.key ?? allocate())
    const repeat = s.repeat ?? 1
    const spec = "DN" + String(s.diameter)
    const key = groupKey({ Qy: s.sheet, Xmmc: s.group, Gg: spec })
    let target = groups.get(key)
    if (!target) {
      const index = rows.findIndex(r => r.fields.Qy === s.sheet && r.paths[0]?.kind === "pipe" && r.parent?.standard)
      const parentId = newId(layout.table.id, "area/" + s.sheet)
      const raw = areaHeader(s.sheet, parentId)
      const parent = index < 0 ? { id: parentId, name: s.sheet, raw, size: raw.length, standard: true }
        : rows[index].parent
      const templates = template?.rows.filter(r => r.record.kind === "pipe" && groupKey(r.record.row) === key) ?? []
      ensure(templates.length <= 1, "标定工程有重复的管道分组")
      const source = templates[0]
      if (source) ensure(multiplier(source.record.row.Jss) === repeat && source.record.included, "风管标定工程的管道倍数或汇总条件不符")
      const fields = { UniqueID: source?.item.rowId ?? newId(layout.table.id, "length/" + key), Xmmc: s.group, Flm: s.group,
        Gg: spec, Dw: "m", Gcl: "0", Jss: repeat > 1 ? "(0)*" + repeat + "[倍数]" : "0", Qy: s.sheet }
      target = { parent, fields, paths: [], changed: true }
      groups.set(key, target)
      if (index < 0) rows.push(target)
      else rows.splice(rows.findLastIndex(r => r.parent === parent) + 1, 0, target)
    }
    ensure(target.parent?.standard && multiplier(target.fields.Jss) === repeat,
      "相同分区和规格的已有行缺少区域父项或楼层倍数不一致")
    const previous = target.existing?.paths.findIndex(g => g.id === id) ?? -1
    if (previous >= 0) target.paths.splice(previous, 0, path)
    else target.paths.push(path)
    target.changed = true
    affected.add(s.sheet)
  }
  for (const row of groups.values()) {
    if (!row.paths.length || !row.changed) continue
    const q = calculate(row.paths, multiplier(row.fields.Jss))
    row.fields = { ...row.fields, Gcl: q.amount, Jss: q.expression }
    row.single = q.single
  }
  for (const name of affected) {
    checkOverlaps([...groups.values()].filter(g => g.fields.Qy === name).flatMap(g => g.paths))
  }
}

export function view(row: RowDraft) {
  if (!row.existing && row.paths[0]?.kind === "point") return Buffer.alloc(24)
  if (row.existing && (!row.changed || row.existing.record.kind === "point")) return row.existing.record.view
  return viewFor(row.paths)
}
