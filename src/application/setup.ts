import { checked } from "../contracts/model.js"
import { operation } from "../contracts/operations.js"
import { setupRequest } from "../contracts/setup.js"
import type { SetupRequest } from "../contracts/setup.js"
import { frame, sourceProfile } from "../contracts/site.js"
import { ruleEdition } from "../domain/rules.js"
import { frameCandidates } from "./frames.js"
import { chooseLabelRules } from "./label-rules.js"
import { paginate } from "./pagination.js"
import { attachDrawings } from "./registration.js"
import { scanWorkspace } from "./scan.js"
import type { Scan } from "./scan.js"
import { distinct, requireValue } from "./site.js"
import type { Site } from "./site.js"

function drawingSummary(scan: Scan, options: SetupRequest, details: Map<string, unknown[]>) {
  for (const f of options.frames) requireValue(scan.drawings.get(f.drawing), "图框不在本次分析的图纸中")
  return [...scan.drawings.values()].map(({ entry, catalog, scale, warnings }) => {
    const { file, id } = entry
    const layers = catalog?.layers ?? []
    const candidates = catalog ? frameCandidates(catalog, entry.mmPerUnit) : []
    const frames = options.frames.filter(f => f.drawing === file)
    distinct(frames, f => f.id, "图框编号")
    for (const { id, multiplier } of frames) {
      const matching = candidates.filter(f => f.id === id)
      if (matching.length !== 1 || !matching[0].bounds) throw new Error("所选图号重复、缺失或没有可核对的范围")
      const { bounds, title, building } = matching[0]
      entry.frames.push(checked(frame, { id, multiplier, bounds, title, building }))
    }
    if (!scale) {
      warnings.push("图纸单位未核定，按已知尺寸复核后用 scales 指定 mmPerUnit")
      entry.scope = "图纸单位待核，尚未配置计量预设"
    }
    details.set("frames:" + file, candidates)
    details.set("layers:" + file, layers)
    return { candidates, id, file, mmPerUnit: scale ?? null, warnings, layerCount: layers.length, layers: layers.slice(0, 10),
      frameCount: candidates.length, frames: candidates.slice(0, 6), selected: entry.frames.length,
      anchors: catalog?.anchors.length ?? 0 }
  })
}

function prepareSetup(site: Site, options: SetupRequest) {
  const scan = scanWorkspace(site, options)
  const { inputs, drawings, projects, pricing, skipped } = scan
  const details = new Map<string, unknown[]>()
  for (const item of options.approveLabels) requireValue(projects.get(item.project), "标注对应的工程不在本次分析范围")
  const linked = attachDrawings(scan, options)
  const drawingInfo = drawingSummary(scan, options, details)
  const takeoff = linked.map(({ project, candidates, pick }) => {
    const { entry, hints, rows, lines, capabilities } = project
    const { file, id } = entry
    const rules = chooseLabelRules(site, entry, hints.labels, options, pick && drawings.get(pick.drawing)?.index)
    details.set("rules:" + file, rules)
    const frames = pick && drawingInfo.find(info => info.file === pick.drawing)?.candidates
    const areas = project.areas.map(area => ({ ...area,
      titleMatches: frames?.filter(f => f.title === area.name && f.usableBounds && f.id).map(f => f.id) ?? [],
    }))
    details.set("areas:" + file, areas)
    const warnings = [...hints.warnings]
    if (hints.labels.length && !pick) warnings.push(candidates.length > 1 ?
      "多张图均匹配，请在 pairs 指定原图" : "未找到坐标一致的底图，请核对原图、比例和标注")
    return { file, id, rows, lines, capabilities, listRule: hints.listRule, rateRule: hints.rateRule,
      edition: ruleEdition(hints.listRule), areaCount: areas.length, areas: areas.slice(0, 12),
      labelCount: hints.labels.length, ruleCount: rules.length, rules: rules.slice(0, 6),
      approved: rules.filter(r => r.canMark).length,
      candidates, paired: pick, warnings }
  })
  const selected = options.focus
  const detail = selected && paginate(requireValue(details.get(selected.section + ":" + selected.file),
    "查询的文件或分组未出现在分析中"), selected)
  const sources = [
    ...[...drawings.values()].map(({ entry, scale }) => ({
      id: entry.id, file: entry.file, kind: entry.kind, sha256: entry.sha256, mmPerUnit: scale,
      frames: entry.frames.length ? entry.frames : undefined, scope: entry.scope,
    })),
    ...[...projects.values()].map(({ entry }) => ({
      id: entry.id, file: entry.file, kind: entry.kind, sha256: entry.sha256, drawing: entry.drawing,
      offset: entry.offset, labelRules: entry.labelRules.length ? entry.labelRules : undefined,
    })),
  ]
  const assets = pricing.map(({ file, id, sha256 }) => ({ file, id, sha256 }))
  const profile = { version: 1, sources, pricing: assets }
  checked(sourceProfile, profile)
  const priceInfo = pricing.map(({ file, id, header }) => {
    const { units, ...meta } = header
    return { id, file, ...meta, unitCount: units.length, compared: takeoff.map(t => ({
      project: t.file, editionCheck: !t.edition || !meta.edition ? "unconfirmed" :
        t.edition === meta.edition ? "match" : "different",
    })) }
  })
  const preview = { takeoff, drawings: drawingInfo.map(({ candidates: _, ...summary }) => summary), pricing: priceInfo, skipped }
  const planId = site.fingerprint({ inputs, profile, preview })
  const ready = sources.length + pricing.length > 0
  const data = new TextEncoder().encode(JSON.stringify(profile, null, 2) + "\n")
  const proposal = { planId, ready, ...preview, detail, inputs }
  if (!options.save) {
    if (options.expectedPlanId) throw new Error("确认生成配置时请同时指定 save 和 expectedPlanId")
    return { ...proposal, saved: undefined }
  }
  if (!ready || data.length > 16 * 1024 * 1024) throw new Error("没有可登记的资料或配置过大，请分批选择")
  if (planId !== options.expectedPlanId) throw new Error("计划编号不匹配，资料或选择已变化，请先重新预览")
  const workspace = site.writable()
  for (const { file, size, sha256 } of inputs) {
    if (site.digest(workspace.read(file, size)) !== sha256) throw new Error("分析期间文件发生变化，请重新预览")
  }
  const saved = site.publish("profile", ".json", data)
  return { ...proposal, saved }
}

export function setupOperations(site: Site) {
  return {
    setup_workspace: operation(setupRequest,
      "预览工作目录的算量分区、图纸配对、图层、标注规则和计价版本。确认后用 save 和 expectedPlanId 另存本地配置。", args =>
        prepareSetup(site, args), true),
  }
}
