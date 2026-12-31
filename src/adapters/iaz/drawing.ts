import type { Point } from "../../contracts/model.js"
import type { Area } from "../../contracts/ports.js"
import { ensure, field, guid, int, ints, join, point, real, span, u16, unique, word } from "./codec.js"

export interface DrawingArea extends Area {
  min: Point
  max: Point
}

export interface Graphic {
  id: string
  key: number
  serial: number
  row: number
  kind: "point" | "pipe" | "duct"
  shape: Buffer
  link: Buffer
  from: Point
  to: Point
  handle?: string
  center?: Point
  sweep?: number
  radius?: number
  angle?: number
  edge?: string
  system?: string
  size?: Point
  height?: string
  included: boolean
  length: number
  cents: number
}

export interface Drawing {
  data: Buffer
  shapes: number
  view: number
  links: number
  linkEnd: number
  records: number
  backgroundName: string
  areas: DrawingArea[]
  graphics: Graphic[]
  systems: Map<string, { name: string; header: Buffer }>
}

const pointHeader = join(u16(0x40d9), ints(1046))
const lineHeader = join(u16(0x40da), ints(1046))
const systemHeader = join(u16(0x3e99), ints(1020))
const begins = (data: Buffer, p: number, header: Buffer) => data.subarray(p, p + header.length).equals(header)

function locate(data: Buffer) {
  const marker = unique(data, Buffer.from("<PsDataPacket Domain="))
  const offset = data.lastIndexOf("<?xml ", marker) - 2
  const [xml, end] = field(data, offset)
  ensure(xml.includes('Domain="通风空调工程"') && xml.includes("</PsDataPacket>"), "当前专业未开放原生图形写入")
  const view = offset - 178
  const total = int(data, end)
  ensure(total >= 0 && total <= 6000, "图元数量超出可编辑范围")
  const candidates = [pointHeader, lineHeader, systemHeader].map(h => data.indexOf(h, 0))
    .filter(i => i >= 26 && i < view && int(data, i - 26) === 1000)
  const shapes = Math.min(view, ...candidates)
  const count = int(data, shapes - 4)
  ensure(shapes >= 26 && int(data, shapes - 26) === 1000 && count >= total && count <= total + 256,
    "图形与计算项的对应结构未识别")
  return { shapes, count, view, links: end + 4, total }
}

function readAreas(data: Buffer, end: number, tableId: string) {
  const count = int(data, end + 22)
  ensure(int(data, end + 4) === 1000 && count > 0 && count <= 256, "图纸分区数量或标记异常")
  const areas: DrawingArea[] = []
  let cursor = end + 26
  for (let i = 0; i < count; i++) {
    const [name, p] = field(data, cursor + 14)
    ensure(name && !areas.some(a => a.name === name) && int(data, cursor) === 1001 &&
      int(data, p + 5) === 1011 && span(data, p + 45, 12).equals(ints(4, 4, 4)), "仅支持具有独立名称的矩形分区")
    const min = point(data, p + 57), max = point(data, p + 89)
    ensure(min[0] < max[0] && min[1] < max[1] && max[0] === real(data, p + 73) && min[1] === real(data, p + 81) &&
      min[0] === real(data, p + 105) && max[1] === real(data, p + 113), "矩形分区角点不匹配")
    areas.push({ name, min, max, tableId })
    cursor += 781 + 2 * (p - cursor - 14)
  }
  ensure(span(data, cursor, 8).equals(ints(1000, 1)), "必须是单张已导入的底图")
  const [key, a] = field(data, cursor + 14)
  guid(key)
  const [backgroundName, b] = field(data, a)
  const [unit, c] = field(data, b + 18)
  const [scale, d] = field(data, c)
  ensure(unit === "mm" && scale === "1:1" && int(data, d + 4) === 1000 && int(data, d + 26) === 1000,
    "只允许在毫米制、比例 1:1 的图纸上写入")
  return { areas, backgroundName, records: d + 48 }
}

export function within(area: DrawingArea, p: Point) {
  return area.min[0] < p[0] && p[0] < area.max[0] && area.min[1] < p[1] && p[1] < area.max[1]
}

