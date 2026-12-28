import { once } from "node:events"
import { stdin, stdout } from "node:process"

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
const maxLineBytes = 1024 * 1024
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value)
const failure = (code, message) => ({ error: { code, message } })

async function* lines() {
  let line = ""
  let bytes = 0
  stdin.setEncoding("utf8")
  for await (const chunk of stdin) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf("\n", start)
      const part = chunk.slice(start, end < 0 ? chunk.length : end)
      bytes += Buffer.byteLength(part)
      if (bytes <= maxLineBytes) line += part
      if (end < 0) break
      yield bytes > maxLineBytes ? null : line.trim()
      line = ""
      bytes = 0
      start = end + 1
    }
  }
  if (bytes) yield bytes > maxLineBytes ? null : line.trim()
}

export function serve(tools, call) {
  const names = new Set(tools.map(tool => tool.name))
  let version

  async function dispatch({ method, params = {} }) {
    if (!isObject(params)) return failure(-32602, "Invalid params")
    switch (method) {
      case "initialize":
        version = versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0]
        return {
          result: {
            protocolVersion: version,
            capabilities: { tools: {} },
            serverInfo: { name: "reinforced-concrete", version: "0.1.0" },
          },
        }
      case "ping":
        return { result: {} }
      case "tools/list":
      case "tools/call": {
        if (!version) return failure(-32002, "Server not initialized")
        if (method === "tools/list") return { result: { tools } }
        const { name, arguments: args = {} } = params
        if (!names.has(name)) return failure(-32602, "Unknown tool")
        if (!isObject(args)) return failure(-32602, "Invalid tool arguments")
        try {
          const data = await call(name, args)
          const result = { content: [{ type: "text", text: JSON.stringify(data) }] }
          if (version >= "2025-06-18") result.structuredContent = data
          return { result }
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error)
          return { result: { isError: true, content: [{ type: "text", text }] } }
        }
      }
      default:
        return failure(-32601, "Method not found")
    }
  }

  async function handle(line) {
    const invalid = { jsonrpc: "2.0", id: null }
    if (line === null) return { ...invalid, ...failure(-32600, "Request too large") }
    let request
    try {
      request = JSON.parse(line)
    } catch {
      return { ...invalid, ...failure(-32700, "Parse error") }
    }
    if (!isObject(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string") {
      return { ...invalid, ...failure(-32600, "Invalid Request") }
    }
    const { id } = request
    // notifications/initialized 及其他通知都不回包，也不能借通知执行工具。
    if (id === undefined) return
    if (typeof id !== "string" && !Number.isSafeInteger(id)) {
      return { ...invalid, ...failure(-32600, "Invalid request id") }
    }
    try {
      return { jsonrpc: "2.0", id, ...await dispatch(request) }
    } catch {
      return { jsonrpc: "2.0", id, ...failure(-32603, "Internal error") }
    }
  }

  async function listen() {
    for await (const line of lines()) {
      if (line === "") continue
      const response = await handle(line)
      if (!response) continue
      let json
      try {
        json = JSON.stringify(response)
      } catch {
        json = JSON.stringify({ jsonrpc: "2.0", id: response.id, ...failure(-32603, "Internal error") })
      }
      if (!stdout.write(json + "\n")) await once(stdout, "drain")
    }
  }

  stdout.on("error", () => stdin.destroy())
  return listen().catch(() => {
    process.exitCode = 1
  })
}
