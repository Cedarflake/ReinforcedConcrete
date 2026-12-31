import { createHash } from "node:crypto"

import type { Point } from "../../contracts/model.js"
import type { BlockPoint, LabelRule, Marker, PointGroup } from "../../contracts/site.js"
import { Archive } from "./archive.js"
import { embedded } from "./background.js"
import { blockLabels } from "./block-points.js"
import { encode, ensure, field, floats, int, ints, join, point, real, replaceBlock, splice,
  text, u16, uuidAt, uuidBytes } from "./codec.js"
import { within } from "./drawing.js"
import type { Drawing, Graphic } from "./drawing.js"
import { iazAdapter, inspectNative } from "./index.js"
import { draftRows } from "./pipes.js"
import { mainStream, sharedTables, updateShared } from "./quantities.js"
import { assemble } from "./rebuild.js"
import { repeatFormula } from "./records.js"

interface Label extends Marker {
  width: number
  height: number
  layer: string
  cell: number
  style: string
  degrees: 0 | 90
  anchor: Point
}
const signature = join(u16(0x3e87), ints(1011), Buffer.alloc(5), Buffer.from([1]), Buffer.alloc(6))

function readLabel(raw: Buffer, start: number, drawing: Drawing, rules: LabelRule[] | undefined): Label | undefined {
  const [handle, a] = field(raw, start)
  if (!/^[0-9a-f]{1,16}$/i.test(handle) || int(raw, a) !== 0) return
  const [space, b] = field(raw, a + 4)
  if (space !== "*Model_Space") return
  const [layer, c] = field(raw, b)
  const candidates = rules?.filter(rule => rule.layer === layer)
  if (candidates && !candidates.length) return
  const [value, d] = field(raw, c + 14)
  if (value.length < 1 || value.length > 120 || value.trim() !== value) return
  const [x, y] = point(raw, d)
  const [vx, vy] = point(raw, d + 16)
  const height = real(raw, d + 32), cell = real(raw, d + 40)
  const [style] = field(raw, d + 48)
  const vertical = Math.abs(vx) < 1e-12 && vy === 1
  if (!vertical && (vx !== 1 || vy !== 0)) return
  const matches: LabelRule[] = candidates?.filter(rule => (!rule.style || rule.style === style) &&
    (!rule.height || height === rule.height) && (!rule.cell || Math.abs(rule.cell - cell) < 1e-7) &&
    (!rule.texts || rule.texts.includes(value))) ?? [{ layer, ratio: 0.67, canMark: false }]
  if (matches.length !== 1 || cell <= 0 || height <= 0) return
  const rule = matches[0]
  const axis = vertical ? y : x
  const width = axis + cell * rule.ratio * value.length - axis
  if (width <= 0) return
  const low: Point = [vertical ? x - height : x, y]
  const high: Point = [vertical ? x : x + width, y + (vertical ? width : height)]
  const areas = drawing.areas.filter(area => within(area, low) && within(area, high))
  if (areas.length !== 1) return
  const canMark = rule.canMark && (!rule.markTexts || rule.markTexts.includes(value)) &&
    (!vertical || rule.verticalTexts?.includes(value) === true)
  return { handle: handle.toUpperCase(), text: value, area: areas[0].name, width, height, layer, style, cell,
    degrees: vertical ? 90 : 0, anchor: [x, y], position: [vertical ? x - height / 2 : x + width / 2,
      vertical ? y + width / 2 : y + height / 2], canMark }
}

function scan(data: Buffer, drawing: Drawing, rules?: LabelRule[]) {
  if (rules && !rules.length) return []
  const result = new Map<string, Label>()
  let cursor = 0
  while (cursor < data.length) {
    const at = data.indexOf(signature, cursor)
    if (at < 0) break
    cursor = at + signature.length
    const row = readLabel(data, cursor, drawing, rules)
    if (!row) continue
    ensure(result.size < 100000 && !result.has(row.handle), "设备标注过多或有重复句柄")
    result.set(row.handle, row)
  }
  return [...result.values()]
}

export function discoverLabels(archive: Archive) {
  const { layout } = inspectNative(archive, sharedTables(archive))
  const data = embedded(archive, layout.drawing.backgroundName)
  return scan(data, layout.drawing).map(({ handle, anchor, text, layer, style, height, cell, degrees }) =>
    ({ handle, anchor, text, layer, style, height, cell, vertical: degrees !== 0 }))
}

function findLabels(archive: Archive, drawing: Drawing, table: string, rules: LabelRule[], blocks?: BlockPoint[]) {
  if (!rules.length && !blocks?.length) return []
  const data = embedded(archive, drawing.backgroundName)
  const labels: Marker[] = scan(data, drawing, rules)
  if (blocks?.length) {
    const points = blockLabels(data, drawing, blocks, path => markerId(table, "equipment", path))
    const names = new Set(labels.map(l => l.handle))
    for (const label of points) {
      ensure(!names.has(label.handle), "同一位置登记了文字和图块")
      labels.push(label)
    }
  }
  return labels
}

export function equipmentLabels(input: Uint8Array, rules: LabelRule[], blocks?: BlockPoint[]) {
  const archive = new Archive(input)
  const { layout, table } = inspectNative(archive, sharedTables(archive))
  const labels = findLabels(archive, layout.drawing, table.id, rules, blocks)
  for (const label of labels) label.canMark &&= layout.canRebuild
  return labels
}

