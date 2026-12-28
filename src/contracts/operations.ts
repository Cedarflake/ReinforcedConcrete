import { z } from "zod"

import { checked, integer } from "./model.js"

export const page = { offset: integer(0, 200000).optional(), limit: integer(1, 100).optional() }
export const fingerprint = z.string().regex(/^[a-fA-F0-9]{64}$/).toLowerCase()

export function operation<S extends z.ZodObject, R extends object>(schema: S, description: string,
  execute: (value: z.output<S>) => R, write = false) {
  const inputSchema = z.toJSONSchema(schema, { target: "draft-7", io: "input" })
  const annotations = { readOnlyHint: !write, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  function run(value: unknown): R {
    return execute(checked(schema, value))
  }
  return { description, inputSchema, annotations, run }
}

export interface Operation {
  description: string
  inputSchema: object
  annotations: object
  run(input: unknown): object
}

export function registry<T extends Record<string, Operation>>(operations: T) {
  const table = new Map<string, Operation>(Object.entries(operations))
  const tools = Object.entries(operations).map(([name, { description, inputSchema, annotations }]) =>
    ({ name, description, inputSchema, annotations }))

  function dispatch(name: string, input: unknown = {}) {
    const op = table.get(name)
    if (!op) throw new Error("未知操作")
    return op.run(input)
  }

  function call<K extends keyof T & string>(name: K, input: unknown = {}): ReturnType<T[K]["run"]> {
    return dispatch(name, input) as ReturnType<T[K]["run"]>
  }
  return { call, dispatch, tools }
}
