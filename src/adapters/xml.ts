import { DOMParser } from "@xmldom/xmldom"

import { ensure } from "./binary.js"

export function xmlRoot(input: string, name: string) {
  const fail = (): never => { throw new Error("无法读取 XML 数据，请检查格式和编码") }
  if (/<!\s*(DOCTYPE|ENTITY)/i.test(input) || /[\u0000\ufffd]/.test(input)) fail()
  let tags = 0
  for (let i = 0; i < input.length; i++) if (input[i] === "<" && ++tags > 120000) fail()
  try {
    const doc = new DOMParser({ errorHandler: { warning: fail, error: fail, fatalError: fail } })
      .parseFromString(input, "application/xml")
    if (!doc.documentElement || doc.documentElement.localName !== name) fail()
    return doc.documentElement
  } catch {
    return fail()
  }
}

export function children(root: Element, name: string) {
  const nodes: Element[] = []
  for (let node = root.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== 1) continue
    const item = node as Element
    if (item.localName === name) nodes.push(item)
  }
  return nodes
}

export function child(root: Element, name: string) {
  const nodes = children(root, name)
  ensure(nodes.length === 1, "缺少或重复 XML 节点 " + name)
  return nodes[0]
}

export function xmlValue(root: Element, name: string) {
  const nodes = children(root, name)
  ensure(nodes.length <= 1, "XML 字段重复")
  const value = nodes[0]?.textContent?.trim()
  ensure(!value || (value.length <= 200 && !/[\r\n]/.test(value)), "XML 字段过长或包含换行")
  return value || undefined
}