function markerId(table: string, kind: string, handle: string) {
  const input = [table.slice(1, -1).toLowerCase(), kind, handle].join("/")
  const bytes = createHash("sha256").update(input, "ascii").digest()
  bytes[7] = (bytes[7] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 63) | 0x80
  return uuidAt(bytes, 0)
}

function graphic(label: Marker, id: string): Graphic {
  const key = int(uuidBytes(id), 0) & 0x3fffffff
  const xy = label.position
  const [x, y] = xy
  const shape = Buffer.alloc(602)
  const ink = u16(0xff)
  const color = join(ink, u16(0xff00))
  join(u16(0x40d9), ints(1046, key)).copy(shape)
  text(id).copy(shape, 18)
  text("_Ps_AzGclModel_").copy(shape, 65)
  color.copy(shape, 83)
  join(u16(0x3e8c), ints(1011)).copy(shape, 97)
  color.copy(shape, 125)
  ints(4).copy(shape, 139)
  for (const [i, [a, b]] of [[120, 120], [120, -120], [0, 120], [120, 0]].entries()) {
    const start = 143 + 74 * i
    join(u16(0x3e81), ints(1011)).copy(shape, start)
    color.copy(shape, start + 28)
    floats(x - a, y - b, x + a, y + b).copy(shape, start + 42)
  }
  floats(x, y).copy(shape, 439)
  floats(1, 1).copy(shape, 465)
  ints(1000).copy(shape, 481)
  ints(1).copy(shape, 535)
  text("默认高度").copy(shape, 548)
  const manual = label.symbol?.binding === "center"
  const source = manual ? undefined : label.handle
  const handle = text(source)
  const tail = 117 + handle.length + 41
  const link = Buffer.alloc(tail + 107)
  ints(1006).copy(link)
  link[24] = 11
  // The link stores the axis-aligned extents, while the cross stays upright.
  const vertical = label.degrees === 90
  ensure(label.width && label.height, "计数对象缺少边界")
  floats(x, y, x, y, manual ? 0 : vertical ? label.width : label.height).copy(link, 25)
  floats(manual ? 0 : vertical ? label.height : label.width).copy(link, 77)
  link[103] = 1
  link[105] = 13
  join(handle, text(id)).copy(link, 117)
  ints(1008).copy(link, tail + 2)
  for (const delta of [16, 20, 46]) text("1").copy(link, tail + delta)
  ints(1000).copy(link, tail + 75)
  return { kind: "point", handle: source, key, id, serial: 0, row: 0, from: xy, to: xy,
    shape, link, included: true, length: 0, cents: 0 }
}

export function markEquipment(input: Uint8Array, rules: LabelRule[], groups: PointGroup[], blocks?: BlockPoint[]) {
  const archive = new Archive(input)
  const { layout, table, block, main } = inspectNative(archive, sharedTables(archive))
  ensure(layout.canRebuild && !layout.lines.length, "请在图形与计数项逐一对应的计数底本中补点")
  const labels = findLabels(archive, layout.drawing, table.id, rules, blocks)
  const existing = new Set(layout.drawing.graphics.map(g => g.handle))
  const keys = new Set(layout.drawing.graphics.map(g => g.key))
  const rows = draftRows(layout)
  for (const group of groups) {
    ensure(encode(group.name).length <= 120 && encode(group.category).length <= 64 &&
      encode(group.text).length <= 120 && encode(group.unit).length <= 16, "设备字段超出本机工程的字节上限")
    for (const handle of group.handles) {
      const label = labels.find(v => v.handle === handle)
      ensure(label?.canMark && label.text === group.text && label.area === group.area,
        "设备句柄、分区、标注或可写条件不匹配")
      ensure(!existing.has(handle), "已有计数标记或批内重复")
      if (label.symbol) {
        const [x, y] = label.position
        ensure(!layout.drawing.graphics.some(g => Math.hypot(g.from[0] - x, g.from[1] - y) <= 0.001),
          "图块中心已有计数点")
      }
      existing.add(handle)
      const mark = graphic(label, markerId(table.id, "shape", handle))
      ensure(mark.key > 0 && !keys.has(mark.key), "重复的计数图形编号")
      keys.add(mark.key)
      const fields = { UniqueID: markerId(table.id, "equipment", handle), Xmmc: group.name, Flm: group.category,
        Gg: group.text, Dw: group.unit, Gcl: String(group.multiplier), Jss: repeatFormula("1", group.multiplier), Qy: group.area }
      rows.push({ fields, paths: [mark], included: true, changed: true })
    }
  }
  ensure(rows.length > layout.rows.length && rows.length - layout.rows.length <= 500 && rows.length <= 2000,
    "一次最多补 500 个计数标记，图纸表最多 2000 个计数项")
  const content = assemble(layout, rows)
  const output = archive.withUpdates(new Map([
    [mainStream, splice(main, [replaceBlock(block, content)])],
    [table.stream, updateShared(archive.read(table.stream), table, rows.map(row => row.fields))],
  ]))
  const reread = iazAdapter.read(output)
  ensure(reread.capabilities.readLines && rows.every(({ fields, paths }, i) =>
    reread.rows[i]?.handle === paths[0].handle && reread.rows[i]?.rowId === fields.UniqueID &&
    reread.rows[i].position?.every((v, j) => v === paths[0].from[j])),
    "新增计数标记与共享表回读不一致")
  return output
}
