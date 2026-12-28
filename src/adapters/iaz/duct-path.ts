import type { Segment } from "../../contracts/model.js"
import { geometryOf } from "../../domain/geometry.js"
import { ensure, field, floats, ints, join, newId, span, text, u16 } from "./codec.js"
import type { Graphic } from "./drawing.js"
import { formula } from "./model.js"
import type { Layout } from "./model.js"
import { identifier, validateZone } from "./pipes.js"
import { quantityText } from "./records.js"

// 形状头和材料字段从同一工程已核的通风行取得。改动均限制在明细和坐标字段。
export function ductPath(layout: Layout, source: Graphic, line: Segment, key: number,
  system: string, height: number, original?: Graphic): Graphic {
  validateZone(layout, line)
  ensure(line.kind === "duct" && line.size && !line.diameter && source.kind === "duct" && source.included &&
    source.size && source.size.join() === line.size.join() && source.edge && source.link[170] === 0,
  "请先在标定样本中设置相同的通风截面和计量方式")
  const geometry = geometryOf(line)
  const id = identifier(layout, line.id)
  const edge = original?.edge ?? newId(system, "edge/" + id)
  const cents = Math.round(Math.round(geometry.length * 1e6) / 1e7)
  ensure(cents > 0, "风管净段取至厘米后为零")
  const arc = geometry.kind === "arc" ? geometry : undefined
  ensure(!arc || arc.sweep > 0, "原生风管圆弧请按逆时针给出起止点")
  // 同一圆弧沿用原半径与角度，避免由端点反求半径时引入舍入差。
  const keepArc = arc && original?.system === system && original.sweep === line.sweep &&
    original.center?.join() === arc.center.join() && original.from.join() === line.from.join() && original.to.join() === line.to.join()
  const radius = keepArc ? original?.radius : arc?.radius
  const angle = keepArc ? original?.angle : arc && (arc.angle * 180 / Math.PI + 360) % 360
  const shapeHead = Buffer.from(span(source.shape, 0, 139))
  ints(key).copy(shapeHead, 6)
  text(id).copy(shapeHead, 18)
  u16(arc ? 0x3e83 : 0x3e81).copy(shapeHead, 97)
  const coords = arc ? floats(...arc.center, radius ?? arc.radius, angle ?? 0, line.sweep ?? 0) : floats(...line.from, ...line.to)
  const shape = join(shapeHead, coords, source.shape.subarray(-167))
  const head = Buffer.from(span(source.link, 0, 176))
  head[24] = arc ? 4 : 3
  floats(...line.from, ...line.to, radius ?? 0).copy(head, 25)
  text(id).copy(head, 119)
  const path: Graphic = { id, key, edge, height: String(height), kind: "duct", system, size: line.size, cents,
    length: geometry.length, included: true, shape, link: head, from: line.from, to: line.to, serial: 0, row: 0,
    center: arc?.center, sweep: line.sweep, radius, angle }
  const [term, a] = field(source.link, 176)
  const [, b] = field(source.link, a)
  const [, c] = field(source.link, b)
  const [, d] = field(source.link, c)
  const [, e] = field(source.link, d + 14)
  const [, f] = field(source.link, e)
  const [, g] = field(source.link, f + 4)
  const [, h] = field(source.link, g + 6)
  const [previous, j] = field(source.link, h)
  ensure(previous === source.edge && term === formula(source), "通风计算式或节点标识不符")
  path.link = join(head, text(formula(path)), text(quantityText(cents)), source.link.subarray(b, d + 14),
    text(path.height), source.link.subarray(e, h), text(edge), source.link.subarray(j))
  return path
}
