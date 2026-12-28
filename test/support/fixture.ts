import { crc32, deflateSync } from "node:zlib"

import { encode, floats, ints, join, newId, text, u16 } from "../../src/adapters/iaz/codec.js"
import { documentStream, mainStream } from "../../src/adapters/iaz/quantities.js"

export function archive(files: Map<string, Buffer>) {
  let offset = 0
  const content: Buffer[] = [], directory: Buffer[] = []
  for (const [key, data] of files) {
    const name = Buffer.from(key)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    content.push(local, name, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(20, 4)
    local.copy(central, 6, 4)
    central.writeUInt32LE(offset, 42)
    directory.push(central, name)
    offset += local.length + name.length + data.length
  }
  const index = Buffer.concat(directory)
  return Buffer.concat([...content, index, ints(0x06054b50, 0), u16(files.size), u16(files.size),
    ints(index.length, offset), u16(0)])
}

interface Contents {
  shapes: Buffer[]
  links: Buffer[]
  records: Buffer[]
  xml: string
  attribute?: Buffer
  manager?: Buffer
  clip?: string
  background?: string
}

export interface FixtureOptions {
  contents?: Contents
  name?: string
  area?: string
  scale?: string
  shift?: number
  badStructure?: boolean
  doctype?: boolean
  corrupt?: boolean
}

// 最小结构只用于测试存取、关联与拒写。原生客户端重开另用本地项目核对。
export function fixture({ name = "车间", area = "夹层", scale = "1:1", shift = 0,
  contents = { shapes: [], links: [], records: [], xml: "" }, badStructure, doctype, corrupt }: FixtureOptions = {}) {
  const blank = Buffer.alloc
  const owner = newId("test-project", name)
  const sheet = newId(owner, "test-sheet")
  const entry = "PsGcl_" + owner.slice(1, -1)
  const corners = floats(shift, shift, shift + 10000, shift, shift + 10000, shift + 6000, shift, shift + 6000)
  const field = text(area)
  const region = blank(781 + field.length * 2)
  ints(1001).copy(region)
  field.copy(region, 14)
  const position = 14 + field.length
  ints(1011).copy(region, position + 5)
  ints(4, 4, 4).copy(region, position + 45)
  corners.copy(region, position + 57)
  const packet = text('<?xml version="1.0" encoding="gb2312"?><PsDataPacket Domain="通风空调工程"></PsDataPacket>\r\n')
  const tx = join(text("TXMODEL"), ints(2014), text(name), ints(0), text("TXMD1"), blank(32),
    text(sheet.slice(1, -1)), blank(83), ints(1000), blank(18), ints(contents.shapes.length), ...contents.shapes,
    blank(178), packet, ints(contents.links.length), ...contents.links,
    ints(0, 1000), blank(14), ints(1), region, ints(1000, 1), blank(6), text(newId(owner, "view")), text(contents.background ? "workshop.dwg" : "base"),
    blank(18), text("mm"), text(scale), blank(4), ints(1000), blank(18), ints(1000), blank(14),
    ints(contents.records.length), ...contents.records, text(), blank(3), ints(-1, 0))
  const compressed = deflateSync(tx)
  const main = join(ints(8000), text("DEFPS"), ints(1000), text(name), blank(25), text("TABLECOUNT=1\r\n"),
    blank(8), text(owner.slice(1, -1)), u16(0), ints(1, 1, 2102, compressed.length), compressed)
  const declaration = doctype ? "<!DOCTYPE PsDataPacket>" : ""
  const shared = declaration + "<PsDataPacket><UniqueID>" + owner + "</UniqueID><ShareTblList><FDataList>" +
    "<TShareTblRec><UniqueID>" + sheet + "</UniqueID><TblName>" + name +
    "</TblName><ShareJsxmList><FDataList>" + contents.xml + "</FDataList></ShareJsxmList></TShareTblRec></FDataList></ShareTblList></PsDataPacket>"
  const files = new Map([
    ["Ps_GclDataIndex", Buffer.from(entry)], [entry, encode(shared)],
    [mainStream, badStructure ? Buffer.alloc(20) : main], ["payload", Buffer.from("unrelated")],
  ])
  if (contents.attribute) {
    const attr = deflateSync(contents.attribute)
    const index = contents.manager ? deflateSync(contents.manager) : undefined
    const count = index ? 2 : 1
    files.set(documentStream, join(blank(125), ints(count, count, 2109, attr.length), attr,
      index ? join(ints(609, index.length), index) : blank(0)))
  }
  if (contents.background) {
    const drawing = deflateSync(join(ints(1011), blank(10), text("workshop.dwg"), text(contents.background)))
    files.set(Buffer.alloc(16, 1).toString("base64"), join(ints(drawing.length), drawing))
    if (contents.clip) {
      const part = deflateSync(join(ints(1011), blank(10), text(), text(area), text("B2"), text("B3"), text("B4")))
      files.set(contents.clip, join(ints(part.length), part))
    }
  }
  const raw = archive(files)
  if (corrupt) raw[30 + "Ps_GclDataIndex".length] ^= 1
  return raw
}
