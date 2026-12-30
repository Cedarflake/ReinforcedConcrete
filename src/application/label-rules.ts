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
  horizontal: Map<string, boolean>
  rotated: Map<string, boolean>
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
      horizontal: new Map<string, boolean>(), rotated: new Map<string, boolean>() }
    if (vertical) group.vertical++
    const matches = vertical ? group.rotated : group.horizontal
    const origin = anchors?.get(handle)
    matches.set(text, matches.get(text) !== false && origin?.layer === layer && origin.text === text)
    if (group.examples.size < 5) group.examples.add(text)
    group.total++
    groups.set(key, group)
  }
  const choices = distinct(args.approveLabels.filter(a => a.project === entry.file), a => a.ruleId, "标注规则")
  const sorted = [...groups.values()].sort((a, b) => b.total - a.total || a.layer.localeCompare(b.layer, "en"))
  const proposals = sorted.flatMap(({ layer, style, height, cell, total, vertical, horizontal, rotated, examples }) => {
    const rule = labelRule.safeParse({ layer, style, height, cell })
    if (!rule.success) return []
    const ruleId = site.fingerprint({ file: entry.sha256, ...rule.data }).slice(0, 16)
    const choice = choices.get(ruleId)
    if (choice) {
      requireValue(entry.drawing, "批准设备标注前，请先匹配原图")
      const approved = distinct(choice.texts, text => text, "批准文字")
      const approvedVertical = distinct(choice.verticalTexts ?? [], text => text, "竖排文字")
      for (const text of approvedVertical.keys()) {
        if (!approved.has(text) || !rotated.has(text)) throw new Error("竖排文字须在批准清单中且匹配到竖排标注")
      }
      for (const text of approved.keys()) {
        if (!horizontal.has(text) && !approvedVertical.has(text)) throw new Error("所选设备文字未匹配到横排标注")
        if (horizontal.get(text) === false || (approvedVertical.has(text) && !rotated.get(text)))
          throw new Error("所选文字存在未与原图核对的标注")
      }
      choices.delete(ruleId)
    }
    return [{ ruleId, total, vertical, examples: [...examples], ...rule.data, canMark: !!choice,
      markTexts: choice?.texts, verticalTexts: choice?.verticalTexts }]
  })
  if (choices.size) throw new Error("标注规则已变化或不存在")
  const accepted = proposals.filter(group => group.canMark)
  if (accepted.length > 64) throw new Error("每个工程最多选择 64 组标注规则")
  const included = [...accepted, ...proposals.filter(group => !group.canMark)].slice(0, 64)
  entry.labelRules = included.map(({ layer, style, height, cell, ratio, canMark, markTexts, verticalTexts }) =>
    ({ layer, style, height, cell, ratio, canMark, markTexts, verticalTexts }))
  const ids = new Set(included.map(item => item.ruleId))
  return proposals.map(group => ({ ...group, included: ids.has(group.ruleId) }))
}
