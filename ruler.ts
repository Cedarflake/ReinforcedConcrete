#!/usr/bin/env node
import { join } from "node:path"
import { createInterface } from "node:readline/promises"

import { createLocalSession, openTools } from "./runtime.js"
import type { RuntimeOptions } from "./runtime.js"
import { directory, jsonFiles, readJson } from "./src/adapters/local.js"
import { calibrationFile, initialProfile, schema } from "./src/adapters/profile.js"
import { setupCandidate } from "./src/application/scan.js"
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

async function setup(folder: string, args: string[]) {
  const session = createLocalSession(folder)
  function output(result: ReturnType<typeof analyze>) {
    const profile = result.saved && join(folder, result.saved.file)
    const server = profile ? { command: "node", args: [process.argv[1], "--projects", folder, "--profile", profile, "--stdio"] } : undefined
    process.stdout.write(JSON.stringify({ ...result, profile, server }, null, 2) + "\n")
  }
  function analyze(value: unknown) {
    return session.project("setup_workspace", value)
  }
  if (args[0] === "setup" && args.length <= 2) {
    output(analyze(await request(args[1])))
    return
  }
  if (args[0] !== "wizard" || args.length > 1) throw new Error("请使用 wizard 或 setup [请求文件]")
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("交互向导需要终端，脚本中请用 setup 预览")
  const files = directory(folder).candidates().filter(item => setupCandidate(item.file))
  if (!files.length) throw new Error("目录中没有支持的工程和图纸，请检查工作目录")
  const io = createInterface({ input: process.stdin, output: process.stdout })
  try {
    console.log("选择同一工程的图纸、算量工程和计价资料")
    files.forEach((item, i) => console.log(i + 1, item.file))
    const reply = (await io.question("文件编号用逗号分隔，直接回车选择全部  ")).trim()
    const chosen = reply ? reply.split(/[,，\s]+/).map(token => {
      if (!/^\d+$/.test(token) || !files[Number(token) - 1]) throw new Error("请输入列表中的文件编号")
      return files[Number(token) - 1].file
    }) : files.map(f => f.file)
    const input = { files: chosen }
    const result = analyze(input)
    for (const p of result.takeoff) {
      console.log(p.file, "分区", p.areaCount, "标注", p.labelCount, "清单", p.listRule ?? "待核", "定额", p.rateRule ?? "待核")
      if (p.paired) console.log("对应图纸", p.paired.drawing, "匹配点数", p.paired.matched, "偏移量 mm", p.paired.offset)
      for (const w of p.warnings) console.log(w)
    }
    for (const d of result.drawings) {
      console.log(d.file, "图层", d.layerCount, "图签", d.frameCount, "每单位毫米数", d.mmPerUnit ?? "待核")
      for (const w of d.warnings) console.log(w)
    }
    for (const p of result.pricing) {
      console.log(p.file, p.format, p.version, "单位工程", p.unitCount, p.listRule ?? "清单版本待核")
      if (p.compared.some(item => item.editionCheck === "different")) console.log("清单年份与算量工程不同，请核对版本")
    }
    for (const item of result.skipped) console.log("已跳过", item.file, item.reason)
    if (!result.ready) return
    if ((await io.question("新建本地配置，保留原件，设备标注仅供核对。确认请输入 y  ")).trim().toLowerCase() !== "y") return
    output(analyze({ ...input, save: true, expectedPlanId: result.planId }))
  } finally {
    io.close()
  }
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
  if (args[0] === "wizard" || args[0] === "setup") {
    if (!options.projects || options.profile) throw new Error("创建配置只需 --projects 和工程目录绝对路径")
    await setup(options.projects, args)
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
