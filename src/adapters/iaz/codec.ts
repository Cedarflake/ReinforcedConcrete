import { createHash } from "node:crypto"
import { deflateSync, inflateSync } from "node:zlib"

import iconv from "iconv-lite"

import type { Point } from "../../contracts/model.js"

export const mib = 1024 * 1024
export const empty = Buffer.alloc(0)
export const join = (...parts: Uint8Array[]) => Buffer.concat(parts)
export class UnknownLayout extends Error {}
export function ensure(value: unknown, message: string): asserts value {
  if (!value) throw new UnknownLayout(message)
}

export function span(bytes: Buffer, offset: number, length: number) {
  ensure(Number.isSafeInteger(offset) && Number.isSafeInteger(length) &&
    offset >= 0 && length >= 0 && offset + length <= bytes.length, "工程记录长度不匹配")
  return bytes.subarray(offset, offset + length)
}

export const int = (b: Buffer, p: number) => span(b, p, 4).readInt32LE()
export const word = (b: Buffer, p: number) => span(b, p, 2).readUInt16LE()
export function real(b: Buffer, p: number) {
  const value = span(b, p, 8).readDoubleLE()
  ensure(Number.isFinite(value) && Math.abs(value) <= 1e10, "坐标或数量值超出范围")
  return value
}
export const point = (b: Buffer, p: number): Point => [real(b, p), real(b, p + 8)]

export function ints(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((v, i) => bytes.writeInt32LE(v, 4 * i))
  return bytes
}
export function u16(n: number) {
  const bytes = Buffer.alloc(2)
  bytes.writeUInt16LE(n)
  return bytes
}
export function floats(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 8)
  values.forEach((v, i) => bytes.writeDoubleLE(v, 8 * i))
  return bytes
}

export function encode(value: string) {
  const bytes = iconv.encode(value, "gbk")
  ensure(iconv.decode(bytes, "gbk") === value, "工程字符集无法保存该文字")
  return bytes
}
export function decode(bytes: Buffer) {
  const value = iconv.decode(bytes, "gbk")
  ensure(!value.includes("\ufffd") && !value.includes("\0"), "无法还原工程中的文本")
  return value
}
export function field(bytes: Buffer, pos: number): [string, number] {
  const length = word(bytes, pos)
  const end = pos + 2 + length
  if (!length) return ["", end]
  ensure(bytes[end] === 0, "工程文本字段不完整")
  return [decode(span(bytes, pos + 2, length)), end + 1]
}
export function text(value = "") {
  const bytes = encode(value)
  ensure(bytes.length <= 65535 && !value.includes("\0"), "文字过长或包含空字符")
  return bytes.length ? join(u16(bytes.length), bytes, Buffer.alloc(1)) : u16(0)
}
export function unique(data: Buffer, pattern: Buffer) {
  const first = data.indexOf(pattern)
  ensure(first >= 0 && data.indexOf(pattern, first + 1) < 0, "找不到唯一的对应记录")
  return first
}

export function guid(value: string) {
  const key = value.startsWith("{") && value.endsWith("}") ? value.slice(1, -1) : value
  ensure(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key), "工程记录标识无效")
  return "{" + key.toUpperCase() + "}"
}
function reorder(bytes: Buffer) {
  bytes.subarray(0, 4).reverse()
  bytes.subarray(4, 6).reverse()
  bytes.subarray(6, 8).reverse()
  return bytes
}
export const uuidBytes = (value: string) => reorder(Buffer.from(guid(value).slice(1, -1).replaceAll("-", ""), "hex"))
export function uuidAt(bytes: Buffer, offset: number) {
  const s = reorder(Buffer.from(span(bytes, offset, 16))).toString("hex")
  return guid([s.slice(0, 8), s.slice(8, 12), s.slice(12, 16), s.slice(16, 20), s.slice(20)].join("-"))
}
export function newId(scope: string, name: string) {
  const bytes = createHash("sha256").update(scope).update("\0").update(name).digest().subarray(0, 16)
  bytes[7] = (bytes[7] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  return uuidAt(bytes, 0)
}

export interface Patch {
  offset: number
  length: number
  value: Buffer
}
export function splice(data: Buffer, edits: Patch[]) {
  const pieces: Buffer[] = []
  let cursor = 0
  for (const { offset, length, value } of [...edits].sort((a, b) => a.offset - b.offset)) {
    ensure(offset >= cursor && length >= 0 && offset + length <= data.length, "待更新的位置重叠或超出范围")
    pieces.push(data.subarray(cursor, offset), value)
    cursor = offset + length
  }
  return Buffer.concat([...pieces, data.subarray(cursor)])
}

export interface Block {
  tag: number
  offset: number
  length: number
  data: Buffer
}
export function blocks(data: Buffer, offset: number, types: number[], strict = true) {
  const count = int(data, offset)
  ensure(count >= 1 && count <= 1024 && int(data, offset + 4) === count, "内部表计数异常")
  const result: Block[] = []
  let cursor = offset + 8, budget = 64 * mib
  for (let index = 0; index < count; index++) {
    const tag = int(data, cursor), length = int(data, cursor + 4)
    ensure(length > 0 && cursor + 8 + length <= data.length, "内部表越界")
    if (types.includes(tag)) {
      ensure(budget > 0, "解压后的图纸表超过上限")
      const decoded: unknown = inflateSync(span(data, cursor + 8, length), { maxOutputLength: budget, info: true })
      ensure(typeof decoded === "object" && decoded && "buffer" in decoded && Buffer.isBuffer(decoded.buffer) &&
        "engine" in decoded && decoded.engine && typeof decoded.engine === "object" &&
        "bytesWritten" in decoded.engine && decoded.engine.bytesWritten === length, "内部压缩表尾部有未识别内容")
      result.push({ tag, offset: cursor, length: length + 8, data: decoded.buffer })
      budget -= decoded.buffer.length
    }
    cursor += length + 8
  }
  ensure(!strict || cursor === data.length, "主工程尾部有未识别的记录")
  return result
}
export function replaceBlock(block: Block, data: Buffer): Patch {
  const compressed = deflateSync(data, { level: 1 })
  return { offset: block.offset, length: block.length, value: join(ints(block.tag, compressed.length), compressed) }
}

export function drawingBlocks(main: Buffer, owner: string) {
  const [kind, version] = field(main, 4)
  ensure(int(main, 0) === 8000 && kind === "DEFPS" && int(main, version) === 1000, "主工程版本不匹配")
  const [, titleEnd] = field(main, version + 4)
  const [index, end] = field(main, titleEnd + 25)
  const [key, pos] = field(main, end + 8)
  ensure(guid(key) === owner && word(main, pos) === 0 && index === "TABLECOUNT=" + int(main, pos + 2) + "\r\n",
    "主工程目录或共享表标识不匹配")
  return blocks(main, pos + 2, [2102])
}
export function identify(data: Buffer) {
  const [kind, pos] = field(data, 0)
  const [title, after] = field(data, pos + 4)
  const [version, next] = field(data, after + 4)
  ensure(kind === "TXMODEL" && int(data, pos) === 2014 && int(data, after) === 0 && version === "TXMD1",
    "只支持 TXMODEL 2014 图纸表写入")
  const [key, end] = field(data, next + 32)
  return { id: guid(key), title, end }
}
