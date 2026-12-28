import type { Point } from "../../contracts/model.js"
import type { ProjectChanges } from "../../contracts/projects.js"
import type { Archive } from "./archive.js"
import { blocks, ensure, field, join, mib, replaceBlock, splice, text } from "./codec.js"
import type { Patch } from "./codec.js"
import type { Graphic } from "./drawing.js"
import { calculate, formula } from "./model.js"
import type { Layout, LinkedRow } from "./model.js"
import { network } from "./network.js"
import type { RowDraft } from "./pipes.js"
import { documentStream } from "./quantities.js"
import { multiplier } from "./records.js"

type Sizes = NonNullable<ProjectChanges["resizeDucts"]>

function dimensionText(size: Point) {
  return "*2*(" + size[0] / 1000 + "+" + size[1] / 1000 + ")"
}

function resizeLink(path: Graphic, size: Point) {
  const { link } = path
  ensure(path.size && path.edge, "缺少通风截面和连接编号")
  const [value, a] = field(link, 176)
  const [length, b] = field(link, a)
  const [width, c] = field(link, b)
  const [height, d] = field(link, c)
  const [, e] = field(link, d + 14)
  const [, f] = field(link, e)
  const [first, g] = field(link, f + 4)
  const [second, j] = field(link, g + 6)
  const original = "0[缺]" + dimensionText(path.size)
  ensure(value === formula(path) && width === String(path.size[0] / 1000) && height === String(path.size[1] / 1000) &&
    first === original && second === original && field(link, j)[0] === path.edge,
    "该风管还有其他计算规则，保留原截面")
  const next = text("0[缺]" + dimensionText(size))
  return join(link.subarray(0, 176), text(length + dimensionText(size)), text(length),
    text(String(size[0] / 1000)), text(String(size[1] / 1000)), link.subarray(d, f + 4),
    next, link.subarray(g, g + 6), next, link.subarray(j))
}

function compatible(a: LinkedRow, b: LinkedRow) {
  return a.item.area === b.item.area && a.item.material === b.item.material && a.item.name === b.item.name &&
    a.item.category === b.item.category && a.item.multiplier === b.item.multiplier &&
    a.record.included === b.record.included && a.parent?.id === b.parent?.id &&
    b.paths.every(g => g.height === a.paths[0].height)
}

interface Option {
  source: LinkedRow
  path: Graphic
  targets: Map<string, LinkedRow>
  network: ReturnType<typeof network>
}

function options(layout: Layout, raw: Buffer) {
  const result = new Map<string, Option>()
  const verified = new Set<string>()
  ensure(layout.drawing.systems.size <= 128, "通风系统过多")
  for (const [id, system] of layout.drawing.systems) {
    const rows = layout.rows.filter(row => row.record.system === id)
    const paths = layout.drawing.graphics.filter(path => path.system === id)
    if (rows.length < 2 || rows.length > 128) continue
    let net: ReturnType<typeof network>
    try {
      net = network(raw, id, system.name, paths)
      for (const path of paths) verified.add(path.id)
    } catch {
      continue
    }
    const unique = new Map<string, LinkedRow | undefined>()
    for (const row of rows) {
      const spec = row.item.specification
      unique.set(spec, unique.has(spec) ? undefined : row)
    }
    for (const source of rows) {
      if (source.paths.filter(g => g.included).length < 2 || !compatible(source, source)) continue
      const targets = new Map<string, LinkedRow>()
      for (const [spec, target] of unique) {
        if (target && spec !== source.item.specification && compatible(source, target)) targets.set(spec, target)
      }
      if (!targets.size) continue
      for (const path of source.paths) {
        if (!path.included || !path.size) continue
        try {
          if (resizeLink(path, path.size).equals(path.link)) result.set(path.id, { source, path, targets, network: net })
        } catch {
          continue
        }
      }
    }
  }
  return { candidates: result, verified }
}

export function ventilation(archive: Archive, layout: Layout) {
  if (!layout.canRebuild || !layout.drawing.systems.size) return
  const doc = archive.read(documentStream, 64 * mib)
  const tables = blocks(doc, 125, [2109], false)
  ensure(tables.length === 1, "通风属性表无法唯一定位")
  const block = tables[0]
  const { candidates, verified } = options(layout, block.data)
  if (!candidates.size) return

  function revise(rows: RowDraft[], changes: Sizes) {
    const patches: Patch[] = []
    const affected = new Set<RowDraft>()
    for (const { id, size } of changes) {
      const option = candidates.get(id)
      const target = option?.targets.get(size.join("×"))
      ensure(option && target, "请选择该管段 resizableTo 中已有的截面")
      const from = rows.find(r => r.existing === option.source)
      const to = rows.find(r => r.existing === target)
      ensure(from && to && from !== to && from.paths.includes(option.path), "风管原行、目标行或段号有误")
      from.paths = from.paths.filter(g => g !== option.path)
      to.paths.push({ ...option.path, size, link: resizeLink(option.path, size) })
      patches.push(...option.network.resize(id, size))
      affected.add(from)
      affected.add(to)
    }
    for (const row of affected) {
      ensure(row.paths.some(g => g.included), "每种原有截面需保留至少一段计量风管")
      row.paths.sort((a, b) => a.serial - b.serial)
      const q = calculate(row.paths, multiplier(row.fields.Jss))
      row.fields = { ...row.fields, Gcl: q.amount, Jss: q.expression }
      row.single = q.single
      row.changed = true
    }
    return splice(doc, [replaceBlock(block, splice(block.data, patches))])
  }

  return {
    revise,
    verified: (id: string) => verified.has(id),
    sizes(id: string) {
      const entry = candidates.get(id)
      return entry && [...entry.targets.values()].flatMap(r => r.paths[0].size ? [r.paths[0].size] : [])
    },
  }
}
