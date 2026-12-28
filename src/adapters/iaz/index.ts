import type { FormatAdapter, ProjectSnapshot } from "../../contracts/ports.js"
import type { ProjectChanges } from "../../contracts/projects.js"
import { Archive } from "./archive.js"
import { calibrated } from "./calibrated.js"
import { drawingBlocks, ensure, identify, mib, replaceBlock, splice, UnknownLayout } from "./codec.js"
import { readDrawing } from "./drawing.js"
import { ventilation } from "./ducts.js"
import { linkRows } from "./model.js"
import { lineId } from "./pipes.js"
import { documentStream, mainStream, quantity, sharedTables, updateShared } from "./quantities.js"
import type { SharedTable } from "./quantities.js"
import { rebuild } from "./rebuild.js"
import { ventilationDocument } from "./ventilation-document.js"

export function inspectNative(archive: Archive, tables: SharedTable[]) {
  const active = tables.filter(t => t.title !== "零星项目")
  ensure(active.length === 1 && tables.every(t => t.document === active[0].document) &&
    active[0].records.length <= 2000, "当前仅开放单图纸表工程的原生编辑")
  const table = active[0]
  const main = archive.read(mainStream, 64 * mib)
  const blocks = drawingBlocks(main, table.document)
  ensure(blocks.length === 1, "工程包含多张原生图纸表")
  const block = blocks[0], identity = identify(block.data)
  ensure(identity.id === table.id && identity.title === table.title, "底图与共享表标识或名称不一致")
  const drawing = readDrawing(block.data, table.id)
  const layout = linkRows(table, drawing)
  return { table, layout, main, block }
}

function inspect(archive: Archive, expected?: ProjectChanges): ProjectSnapshot {
  const all = sharedTables(archive)
  const tables = all.map(t => ({ id: t.id, title: t.title, rows: t.records.length }))
  const title = tables.filter(t => t.title !== "零星项目").map(t => t.title).join(" / ")
  const shared = all.flatMap(t => t.records.map((r, i) => quantity(t, r, i + 1)))
  try {
    const { layout } = inspectNative(archive, all)
    const { rows: linked, lines, drawing } = layout
    const lookup = new Map(linked.map(r => [r.item.rowId, r.item]))
    const rows = shared.map(row => lookup.get(row.rowId) ?? row)
    const editable = new Set(linked.filter(r => r.record.kind === "pipe" && r.parent?.standard).map(r => r.item.rowId))
    let duct: ReturnType<typeof ventilation>
    try {
      duct = ventilation(archive, layout)
    } catch {
      duct = undefined
    }
    for (const change of expected?.resizeDucts ?? []) {
      const line = lines.find(l => l.id === change.id)
      ensure(duct?.verified(change.id) && line?.size?.join() === change.size.join(), "风管截面与双向连接回读失败")
    }
    for (const line of lines) {
      line.editable = layout.canRebuild && editable.has(line.rowId)
      const sizes = duct?.sizes(line.id)
      if (sizes?.length) line.resizableTo = sizes
    }
    const notes = [layout.canRebuild ? "工程坐标以毫米计，比例 1:1。新增长度项请传原分区名和实际的净段端点。"
      : "当前图元编号有重排，保留原图形。"]
    if (drawing.systems.size) {
      notes.push(duct ? "风管只可改为该段 resizableTo 中的现有截面。每种原有截面至少保留一段计量风管。"
        : "没有同时满足连接核对和同系统截面要求的风管，仅可查量。")
    }
    return {
      title, tables, areas: drawing.areas, rows, lines,
      capabilities: { readRows: true, readLines: true, resizeDucts: !!duct, updateRows: rows.some(r => r.editable),
        add: layout.canRebuild ? ["pipe"] : [], replace: layout.canRebuild && editable.size ? ["pipe"] : [],
        remove: layout.canRebuild && editable.size ? ["pipe"] : [], notes },
    }
  } catch (error) {
    if (expected) throw error
    const reason = error instanceof UnknownLayout ? error.message : "图形结构与已验证版本不匹配"
    return { title, tables, areas: [], rows: shared, lines: [],
      capabilities: { readRows: true, readLines: false, updateRows: false, add: [], replace: [], remove: [],
        notes: [reason + "。只读共享明细，未确认汇总标记或管线数量。"] } }
  }
}

export const iazAdapter: FormatAdapter = {
  lineId, id: "iaz", label: "安装算量工程", extensions: [".iAz"], maxBytes: 128 * mib,
  read(data) {
    return inspect(new Archive(data))
  },
  revise(data, changes, context) {
    const archive = new Archive(data)
    const { table, layout, main, block } = inspectNative(archive, sharedTables(archive))
    const duct = changes.resizeDucts ? ventilation(archive, layout) : undefined
    function reference(bytes: Uint8Array) {
      const archive = new Archive(bytes)
      return { archive, layout: inspectNative(archive, sharedTables(archive)).layout }
    }
    const batch = context ? calibrated({ archive, layout }, reference(context.baseline), reference(context.template),
      changes, context) : undefined
    const { content, fields, document } = batch ?? rebuild(layout, changes, duct)
    const xml = updateShared(archive.read(table.stream), table, fields)
    const updates = new Map<string, Buffer>([
      [mainStream, splice(main, [replaceBlock(block, content)])], [table.stream, xml],
    ])
    if (document) updates.set(documentStream, document)
    const file = archive.withUpdates(updates, batch?.clips)
    const copy = new Archive(file)
    const result = inspect(copy, changes)
    if (batch && result.lines.some(line => line.kind === "duct")) {
      const { layout } = inspectNative(copy, sharedTables(copy))
      ventilationDocument(copy, layout)
    }
    ensure(result.tables.find(t => t.id === table.id)?.rows === fields.length, "副本重读后的工程行数异常")
    return file
  },
}
