import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { crc32, deflateRawSync } from "node:zlib"

import { DOMParser } from "@xmldom/xmldom"

import type { SheetData } from "../contracts/site-ports.js"
import { Archive } from "./iaz/archive.js"
import { readJson } from "./local.js"

const ns = "http://schemas.openxmlformats.org/"
const ss = ns + "spreadsheetml/2006/main"
const rel = ns + "officeDocument/2006/relationships"
const types = ns + "package/2006/content-types"
const sheetType = "application/vnd.openxmlformats-officedocument.spreadsheetml."
const decl = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

function pack(entries: Map<string, string>) {
  let offset = 0
  const local: Buffer[] = [], central: Buffer[] = []
  for (const [key, contents] of entries) {
    const name = Buffer.from(key)
    const source = Buffer.from(decl + contents)
    const data = deflateRawSync(source)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(8, 8)
    header.writeUInt16LE(33, 12)
    header.writeUInt32LE(crc32(source), 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(source.length, 22)
    header.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50)
    entry.writeUInt16LE(20, 4)
    header.copy(entry, 6, 4)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, name)
    local.push(header, name, data)
    offset += header.length + name.length + data.length
  }
  const index = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(entries.size, 8)
  end.writeUInt16LE(entries.size, 10)
  end.writeUInt32LE(index.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, index, end])
}

const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("\r", "&#13;")

const featureColumn = (rows: SheetData["rows"]) => rows[0]?.[5] === "项目特征描述"

function featureStyles() {
  return '<styleSheet xmlns="' + ss + '">' +
    '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border/></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">' +
    '<alignment vertical="top" wrapText="1"/></xf></cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
}

function buildSheet(rows: SheetData["rows"]) {
  if (!rows.length || rows.length > 50001 || rows.some(row => row.length > 26))
    throw new Error("请拆分清单，表头和明细最多 50001 行、26 列")
  const wrap = featureColumn(rows)
  const widths = [9, 21, 58, 14, 18]
  if (wrap) widths.push(78)
  const cols = widths.map((n, i) =>
    '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + n + '" customWidth="1"/>').join("")
  return '<worksheet xmlns="' + ss + '"><sheetViews><sheetView workbookViewId="0">' +
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    '<cols>' + cols + '</cols><sheetData>' + rows.map((row, i) => '<row r="' + (i + 1) + '">' +
      row.map((value, j) => {
        const cell = '<c r="' + String.fromCharCode(65 + j) + (i + 1) + '"' + (wrap && j === 5 ? ' s="1"' : "")
        if (typeof value === "number" && Number.isFinite(value)) return cell + '><v>' + value + '</v></c>'
        if (typeof value !== "string" || value.length > 32767 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))
          throw new Error("清单单元格超出可保存范围")
        return cell + ' t="inlineStr"><is><t xml:space="preserve">' + escape(value) + '</t></is></c>'
      }).join("") + '</row>').join("") + '</sheetData></worksheet>'
}
function links(items: string[][]) {
  return '<Relationships xmlns="' + ns + 'package/2006/relationships">' + items.map(([type, target], i) =>
    '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/' + type + '" Target="' + target + '"/>').join("") + '</Relationships>'
}
export function workbook(tables: SheetData[]) {
  if (!tables.length || tables.length > 30 || new Set(tables.map(t => t.sheet.toUpperCase())).size !== tables.length ||
    tables.some(t => !t.sheet || t.sheet.length > 31 || /[\\/?*:\[\]]/.test(t.sheet)))
    throw new Error("请核对导入表名称")
  const entries = new Map<string, string>()
  const styled = tables.some(t => featureColumn(t.rows))
  entries.set("[Content_Types].xml", '<Types xmlns="' + types + '">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="' + sheetType + 'sheet.main+xml"/>' +
    (styled ? '<Override PartName="/xl/styles.xml" ContentType="' + sheetType + 'styles+xml"/>' : "") +
    tables.map((_, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="' +
      sheetType + 'worksheet+xml"/>').join("") + '</Types>')
  entries.set("_rels/.rels", links([["officeDocument", "xl/workbook.xml"]]))
  entries.set("xl/workbook.xml", '<workbook xmlns="' + ss + '" xmlns:r="' + rel + '"><sheets>' +
    tables.map(({ sheet }, i) => '<sheet name="' + escape(sheet) + '" sheetId="' + (i + 1) + '" r:id="rId' +
      (i + 1) + '"/>').join("") + '</sheets></workbook>')
  const parts = tables.map((_, i) => ["worksheet", "worksheets/sheet" + (i + 1) + ".xml"])
  if (styled) {
    entries.set("xl/styles.xml", featureStyles())
    parts.push(["styles", "styles.xml"])
  }
  entries.set("xl/_rels/workbook.xml.rels", links(parts))
  tables.forEach(({ rows }, i) => entries.set("xl/worksheets/sheet" + (i + 1) + ".xml", buildSheet(rows)))
  const bytes = pack(entries)
  if (JSON.stringify(readWorkbook(bytes)) !== JSON.stringify(tables)) throw new Error("导入表单元格复核失败")
  return bytes
}

function xml(file: Archive, name: string) {
  const input = new TextDecoder("utf-8", { fatal: true }).decode(file.read(name, 24 * 1024 * 1024))
  if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(input)) throw new Error("表格中含有不支持的实体声明")
  const fail = () => { throw new Error("请核对工作簿的 XML 结构") }
  return new DOMParser({ errorHandler: { error: fail, fatalError: fail, warning: fail } }).parseFromString(input, "application/xml")
}
const elements = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS("*", name))

