import type { Archive } from "./archive.js"
import { blocks, ensure, field, guid, int, ints, join, mib, real, replaceBlock, span, splice } from "./codec.js"
import { writeSystem } from "./graph-writer.js"
import type { WindLine } from "./graph-writer.js"
import type { Layout } from "./model.js"
import { network } from "./network.js"
import { documentStream } from "./quantities.js"

function parts(archive: Archive) {
  const doc = archive.read(documentStream, 64 * mib)
  const attr = blocks(doc, 125, [2109], false)
  const manager = blocks(doc, 125, [609], false).at(-1)
  ensure(attr.length === 1 && manager && manager.offset > attr[0].offset &&
    field(attr[0].data, 0)[0] === ".DOCATR", "通风系统与图纸登记表不匹配")
  return { doc, attributes: attr[0], manager }
}

function styleTable(data: Buffer, offset: number) {
  const count = int(data, offset)
  ensure(count > 0 && count <= 512, "风管样式数量不在支持范围")
  const styles: { value: string; bytes: Buffer }[] = []
  let cursor = offset + 4
  for (let i = 0; i < count; i++) {
    const [value, end] = field(data, cursor + 37)
    ensure(int(data, cursor) === 1002 && int(data, cursor + 16) === i + 1 && /^\d+\*\d+$/.test(value),
      "风管样式的尺寸或序号不符")
    styles.push({ value, bytes: span(data, cursor, end - cursor) })
    cursor = end
  }
  ensure(cursor === data.length - 132 && int(data, cursor) === 1000, "通风样式尾部未识别")
  return (used: Set<string>) => {
    const keep = styles.filter(s => used.has(s.value))
    ensure(keep.length === used.size, "截面在当前图纸的通风样式中不存在")
    return join(ints(keep.length), ...keep.map(({ bytes }, i) => {
      const item = Buffer.from(bytes)
      item.writeInt32LE(i + 1, 16)
      return item
    }), data.subarray(cursor))
  }
}

function lastSystemEnd(data: Buffer, begin: number, count: number) {
  const signature = ints(1001)
  const found: number[] = []
  for (let i = data.indexOf(signature, begin); i >= 0 && i + 515 < data.length; i = data.indexOf(signature, i + 4)) {
    const stop = i + 115
    if (int(data, stop + 4) !== 1002 || int(data, stop) < 0 || int(data, stop) >= count) continue
    guid(field(data, i + 30)[0])
    found.push(stop)
  }
  ensure(found.length === 1, "通风楼层表边界无法唯一确定")
  return found[0]
}

export function ventilationDocument(archive: Archive, layout: Layout) {
  const { doc, attributes, manager } = parts(archive)
  const raw = attributes.data, registry = manager.data
  const all = [...layout.drawing.systems]
  const total = all.length
  ensure(total > 0 && total <= 128 && int(raw, 298) === total && int(registry, 91) === total,
    "图纸系统数与楼层数量不匹配")
  const systems = all.map(([id, entry]) => {
    const graphics = layout.drawing.graphics.filter(g => g.system === id)
    const net = network(raw, id, entry.name, graphics)
    return { id, entry, ...net }
  }).sort((a, b) => a.start - b.start)
  const last = systems[total - 1]
  const tail = lastSystemEnd(raw, last.end + 213, total)
  const styles = styleTable(raw, tail + 400)
  ensure(systems[0].start === 302, "风管楼层表头未识别")
  let cursor = 95
  const registrations = new Set<number>()
  const templates = systems.map((s, i) => {
    const { id, start, end, entry } = s
    const stop = systems[i + 1]?.start ?? tail
    const level = stop - 115
    const [floor, at] = field(raw, level + 30)
    guid(floor)
    const repeat = int(raw, level + 18)
    const height = real(raw, level + 22) / 1000
    ensure(end + 213 < level && at === stop - 44 && int(raw, level) === 1001 && repeat >= 1 && repeat <= 500,
      "楼层高度或倍数格式未识别")
    const [name, pos] = field(registry, cursor + 30)
    const reg = int(registry, pos)
    ensure(int(registry, cursor) === 1002 && entry.name === name && !registrations.has(reg) &&
      reg > 0 && field(registry, pos + 5)[0] === "1:1", "底图比例、编号或分区不匹配")
    registrations.add(reg)
    const header = span(registry, cursor, pos + 11 - cursor)
    cursor = pos + 11
    return { id, name, repeat, height, reg, header, handle: s.handle,
      render: (lines: WindLine[]) => writeSystem(raw, start, end, stop, lines) }
  })
  ensure(cursor + 42 === registry.length && int(registry, cursor) === 0, "图纸登记表尾部不匹配")
  function write(active: Map<string, WindLine[]>) {
    const chosen = templates.filter(t => active.has(t.id))
    ensure(chosen.length && chosen.length === active.size, "没有找到对应楼层的通风登记项")
    const used = new Set<string>()
    const items = chosen.map(t => {
      const paths = active.get(t.id)
      ensure(paths, "缺少系统的图形")
      for (const { path } of paths) {
        ensure(path.size && Number(path.height) === t.height, "风管默认高度不一致")
        used.add(path.size.join("*"))
      }
      return t.render(paths)
    })
    const attr = join(raw.subarray(0, 298), ints(chosen.length), ...items, ints(chosen.length - 1),
      span(raw, tail + 4, 396), styles(used))
    const index = join(registry.subarray(0, 91), ints(chosen.length), ...chosen.map(t => t.header),
      ints(0, Math.max(...chosen.map(t => t.reg))), registry.subarray(-34))
    return splice(doc, [replaceBlock(attributes, attr), replaceBlock(manager, index)])
  }
  return { templates, write, document: doc,
    outside: join(doc.subarray(0, attributes.offset),
      doc.subarray(attributes.offset + attributes.length, manager.offset), doc.subarray(manager.offset + manager.length)) }
}
