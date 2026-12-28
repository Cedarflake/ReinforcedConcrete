import { createHash } from "node:crypto"
import { lstatSync, readFileSync, writeFileSync } from "node:fs"

function dataset() {
  return JSON.parse(readFileSync(new URL("../../examples/site.json", import.meta.url), "utf8"))
}

function memoryStore(limit) {
  const values = new Map()
  return {
    read(key) {
      const json = values.get(key)
      return json === undefined ? null : JSON.parse(json)
    },
    save(key, value) {
      const json = JSON.stringify(value)
      if (values.has(key)) {
        if (values.get(key) !== json) throw new Error("同一编号对应不同内容")
        return false
      }
      if (values.size >= limit) throw new Error("会话已满，请记录需要的结果后开启新会话")
      if (Buffer.byteLength(json) > 1024 * 1024) throw new Error("模型或计划过大，请按区域分批")
      values.set(key, json)
      return true
    },
  }
}

export function localPorts() {
  return {
    readExample: dataset,
    versions: memoryStore(24),
    plans: memoryStore(24),
    fingerprint: text => createHash("sha256").update(text).digest("hex"),
  }
}

function readInput(file) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > 1048576) throw new Error("请使用 1 MiB 以内的普通 JSON 文件")
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
  } catch {
    throw new Error("无法解析输入，请检查 JSON 格式")
  }
}

function createFile(file, model) {
  if (!file.toLowerCase().endsWith(".json")) throw new Error("请给副本使用 .json 扩展名")
  const json = JSON.stringify(model) + "\n"
  if (Buffer.byteLength(json) > 1048576) throw new Error("副本超过 1 MiB，请按区域分批")
  try {
    writeFileSync(file, json, { flag: "wx", mode: 0o600 })
  } catch (error) {
    if (error.code === "EEXIST") throw new Error("目标文件已存在，原文件已保留。请为副本换个名称")
    throw new Error("无法新建副本，请检查目标目录和写入权限")
  }
}

export const jsonFiles = { readInput, createFile }
