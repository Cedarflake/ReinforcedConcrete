import type { SetupRequest } from "../contracts/setup.js"
import { registerDrawing } from "../domain/registration.js"
import type { Scan } from "./scan.js"
import { distinct, requireValue } from "./site.js"

export function attachDrawings(scan: Scan, request: SetupRequest) {
  const { drawings, projects } = scan
  const scales = distinct(request.scales, s => s.drawing, "图纸比例")
  for (const [file, { mmPerUnit }] of scales) {
    const drawing = requireValue(drawings.get(file), "比例对应的图纸不在本次分析范围")
    drawing.entry.mmPerUnit = drawing.scale = mmPerUnit
  }
  const links = distinct(request.pairs, pair => pair.project, "底图选择")
  for (const { drawing, project } of links.values()) {
    if (!drawings.has(drawing) || !projects.has(project)) throw new Error("配对须使用本次分析的工程和图纸文件名")
  }
  const results = [...projects.values()].map(project => {
    const choice = links.get(project.entry.file)
    const candidates = [...drawings.values()].flatMap(d => {
      if (!d.index) return []
      const registration = registerDrawing(d.index, project.hints.labels, d.scale)
      return registration ? [{ drawing: d.entry.file, ...registration }] : []
    })
    const pick = choice ? requireValue(candidates.find(c => c.drawing === choice.drawing),
      "指定图纸缺少一致的不共线标注，请核对图源和比例") : candidates.length === 1 ? candidates[0] : undefined
    return { project, candidates, pick }
  })
  for (const { project, pick } of results) {
    if (!pick) continue
    const drawing = requireValue(drawings.get(pick.drawing), "配对图纸缺失")
    if (drawing.scale !== undefined && drawing.scale !== pick.mmPerUnit)
      throw new Error("同一图纸在多个工程中的比例有冲突，请分开分析或指定比例")
    drawing.scale = drawing.entry.mmPerUnit = pick.mmPerUnit
    project.entry.drawing = drawing.entry.id
    project.entry.offset = pick.offset
  }
  return results
}
