import { crc32, deflateRawSync, inflateRawSync } from "node:zlib"

import { ensure, join, mib, span, word } from "./codec.js"

interface Entry {
  name: string
  central: Buffer
  local: Buffer
  payload: Buffer
  descriptor: Buffer
  crc: number
  size: number
  method: number
}

const uint = (b: Buffer, offset: number) => span(b, offset, 4).readUInt32LE()
const maxFile = 128 * mib
function endRecord(bytes: Buffer) {
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65557); index--) {
    if (uint(bytes, index) === 0x06054b50 && index + 22 + word(bytes, index + 20) === bytes.length) return index
  }
  throw new Error("未找到有效的工程文件目录")
}

// 仅处理单卷普通 ZIP。所有条目只在内存读取，不将内部文件名用作系统路径。
export class Archive {
  private readonly entries = new Map<string, Entry>()
  private readonly end: Buffer
  constructor(input: Uint8Array) {
    ensure(input.byteLength <= maxFile, "工程超过 128 MiB")
    const data = Buffer.from(input.buffer, input.byteOffset, input.byteLength)
    const end = endRecord(data)
    this.end = data.subarray(end)
    const count = word(data, end + 10)
    const start = uint(data, end + 16)
    ensure(uint(data, end + 4) === 0 && count === word(data, end + 8) && count > 0 && count <= 4096 &&
      start + uint(data, end + 12) === end, "工程包卷号或目录大小异常")
    const names = new Set<string>(), spans: Array<[number, number]> = []
    let pos = start, total = 0
    for (let i = 0; i < count; i++) {
      ensure(uint(data, pos) === 0x02014b50 && word(data, pos + 34) === 0, "工程包目录损坏")
      const flags = word(data, pos + 8), method = word(data, pos + 10)
      const crc = uint(data, pos + 16), size = uint(data, pos + 24), packed = uint(data, pos + 20)
      const n = word(data, pos + 28), local = uint(data, pos + 42)
      const header = span(data, pos, 46 + n + word(data, pos + 30) + word(data, pos + 32))
      const nameBytes = header.subarray(46, 46 + n), name = nameBytes.toString("latin1")
      total += size
      ensure(n > 0 && !name.includes("\0") && !names.has(name.toLowerCase()), "工程包中有重名条目或无效名称")
      ensure((flags & ~0x080e) === 0 && [0, 8].includes(method), "仅接受未加密的普通工程文件")
      ensure(size <= maxFile && total <= 256 * mib && (method !== 0 || size === packed), "工程包解压大小异常")
      names.add(name.toLowerCase())
      ensure(uint(data, local) === 0x04034b50 && word(data, local + 6) === flags && word(data, local + 8) === method &&
        word(data, local + 26) === n && span(data, local + 30, n).equals(nameBytes), "工程包内外目录不一致")
      const localHead = span(data, local, 30 + n + word(data, local + 28))
      const offset = local + localHead.length
      const descriptor = span(data, offset + packed, !(flags & 8) ? 0 : uint(data, offset + packed) === 0x08074b50 ? 16 : 12)
      const fields = descriptor.length ? descriptor.subarray(-12) : localHead.subarray(14, 26)
      ensure(fields.equals(header.subarray(16, 28)), "工程数据长度或校验字段不匹配")
      spans.push([local, offset + packed + descriptor.length])
      this.entries.set(name, { name, central: header, local: localHead, payload: span(data, offset, packed),
        descriptor, size, crc, method })
      pos += header.length
    }
    ensure(pos === end, "工程包目录长度不符")
    let cursor = 0
    for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) {
      ensure(cursor === a && b <= start, "工程包有重叠或未知的数据块")
      cursor = b
    }
    ensure(cursor === start, "工程包含未识别的尾部数据")
  }

  names() {
    return [...this.entries.keys()]
  }

  read(name: string, limit = maxFile) {
    const entry = this.entries.get(name)
    ensure(entry && entry.size <= limit, "缺少对应的数据流或超过大小上限")
    const decoded = entry.method ? inflateRawSync(entry.payload, { maxOutputLength: Math.max(1, entry.size) }) : entry.payload
    ensure(decoded.length === entry.size && crc32(decoded) === entry.crc, "工程数据流校验未通过")
    return decoded
  }

  withUpdates(replacements: Map<string, Buffer>, clips?: { source: Archive; states: Map<string, boolean> }) {
    const entries = new Map(this.entries)
    if (clips) {
      for (const [key, wanted] of clips.states) {
        const reference = clips.source.entries.get(key)
        ensure(reference && /^[A-Za-z0-9_+-]{22}==$/.test(key) && !replacements.has(key),
          "只允许同步同一工程已登记的分区底图")
        if (entries.has(key)) ensure(this.read(key).equals(clips.source.read(key)), "同名分区底图已变化")
        if (wanted) entries.set(key, reference)
        else entries.delete(key)
      }
    }
    ensure([...replacements.keys()].every(k => this.entries.has(k)), "只允许更新现有数据流")
    const parts: Buffer[] = [], directory: Buffer[] = []
    let offset = 0
    for (const entry of entries.values()) {
      const update = replacements.get(entry.name)
      let { local, payload, descriptor } = entry
      const header = Buffer.from(entry.central)
      header.writeUInt32LE(offset, 42)
      if (update) {
        local = Buffer.from(local)
        payload = entry.method ? deflateRawSync(update, { level: 3 }) : update
        header.writeUInt32LE(crc32(update), 16)
        header.writeUInt32LE(payload.length, 20)
        header.writeUInt32LE(update.length, 24)
        const lengths = header.subarray(16, 28)
        if (descriptor.length) {
          descriptor = join(descriptor.subarray(0, -12), lengths)
          local.fill(0, 14, 26)
        } else lengths.copy(local, 14)
      }
      parts.push(local, payload, descriptor)
      directory.push(header)
      offset += local.length + payload.length + descriptor.length
      ensure(offset <= maxFile, "生成的工程超过上限")
    }
    const end = Buffer.from(this.end)
    end.writeUInt16LE(entries.size, 8)
    end.writeUInt16LE(entries.size, 10)
    end.writeUInt32LE(directory.reduce((n, part) => n + part.length, 0), 12)
    end.writeUInt32LE(offset, 16)
    const out = Buffer.concat([...parts, ...directory, end])
    const check = new Archive(out)
    for (const name of entries.keys()) {
      const source = this.entries.has(name) ? this : clips?.source
      ensure(source && check.read(name).equals(replacements.get(name) ?? source.read(name)), "副本回读流内容不同")
    }
    return out
  }
}
