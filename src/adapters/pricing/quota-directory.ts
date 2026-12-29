import type { QuotaEntry } from "../../contracts/site-ports.js"
import { ensure, mib, span, word } from "../binary.js"
import { ReadArchive } from "../read-archive.js"

export function readQuotaDirectory(input: Uint8Array): QuotaEntry[] {
  const bytes = new ReadArchive(input).read("_DeFL.dat", 8 * mib)
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let pos = 0
  function marker(value: number, size: number) {
    ensure(word(bytes, pos) === value && span(bytes, pos + 2, size - 2).every(v => v === 0), "定额目录格式不支持")
    pos += size
  }
  function uint() {
    const n = span(bytes, pos, 4).readUInt32LE()
    pos += 4
    return n
  }
  function field(readText = false) {
    const n = word(bytes, pos)
    pos += 2
    if (!n) return ""
    const data = span(bytes, pos, n)
    pos += n
    ensure(bytes[pos++] === 0, "定额目录字段边界异常")
    return readText ? decoder.decode(data).trim() : ""
  }

  marker(10000, 18)
  const count = uint()
  ensure(count > 0 && count <= 100000 && count * 36 <= bytes.length - pos, "定额目录记录数异常")
  const ids = new Set<number>()
  const entries: QuotaEntry[] = []
  for (let i = 0; i < count; i++) {
    marker(10001, 14)
    const recordId = uint(), depth = uint()
    ensure(recordId > 0 && !ids.has(recordId) && depth <= 32, "定额目录编号重复或层级异常")
    ids.add(recordId)
    const title = field(true)
    field()
    const range = field(true)
    for (let j = 0; j < 4; j++) field()
    ensure(title && title.length <= 512 && range.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(title + range),
      "定额目录标题或编号范围异常")
    entries.push({ recordId, depth, title, range })
  }
  ensure(pos === bytes.length, "定额目录存在未识别的尾部数据")
  return entries
}