export function readWorkbook(data: Uint8Array, sheet?: string) {
  const file = new Archive(data)
  const links = new Map(elements(xml(file, "xl/_rels/workbook.xml.rels"), "Relationship")
    .map(item => [item.getAttribute("Id"), item.getAttribute("Target")]))
  const shared = file.names().includes("xl/sharedStrings.xml")
    ? elements(xml(file, "xl/sharedStrings.xml"), "si").map(cell => cell.textContent ?? "") : []
  let count = 0
  const results: (SheetData & { rowNumbers?: number[] })[] = []
  for (const item of elements(xml(file, "xl/workbook.xml"), "sheet")) {
    const name = item.getAttribute("name") ?? ""
    if (sheet && name !== sheet) continue
    const ref = links.get(item.getAttributeNS(rel, "id"))
    if (!ref || !/^(?:\/xl\/)?worksheets\/[\w.-]+\.xml$/.test(ref)) throw new Error("工作表路径无效")
    const table = xml(file, ref.startsWith("/") ? ref.slice(1) : "xl/" + ref)
    const rows: SheetData["rows"] = []
    const rowNumbers: number[] = []
    for (const row of elements(table, "row")) {
      const previous = rowNumbers.at(-1) ?? 0
      const attr = row.getAttribute("r")
      const index = attr ? Number(attr) : previous + 1
      if (!Number.isInteger(index) || index <= previous || index > 1048576 || rowNumbers.length >= 100000)
        throw new Error("工作表行号或行数异常")
      rowNumbers.push(index)
      const cells: (string | number)[] = []
      for (const cell of elements(row, "c")) {
        const letters = cell.getAttribute("r")?.match(/^[A-Z]+/)?.[0]
        const col = letters ? [...letters].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1 : cells.length
        if (col >= 512 || col < cells.length || ++count > 600000) throw new Error("工作表过大或列顺序异常")
        while (cells.length < col) cells.push("")
        const kind = cell.getAttribute("t")
        const raw = elements(cell, "v")[0]?.textContent ?? ""
        if (kind === "e" || elements(cell, "f").length && !raw) throw new Error("工作表有错误值或未计算的公式")
        if (kind === "inlineStr") cells.push(elements(cell, "is")[0]?.textContent ?? "")
        else if (kind === "s") {
          if (!/^\d+$/.test(raw) || shared[Number(raw)] === undefined) throw new Error("工作表文本索引不匹配")
          cells.push(shared[Number(raw)])
        } else if (!kind || kind === "n") cells.push(raw && Number.isFinite(Number(raw)) ? Number(raw) : raw)
        else cells.push(raw)
      }
      rows.push(cells)
    }
    results.push({ sheet: name, rows, ...(rows.length > 0 && rowNumbers.at(-1) !== rows.length && { rowNumbers }) })
  }
  if (!results.length) throw new Error("没有匹配的工作表")
  return results
}

export function readTable(data: Uint8Array, file: string, sheet?: string): unknown {
  if (/\.json$/i.test(file)) return readJson(data)
  if (/\.xlsx$/i.test(file)) return readWorkbook(data, sheet)
  const ext = file.split(".").at(-1)?.toLowerCase()
  if (!ext || !["pdf", "xls"].includes(ext)) throw new Error("请登记 JSON、XLSX、XLS 或可提取表格的 PDF")
  const script = fileURLToPath(new URL("../../../native/tables/read.py", import.meta.url))
  const result = spawnSync(process.env.SITE_PYTHON || "python", ["-I", "-B", "-X", "utf8", script, ext],
    { input: data, timeout: 60000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  if (result.status || !result.stdout?.length) throw new Error("读取报表失败，请核对 Python 环境和文件格式")
  return readJson(result.stdout)
}
