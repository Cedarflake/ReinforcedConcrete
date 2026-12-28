import { jsonFiles, localPorts } from "./src/adapters/local.mjs"
import { createSession } from "./src/application/session.mjs"
import { tools } from "./src/contracts/tools.mjs"
import { command } from "./src/interfaces/cli.mjs"
import { serve } from "./src/interfaces/stdio.mjs"

const session = createSession(localPorts())
const args = process.argv.slice(2)
if (args.length === 1 && args[0] === "--stdio") {
  await serve(tools, session.call)
} else {
  try {
    process.stdout.write(command(session.call, args, jsonFiles) + "\n")
  } catch (error) {
    process.stderr.write((error.code ? "无法读取输入文件，请核对路径和权限" : error.message) + "\n")
    process.exitCode = 1
  }
}
