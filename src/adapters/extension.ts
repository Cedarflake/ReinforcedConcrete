import { lstatSync } from "node:fs"
import { isAbsolute } from "node:path"
import { pathToFileURL } from "node:url"

import { z } from "zod"

interface LocalServer {
  tools: readonly { name: string }[]
  dispatch(name: string, args: unknown): object
}

const definitions = z.array(z.looseObject({
  name: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
  description: z.string(),
  inputSchema: z.looseObject({ type: z.literal("object") }),
})).min(1).max(256)

function callable(value: unknown): value is (name: string, args: unknown) => unknown {
  return typeof value === "function"
}

export async function withExtension(base: LocalServer, file: string) {
  if (!isAbsolute(file) || !/\.m?js$/i.test(file) || !lstatSync(file).isFile())
    throw new Error("请在启动参数中指定已信任的本地扩展文件")
  const instance: unknown = await import(pathToFileURL(file).href)
  if (!instance || typeof instance !== "object" || !("tools" in instance) ||
    !("call" in instance) || !callable(instance.call)) throw new Error("扩展缺少 tools 或 call")
  const extra = definitions.parse(instance.tools)
  const native = new Set(base.tools.map(t => t.name))
  if (extra.some(t => native.has(t.name)) || new Set(extra.map(t => t.name)).size !== extra.length)
    throw new Error("扩展工具名称与现有工具冲突")
  const names = new Set(extra.map(tool => tool.name))
  const invoke: (name: string, args: unknown) => unknown = instance.call
  return {
    tools: [...base.tools, ...extra],
    dispatch(name: string, args: unknown) {
      if (!names.has(name)) return base.dispatch(name, args)
      const result = invoke(name, args)
      if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("本机扩展返回值不完整")
      return result
    },
  }
}
