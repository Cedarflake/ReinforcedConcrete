import { DOMParser } from "@xmldom/xmldom"

import type { Quantity } from "../../contracts/ports.js"
import type { Archive } from "./archive.js"
import { decode, encode, ensure, guid, mib, unique } from "./codec.js"

export const mainStream = "\x05MainDoc00000001"
export const documentStream = "\x05PS_DefaultDocument"
export type Fields = Record<string, string>
export interface SharedTable {
  stream: string
  document: string
  title: string
  id: string
  records: Fields[]
}

function children(element: Element): Element[] {
  const result: Element[] = []
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 1) result.push(node as Element)
  }
  return result
}
function one(parent: Element, name: string) {
  const items = children(parent).filter(node => node.tagName === name)
  ensure(items.length === 1, "共享表缺少唯一的 " + name)
  return items[0]
}
function value(parent: Element, name: string) {
  return one(parent, name).textContent ?? ""
}

function packet(data: Buffer) {
  const input = decode(data)
  ensure(!/<!(?:\s*DOCTYPE|\s*ENTITY)/i.test(input), "不支持带实体声明的共享表")
  const fail = () => { throw new Error("工程共享表 XML 不完整") }
  const doc = new DOMParser({ errorHandler: { warning: fail, error: fail, fatalError: fail } })
    .parseFromString(input, "application/xml")
  ensure(doc.documentElement?.tagName === "PsDataPacket", "共享数据包格式不匹配")
  return doc.documentElement
}

export function sharedTables(archive: Archive) {
  const index = archive.read("Ps_GclDataIndex", 16384).toString("latin1")
  const streams = index.split(/[\r\n]+/).map(s => s.trim()).filter(Boolean)
  ensure(streams.length > 0 && streams.length <= 64 && new Set(streams).size === streams.length, "工程量索引缺失或重复")
  const tables: SharedTable[] = []
  const seen = new Set<string>()
  let budget = 32 * mib
  for (const stream of streams) {
    ensure(/^PsGcl_[a-fA-F0-9-]{36}$/.test(stream), "共享表名称格式不符")
    const document = guid(stream.slice(6))
    const data = archive.read(stream, Math.min(budget, 16 * mib))
    budget -= data.length
    const root = packet(data)
    ensure(guid(value(root, "UniqueID")) === document, "索引与工程标识不符")
    for (const item of children(one(one(root, "ShareTblList"), "FDataList"))) {
      ensure(item.tagName === "TShareTblRec" && tables.length < 1024, "图纸表结构或数量超出支持范围")
      const title = value(item, "TblName")
      const raw = children(item).find(c => c.tagName === "UniqueID")?.textContent
      const id = raw ? guid(raw) : ""
      ensure((id || title === "零星项目") && (!id || !seen.has(id)), "图纸编号缺失或重复")
      if (id) seen.add(id)
      const records: Fields[] = []
      for (const row of children(one(one(item, "ShareJsxmList"), "FDataList"))) {
        ensure(row.tagName === "TShareJsxmRec" && seen.size < 100000, "工程量记录类型或数量不受支持")
        const fields: Fields = {}
        for (const child of children(row)) {
          ensure(/^[A-Za-z][A-Za-z_0-9]*$/.test(child.tagName) && !Object.hasOwn(fields, child.tagName),
            "工程行字段无效或重复")
          fields[child.tagName] = child.textContent ?? ""
        }
        const key = guid(fields.UniqueID || "")
        ensure(!seen.has(key), "工程行编号重复")
        seen.add(key)
        records.push(fields)
      }
      tables.push({ stream, document, title, id, records })
    }
  }
  return tables
}

export function quantity(table: SharedTable, row: Fields, number: number): Quantity {
  return {
    rowId: guid(row.UniqueID), rowNumber: number, tableId: table.id, table: table.title, area: row.Qy ?? "",
    name: row.Xmmc ?? "", category: row.Flm ?? "", specification: row.Gg ?? "", unit: row.Dw ?? "",
    quantity: row.Gcl ?? "", expression: row.Jss ?? "", part: row.Bw ?? "", system: row.Xt ?? "",
    material: row.Cz ?? "", editable: false,
  }
}

const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
export function recordXml(row: Fields) {
  return "<TShareJsxmRec>" + Object.entries(row).map(([tag, data]) =>
    "<" + tag + ">" + escape(data) + "</" + tag + ">").join("") + "</TShareJsxmRec>"
}

// 只替换指定图纸的完整明细列表。分区、索引、其他图纸和全部未知字段保持原样。
export function updateShared(data: Buffer, table: SharedTable, next: Fields[]) {
  const id = unique(data, encode("<UniqueID>" + table.id + "</UniqueID>"))
  const end = data.indexOf("</TShareTblRec>", id)
  ensure(end > id, "共享表结束位置不匹配")
  const startTag = "<ShareJsxmList><FDataList>"
  const stopTag = "</FDataList></ShareJsxmList>"
  const start = data.indexOf(startTag, id)
  const stop = data.indexOf(stopTag, start)
  const rows = encode(next.map(recordXml).join(""))
  if (table.records.length === 0 && (start < 0 || start >= end)) {
    const tag = "<ShareJsxmList><FDataList/></ShareJsxmList>"
    const pos = data.indexOf(tag, id)
    ensure(pos > id && pos < end, "空表结构不支持写入")
    return Buffer.concat([data.subarray(0, pos), encode(startTag), rows, encode(stopTag), data.subarray(pos + tag.length)])
  }
  ensure(start >= id && start < stop && stop < end &&
    data.subarray(start + startTag.length, stop).equals(encode(table.records.map(recordXml).join(""))),
  "工程量表含未知字段或扩展格式，保留原工程")
  return Buffer.concat([data.subarray(0, start + startTag.length), rows, data.subarray(stop)])
}
