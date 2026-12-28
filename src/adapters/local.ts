import { createHash } from "node:crypto"
import { closeSync, constants, existsSync, fstatSync, linkSync, lstatSync, mkdtempSync, openSync, readFileSync,
  readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, isAbsolute, join, resolve } from "node:path"

import { checked, project } from "../contracts/model.js"
import type { JsonFiles, MemoryPorts, Store, Workspace } from "../contracts/ports.js"
import { canonical } from "../domain/revisions.js"

const mib = 1024 * 1024
export const digest = (input: string | Uint8Array) => createHash("sha256").update(input).digest("hex")

export function memoryStore<T>(limit = 24): Store<T> {
  const values = new Map<string, T>()
  return {
    read(key) {
      return structuredClone(values.get(key))
    },
    save(key, value) {
      const json = JSON.stringify(canonical(value))
      if (values.has(key)) {
        if (JSON.stringify(canonical(values.get(key))) !== json) throw new Error("同一编号对应不同内容")
        return
      }
      if (values.size >= limit) throw new Error("会话已满，请记录需要的结果后开启新会话")
      if (Buffer.byteLength(json) > mib) throw new Error("模型或计划过大，请按区域分批")
      values.set(key, structuredClone(value))
    },
  }
}

export function readJson(input: Uint8Array) {
  try {
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input))
    return data
  } catch {
    throw new Error("无法解析输入，请检查 JSON 格式和编码")
  }
}

export function localPorts(): MemoryPorts {
  return {
    readExample: () => checked(project, readJson(readFileSync(new URL("../../../examples/site.json", import.meta.url)))),
    versions: memoryStore(),
    plans: memoryStore(),
    fingerprint: digest,
  }
}

export function regularFile(path: string, limit: number) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info?.isFile() || info.isSymbolicLink() || info.size > limit || info.size === 0)
    throw new Error("文件不存在、为空、超出大小上限或不是普通文件")
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const actual = fstatSync(fd)
    if (!actual.isFile() || actual.dev !== info.dev || actual.ino !== info.ino || actual.size !== info.size)
      throw new Error("读取前文件已变化")
    const bytes = readFileSync(fd)
    if (bytes.length !== info.size || actual.mtimeMs !== fstatSync(fd).mtimeMs) throw new Error("读取期间文件已变化")
    return bytes
  } finally {
    closeSync(fd)
  }
}

export const jsonFiles: JsonFiles = {
  readInput: file => readJson(regularFile(file, mib)),
  createFile(file, model) {
    if (!file.toLowerCase().endsWith(".json")) throw new Error("请给副本使用 .json 扩展名")
    const json = JSON.stringify(model) + "\n"
    if (Buffer.byteLength(json) > mib) throw new Error("副本超过 1 MiB，请按区域分批")
    try {
      writeFileSync(file, json, { flag: "wx", mode: 0o600 })
    } catch {
      if (existsSync(file)) throw new Error("目标文件已存在，原文件已保留。请为副本换个名称")
      throw new Error("无法新建副本，请检查目标目录和写入权限")
    }
  },
}

function safeName(name: string) {
  return !!name && name.length <= 210 && !name.startsWith(".") && name.trim() === name &&
    basename(name) === name && !/[\\/:*?"<>|\u0000-\u001f]/u.test(name) && !name.endsWith(".") &&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(name)
}

export function directory(path: string): Workspace {
  const root = resolve(path)
  const stamp = lstatSync(root, { throwIfNoEntry: false })
  if (!isAbsolute(path) || !stamp?.isDirectory() || stamp.isSymbolicLink())
    throw new Error("请用 --projects 指定现有本地工程目录的绝对路径")
  const initial = realpathSync(root)
  function guard() {
    const now = lstatSync(root, { throwIfNoEntry: false })
    if (!now?.isDirectory() || now.ino !== stamp?.ino || now.dev !== stamp.dev || realpathSync(root) !== initial)
      throw new Error("工程目录已变化，请重新启动")
  }
  function location(name: string) {
    guard()
    if (!safeName(name)) throw new Error("请只传工程目录中的文件名")
    return join(root, name)
  }
  function read(file: string, limit: number) {
    const target = location(file)
    const info = lstatSync(target, { throwIfNoEntry: false })
    if (!info?.isFile() || info.nlink !== 1 || realpathSync(target) !== join(initial, file))
      throw new Error("仅能读取指定目录中的普通文件，请检查文件名、大小写和链接")
    return regularFile(target, limit)
  }
  return {
    digest,
    read,
    candidates() {
      guard()
      const files = readdirSync(root, { withFileTypes: true })
      if (files.length > 10000) throw new Error("目录中文件过多，请单独建立工程目录")
      return files.flatMap(entry => {
        if (!entry.isFile() || !safeName(entry.name)) return []
        const info = lstatSync(join(root, entry.name), { throwIfNoEntry: false })
        return info?.isFile() && info.nlink === 1 ? [{ file: entry.name, size: info.size }] : []
      }).sort((a, b) => a.file.localeCompare(b.file))
    },
    publish(file, data) {
      const target = location(file)
      const reuse = () => {
        if (digest(read(file, Math.max(data.byteLength, mib))) !== digest(data))
          throw new Error("副本名称已占用，保留原文件。请检查已有副本")
        return false
      }
      if (existsSync(target)) return reuse()
      const dir = mkdtempSync(join(root, ".stage-"))
      const pending = join(dir, "data")
      try {
        writeFileSync(pending, data, { mode: 0o600, flag: "wx" })
        if (digest(regularFile(pending, data.byteLength)) !== digest(data)) throw new Error("临时副本写入不完整")
        guard()
        try {
          linkSync(pending, target)
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "EEXIST") return reuse()
          throw new Error("副本未发布，请检查写入权限或换用支持硬链接的本地磁盘")
        }
        return true
      } finally {
        if (existsSync(pending)) unlinkSync(pending)
        rmdirSync(dir)
      }
    },
  }
}
