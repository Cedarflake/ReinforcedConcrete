import { floats, ints, join, newId, text, u16, uuidBytes } from "../../src/adapters/iaz/codec.js"
import { recordXml } from "../../src/adapters/iaz/quantities.js"
import { record } from "../../src/adapters/iaz/records.js"
import { fixture } from "./fixture.js"

const blank = Buffer.alloc
const id = (name: string) => newId("mock-zone", name)
const system = id("ventilation")
const zone = "夹层"
const drawingTag = text("_Ps_AzGclModel_")

function device() {
  const tag = id("device")
  const shape = blank(602)
  join(u16(0x40d9), ints(1046, 1), blank(8), text(tag), blank(6), drawingTag).copy(shape)
  const xy = floats(765, 671)
  xy.copy(shape, 439)
  const handle = text("AF")
  const tail = 117 + handle.length + text(tag).length
  const link = blank(tail + 107)
  join(ints(1006, 1), blank(10), ints(1), u16(0), Buffer.from([11]), xy, xy).copy(link)
  join(handle, text(tag)).copy(link, 117)
  ints(1008).copy(link, tail + 2)
  for (const offset of [16, 20, 46]) text("1").copy(link, tail + offset)
  ints(1000).copy(link, tail + 75)
  const row = { UniqueID: id("fan"), Xmmc: "送风机", Dw: "台", Qy: zone, Jss: "1", Gcl: "1" }
  const item = record({ number: 1, ordinal: 1, kind: "point", depth: 1, indices: [1], row, view: floats(20, 40, 200) })
  return { shape, link, item, xml: recordXml(row) }
}

// 三条独立的 1 m 风管分成两个规格，保留节点和识别线两套表示，以便单独模拟错配。
export function ventilationFixture(fault?: "dimension" | "root" | "reverse" | "drawing", complete = false) {
  const fan = device()
  const header = join(u16(0x3e99), ints(1020), blank(12), text(id("label")), blank(22),
    text("通风系统:" + zone), blank(118), text(system), blank(4))
  const shapes = [fan.shape, header], links = [fan.link], records = [fan.item]
  const cad: Buffer[] = [], nodes: Buffer[] = []
  let xml = fan.xml
  const samples = [
    { width: 200, height: 150, indices: [2, 3], amount: "1.4" },
    { width: 1000, height: 250, indices: [4], amount: "2.5" },
  ]
  for (const [i, { width, height, indices, amount }] of samples.entries()) {
    const number = i + 2
    const spec = width + "×" + height
    const term = "1*2*(" + width / 1000 + "+" + height / 1000 + ")"
    const expr = "(" + term + ")" + (indices.length === 2 ? "*2" : "")
    const row = { UniqueID: id("row-" + i), Xmmc: "送风管", Flm: "风管", Gg: spec, Cz: "钢板",
      Dw: "m2", Gcl: amount, Jss: expr, Qy: zone }
    xml += recordXml(row)
    records.push(record({ number, ordinal: number, row, indices, depth: 1, system, grade: "A", kind: "duct" }))
    for (const serial of indices) {
      const mark = id("duct-" + serial), edge = id("edge-" + serial)
      const y = serial * 500, xy = floats(100, y, 1100, y)
      const shape = blank(338)
      join(u16(0x40da), ints(1046, serial), blank(8), text(mark), blank(6), drawingTag).copy(shape)
      join(u16(0x3e81), ints(1011)).copy(shape, 97)
      xy.copy(shape, 139)
      shapes.push(shape)
      const head = blank(176)
      join(ints(1006, serial), blank(10), ints(number), u16(0), Buffer.from([3]), xy).copy(head)
      text(mark).copy(head, 119)
      ints(1008).copy(head, 162)
      const aux = text("0[缺]" + term.slice(1))
      links.push(join(head, text(term), text("1"), text(String(width / 1000)), text(String(height / 1000)),
        blank(14), text("3"), text("0"), blank(4), aux, blank(6), aux, text(edge), blank(3),
        text(), text(), text(), text(), ints(1000), blank(28)))
      cad.push(join(u16(0x3e81), ints(1011), blank(12), text("B" + serial), blank(4),
        text(spec.replace("×", "*")), blank(6), floats(width), u16(0), fault === "drawing" ? floats(101, y, 1100, y) : xy))
      for (const reverse of [0, 1]) {
        const source = nodes.length
        const isRoot = !reverse && !(fault === "root" && serial === 2)
        const pt = floats(reverse ? 1100 : 100, y)
        nodes.push(join(ints(1014, source, 0), u16(Number(isRoot)), isRoot ? uuidBytes(id("root-" + serial)) : blank(0),
          pt, ints(0, 1, source + (reverse ? -1 : 1)), floats(0), ints(fault === "reverse" ? 0 : reverse),
          floats(width, fault === "dimension" && reverse ? height + 5 : height), ints(0), blank(14), text("默认高度"),
          text(edge), ints(isRoot ? 11 : 0, 0, serial - 1, 0, 0), pt, floats(0, 1), blank(20)))
      }
    }
  }
  const attribute = join(ints(2114), blank(10), uuidBytes(system), blank(26), ints(cad.length), ...cad, ints(1000),
    blank(14), ints(nodes.length), ...nodes, blank(209), ints(3), text(zone))
  if (!complete) return fixture({ contents: { shapes, links, records, xml, attribute } })
  const styles = samples.map((s, i) => join(ints(1002), blank(10), u16(0x301), ints(i + 1, 1, 0, 0, -1),
    blank(1), text(s.width + "*" + s.height)))
  const full = join(text(".DOCATR"), blank(288), ints(1), attribute, ints(1001), blank(10), ints(1, 1),
    floats(3000), text(id("floor")), blank(44), ints(0, 1002), blank(392), ints(styles.length), ...styles, ints(1000), blank(128))
  const manager = join(blank(91), ints(1, 1002), blank(26), text(zone), ints(1), blank(1), text("1:1"), ints(0, 1), blank(34))
  return fixture({ contents: { shapes, links, records, xml, attribute: full, manager,
    background: "workshop", clip: testClip } })
}

export const testClip = Buffer.alloc(16, 2).toString("base64")

export function cleanEquipment(background = "workshop") {
  const fan = device()
  return fixture({ contents: { shapes: [fan.shape], links: [fan.link], records: [fan.item], xml: fan.xml,
    background, attribute: join(text(".DOCATR"), blank(288), ints(0)) } })
}