function parseGraphic(data: Buffer, shape: number, link: number, serial: number, system?: string): Graphic {
  const [mark] = field(data, shape + 18)
  const [handle, after] = field(data, link + 117)
  const [tag, tail] = field(data, after)
  const id = guid(mark), key = int(data, shape + 6), row = int(data, link + 18)
  const geometry = data[link + 24]
  const from = point(data, link + 25), to = point(data, link + 41)
  const base = { id, key, serial, row, from, to }
  ensure(guid(tag) === id && int(data, link) === 1006 && int(data, link + 4) === serial &&
    row > 0 && field(data, shape + 65)[0] === "_Ps_AzGclModel_", "图形、计量关联或工程行编号不一致")
  if (geometry === 11) {
    const manual = !handle && real(data, link + 57) === 0 && real(data, link + 77) === 0 &&
      data[link + 103] === 1 && data[link + 105] === 13
    ensure(begins(data, shape, pointHeader) && (handle || manual) && Math.hypot(from[0] - to[0], from[1] - to[1]) < 1e-6 &&
      point(data, shape + 439).every((n, i) => n === from[i]) && int(data, tail + 2) === 1008 &&
      field(data, tail + 16)[0] === "1" && field(data, tail + 20)[0] === "1" &&
      field(data, tail + 46)[0] === "1" && int(data, tail + 75) === 1000, "计数点与文字定位不匹配")
    return { ...base, kind: "point", handle: handle || undefined, included: true, length: 0, cents: 0,
      shape: span(data, shape, 602), link: span(data, link, tail + 107 - link) }
  }
  ensure(begins(data, shape, lineHeader) && !handle && tail === link + 160 && (geometry === 3 || geometry === 4) &&
    word(data, shape + 97) === (geometry === 4 ? 0x3e83 : 0x3e81) && int(data, shape + 99) === 1011 &&
    int(data, link + 162) === 1008, "不支持的管线图元")
  const mode = data[link + 170]
  const included = mode !== 128
  ensure([0, 1, 128].includes(mode) && word(data, shape + 137) === (included ? 0 : 0x101),
    "管段的计量状态或线型未知")
  const geo = shape + (included ? 139 : 161)
  const arc = geometry === 4
  const shapeSize = geo - shape + (arc ? 40 : 32) + 167
  const line = span(data, shape, shapeSize)
  const [formula, a] = field(data, link + 176)
  const [stored, b] = field(data, a)
  let length = Math.hypot(to[0] - from[0], to[1] - from[1])
  const detail: Partial<Graphic> = {}
  if (arc) {
    const center = point(data, geo)
    const radius = real(data, geo + 16), angle = real(data, geo + 24), sweep = real(data, geo + 32)
    ensure(radius > 0 && sweep > 0 && sweep < 360 && real(data, link + 57) === radius, "圆弧参数不匹配")
    for (const [i, pt] of [from, to].entries()) {
      const radians = (angle + i * sweep) * Math.PI / 180
      ensure(Math.hypot(center[0] + radius * Math.cos(radians) - pt[0],
        center[1] + radius * Math.sin(radians) - pt[1]) < 0.0001, "圆弧与关联端点不匹配")
    }
    Object.assign(detail, { center, radius, angle, sweep })
    length = radius * sweep * Math.PI / 180
  } else {
    ensure(span(data, geo, 32).equals(span(data, link + 25, 32)), "管线的图形端点和长度记录不一致")
  }
  const cents = Math.round(Math.round(length * 1e6) / 1e7)
  ensure(cents > 0 && Number(stored) === cents / 100, "管段净长与工程取值不一致")
  if (mode === 1) {
    const [rule, end] = field(data, b + 12)
    ensure(!arc && formula === stored && rule === "2" && int(data, end + 35) === 1000, "手绘长度项含未知规则")
    return { ...base, kind: "pipe", included, length, cents, shape: line, link: span(data, link, end + 67 - link) }
  }
  const [width, c] = field(data, b)
  const [height, d] = field(data, c)
  const size: Point = [Number(width) * 1000, Number(height) * 1000]
  ensure(system && size.every(n => n > 0 && Number.isSafeInteger(n)) &&
    formula === stored + "*2*(" + width + "+" + height + ")", "风管的截面或计算式异常")
  const [level, e] = field(data, d + 14)
  const [, f] = field(data, e)
  const [, g] = field(data, f + 4)
  const [, j] = field(data, g + 6)
  const [edge, k] = field(data, j)
  let end = k + 3
  for (let n = 0; n < 4; n++) end = field(data, end)[1]
  ensure(int(data, end) === 1000, "风管的属性尾部未识别")
  return { ...base, ...detail, kind: "duct", included, system, height: level, edge: guid(edge), size, length,
    cents, shape: line, link: span(data, link, end + 32 - link) }
}

export function readDrawing(data: Buffer, tableId: string): Drawing {
  const { shapes, view, links, total, count } = locate(data)
  const graphics: Graphic[] = [], keys = new Set<number>(), ids = new Set<string>()
  const systems: Drawing["systems"] = new Map()
  let shape = shapes, cursor = links, system: string | undefined
  for (let i = 0; i < count; i++) {
    if (begins(data, shape, systemHeader)) {
      const [, after] = field(data, shape + 18)
      const [label, end] = field(data, after + 22)
      const [ref, tail] = field(data, end + 118)
      system = guid(ref)
      ensure(label.startsWith("通风系统:") && !systems.has(system), "不支持的系统标记")
      systems.set(system, { name: label.slice("通风系统:".length), header: span(data, shape, tail + 4 - shape) })
      shape = tail + 4
      continue
    }
    const graphic = parseGraphic(data, shape, cursor, graphics.length + 1, system)
    ensure(!keys.has(graphic.key) && !ids.has(graphic.id), "图形编号重复")
    ids.add(graphic.id)
    keys.add(graphic.key)
    graphics.push(graphic)
    shape += graphic.shape.length
    cursor += graphic.link.length
  }
  ensure(graphics.length === total && shape === view, "工程含有未能配对的标记或管段")
  return { data, shapes, view, links, linkEnd: cursor, graphics, systems, ...readAreas(data, cursor, tableId) }
}
