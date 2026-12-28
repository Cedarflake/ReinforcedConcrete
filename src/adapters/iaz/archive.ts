import { crc32, deflateRawSync } from "node:zlib"

import { ReadArchive } from "../read-archive.js"
import { ensure, join, mib } from "./codec.js"

const maxFile = 128 * mib

export class Archive extends ReadArchive {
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
