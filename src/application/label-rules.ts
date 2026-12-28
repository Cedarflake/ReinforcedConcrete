import type { ModelLabel, SetupRequest } from "../contracts/setup.js"
import { labelRule } from "../contracts/site.js"
import type { Source } from "../contracts/site.js"
import type { anchorIndex } from "../domain/registration.js"
import { distinct, requireValue } from "./site.js"
import type { Site } from "./site.js"

interface Group {
  layer: string
  height: number
  style: string
  cell: number
  total: number
  horizontal: Set<string>
  missing: Set<string>
  examples: Set<string>
  vertical: number
}

export function chooseLabelRules(site: Site, entry: Source, labels: ModelLabel[], args: SetupRequest,
  anchors?: ReturnType<typeof anchorIndex>) {
  const groups = new Map<string, Group>()
  for (const { handle, layer, style, height, cell, text, vertical } of labels) {
    const shape = { layer, style, height, cell: Number(cell.toFixed(8)) }
    if (!style) continue
    const key = JSON.stringify(shape)
    const group = groups.get(key) ?? { ...shape, total: 0, vertical: 0, examples: new Set<string>(),
      horizontal: new Set<string>(), missing: new Set<string>() }
    if (vertical) group.vertical++
    else {
      group.horizontal.add(text)
      const origin = anchors?.get(handle)
      if (!origin || origin.layer !== layer || origin.text !== text) group.missing.add(text)
    }
    if (group.examples.size < 5) group.examples.add(text)
    group.total++
    groups.set(key, group)
  }
  const choices = distinct(args.approveLabels.filter(a => a.project === entry.file), a => a.ruleId, "标注规则")
  const sorted = [...groups.values()].sort((a, b) => b.total - a.total || a.layer.localeCompare(b.layer, "en"))
  const proposals = sorted.flatMap(({ layer, style, height, cell, total, vertical, horizontal, missing, examples }) => {
    const rule = labelRule.safeParse({ layer, style, height, cell })
    if (!rule.success) return []
    const ruleId = site.fingerprint({ file: entry.sha256, ...rule.data }).slice(0, 16)
    const choice = choices.get(ruleId)
    if (choice) {
      requireValue(entry.drawing, "批准设备标注前，请先匹配原图")
      if (choice.texts.some(text => !horizontal.has(text))) throw new Error("所选设备文字未匹配到横排标注")
      if (choice.texts.some(text => missing.has(text))) throw new Error("所选文字存在未与原图核对的标注")
      distinct(choice.texts, text => text, "批准文字")
      choices.delete(ruleId)
    }
    return [{ ruleId, total, vertical, examples: [...examples], ...rule.data, canMark: !!choice, markTexts: choice?.texts }]
  })
  if (choices.size) throw new Error("标注规则已变化或不存在")
  const accepted = proposals.filter(group => group.canMark)
  if (accepted.length > 64) throw new Error("每个工程最多选择 64 组标注规则")
  const included = [...accepted, ...proposals.filter(group => !group.canMark)].slice(0, 64)
  entry.labelRules = included.map(({ layer, style, height, cell, ratio, canMark, markTexts }) =>
    ({ layer, style, height, cell, ratio, canMark, markTexts }))
  const ids = new Set(included.map(item => item.ruleId))
  return proposals.map(group => ({ ...group, included: ids.has(group.ruleId) }))
}
