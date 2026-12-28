#!/usr/bin/env node
import { createLocalSession, openTools } from "./runtime.js"
import type { RuntimeOptions } from "./runtime.js"
import { jsonFiles, readJson } from "./src/adapters/local.js"
import { calibrationFile, initialProfile, schema } from "./src/adapters/profile.js"
import { command } from "./src/interfaces/cli.js"
import { serve } from "./src/interfaces/stdio.js"

async function request(file?: string) {
  if (!file) return {}
  if (file !== "-") return jsonFiles.readInput(file)
  const chunks: Buffer[] = []
  let length = 0
  for await (const data of process.stdin as AsyncIterable<unknown>) {
    if (!Buffer.isBuffer(data) || (length += data.length) > 1024 * 1024)
      throw new Error("请通过标准输入提供至多 1 MiB 的 JSON")
    chunks.push(data)
  }
  return readJson(Buffer.concat(chunks))
}

async function main(args: string[]) {
  const options: RuntimeOptions = {}
  while (args[0] === "--projects" || args[0] === "--profile" || args[0] === "--extension") {
    const opt = args.shift(), value = args.shift()
    if (!value || value.startsWith("--")) throw new Error("启动选项需要一个绝对路径")
    if (opt === "--projects" && !options.projects) options.projects = value
    else if (opt === "--profile" && !options.profile) options.profile = value
    else if (opt === "--extension" && !options.extension) options.extension = value
    else throw new Error("请勿重复传入启动选项")
  }
  if (args.length === 1 && args[0] === "--stdio") {
    const server = await openTools(options)
    await serve(server.tools, server.call)
    return
  }
  if (options.extension) throw new Error("本机扩展只用于标准流模式")
  if (args[0] === "schema" && args.length <= 2) {
    process.stdout.write(JSON.stringify(schema(args[1]), null, 2) + "\n")
    return
  }
  if (args[0] === "calibrate" && args.length === 3) {
    if (!options.projects || options.profile) throw new Error("请用 --projects 选择标定工程所在目录")
    const result = calibrationFile(options.projects, args[1], args[2])
    process.stdout.write(JSON.stringify(result, null, 2) + "\n")
    return
  }
  if (args[0] === "init" && args.length === 1) {
    if (!options.projects || options.profile) throw new Error("为本地目录生成初始配置只需 --projects 和目录绝对路径")
    process.stdout.write(JSON.stringify(initialProfile(options.projects), null, 2) + "\n")
    return
  }
  const session = createLocalSession(options.projects, options.profile)
  if (args[0] === "tools" && args.length === 1) {
    process.stdout.write(JSON.stringify(session.tools) + "\n")
  } else if (args[0] === "call" && args.length >= 2 && args.length <= 3) {
    const result = session.dispatch(args[1], await request(args[2]))
    process.stdout.write(JSON.stringify(result) + "\n")
  } else process.stdout.write(command(session.call, args, jsonFiles) + "\n")
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  const message = error instanceof Error && !("code" in error) ? error.message : "文件操作失败，请检查本地路径、权限和文件内容"
  process.stderr.write(message + "\n")
  process.exitCode = 1
}
