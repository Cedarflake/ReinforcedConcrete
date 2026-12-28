#!/usr/bin/env node
import { createLocalSession, openTools } from "./runtime.js"
import { jsonFiles } from "./src/adapters/local.js"
import { command } from "./src/interfaces/cli.js"
import { serve } from "./src/interfaces/stdio.js"

async function main(args: string[]) {
  let root: string | undefined
  let extension: string | undefined
  while (args[0] === "--projects" || args[0] === "--extension") {
    const opt = args.shift(), value = args.shift()
    if (!value || value.startsWith("--")) throw new Error("启动选项需要一个绝对路径")
    if (opt === "--projects" && !root) root = value
    else if (opt === "--extension" && !extension) extension = value
    else throw new Error("请勿重复传入启动选项")
  }
  if (args.length === 1 && args[0] === "--stdio") {
    const server = await openTools({ projects: root, extension })
    await serve(server.tools, server.call)
  } else {
    if (extension) throw new Error("本机扩展只用于标准流模式")
    const session = createLocalSession(root)
    process.stdout.write(command(session.call, args, jsonFiles) + "\n")
  }
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  const message = error instanceof Error && !("code" in error) ? error.message : "文件操作失败，请检查本地路径、权限和文件内容"
  process.stderr.write(message + "\n")
  process.exitCode = 1
}
