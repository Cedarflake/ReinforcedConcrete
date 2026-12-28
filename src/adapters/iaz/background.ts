import { inflateSync } from "node:zlib"

import type { Archive } from "./archive.js"
import { encode, ensure, field, int, mib, text } from "./codec.js"

export function embedded(archive: Archive, name: string) {
  const entries = archive.names().filter(k => k.length === 24 && k.endsWith("=="))
  ensure(entries.length > 0 && entries.length <= 32, "没有可唯一核对的内嵌图")
  let found: Buffer | undefined
  let budget = 128 * mib
  for (const entry of entries) {
    const packed = archive.read(entry, 64 * mib)
    if (packed.length <= 4 || int(packed, 0) !== packed.length - 4) continue
    ensure(budget > 0, "底图解压量过大")
    const data = inflateSync(packed.subarray(4), { maxOutputLength: budget })
    budget -= data.length
    if (data.length < 16 || int(data, 0) !== 1011 || field(data, 14)[0] !== name) continue
    ensure(!found, "内嵌图名称重复")
    found = data
  }
  ensure(found && /\.dwg$/i.test(name), "未找到与工程一致的内嵌图")
  return found
}

interface Board {
  name: string
  handles: string[]
}
export function pairClips(baseline: Archive, template: Archive, boards: Board[]) {
  const original = new Set(baseline.names())
  const extra = template.names().filter(name => !original.has(name))
  ensure(extra.length === boards.length && boards.length > 0 && boards.length <= 31, "分区数量与标定样本的新增底图不一致")
  let budget = 128 * mib
  const result = new Map<string, string>()
  for (const stream of extra) {
    ensure(/^[A-Za-z0-9_+-]{22}==$/.test(stream), "标定样本含有未知的附加文件")
    const packed = template.read(stream, 64 * mib)
    ensure(int(packed, 0) === packed.length - 4 && budget > 0, "分区底图数据不完整或过大")
    const data = inflateSync(packed.subarray(4), { maxOutputLength: budget })
    budget -= data.length
    ensure(int(data, 0) === 1011, "分区底图版本未识别")
    const matches = boards.filter(board => data.includes(encode(board.name)) && board.handles.length > 0 &&
      board.handles.every(handle => data.includes(text(handle))))
    ensure(matches.length === 1 && !result.has(matches[0].name), "分区名和中心线句柄不能唯一匹配底图")
    result.set(matches[0].name, stream)
  }
  return boards.map(({ name: area }) => {
    const stream = result.get(area)
    ensure(stream, "缺少分区底图 " + area)
    return { area, stream }
  })
}
