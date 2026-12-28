import { realpathSync } from "node:fs"

import { z } from "zod"

import { project } from "../contracts/model.js"
import { calibration, drawingFile, sourceProfile } from "../contracts/site.js"
import { Archive } from "./iaz/archive.js"
import { inferClips } from "./iaz/calibrated.js"
import { inspectNative } from "./iaz/index.js"
import { sharedTables } from "./iaz/quantities.js"
import { directory, readJson } from "./local.js"

export function schema(target = "profile") {
  const options = { target: "draft-7", io: "input" } as const
  if (target === "profile") return z.toJSONSchema(sourceProfile, options)
  if (target === "drawing") return z.toJSONSchema(drawingFile, options)
  if (target === "calibration") return z.toJSONSchema(calibration, options)
  throw new Error("请选择 profile、drawing 或 calibration")
}

export function initialProfile(folder: string) {
  const workspace = directory(folder)
  const sources: { id: string; kind: string; file: string; sha256: string }[] = []
  for (const { file, size } of workspace.candidates()) {
    if (!/\.(dwg|iaz|json)$/i.test(file) || /^(?:site-|copy-|draft-|manifest-|mapping-|profile-[a-f0-9]{20})/i.test(file)) continue
    const json = /\.json$/i.test(file)
    const limit = json ? 48 * 1024 * 1024 : 192 * 1024 * 1024
    if (size === 0 || size > limit) continue
    const bytes = workspace.read(file, limit)
    let kind = /\.dwg$/i.test(file) ? "drawing" : "project"
    if (json) {
      let data: unknown
      try {
        data = readJson(bytes)
      } catch {
        continue
      }
      if (drawingFile.safeParse(data).success) kind = "drawing"
      else if (!project.safeParse(data).success || size > 1024 * 1024) continue
    }
    const sha256 = workspace.digest(bytes)
    const id = file.length <= 96 ? file : kind + "-" + sha256.slice(0, 12)
    if (sources.some(entry => entry.id === id)) throw new Error("发现相同的长文件名别名，请缩短文件名")
    sources.push({ id, kind, file, sha256 })
  }
  const result = { version: 1, root: realpathSync(folder), sources }
  if (!sourceProfile.safeParse(result).success) throw new Error("目录内的候选文件太多或文件名不适用，请拆分目录")
  return result
}

export function calibrationFile(folder: string, base: string, sample: string) {
  const files = directory(folder)
  function read(file: string) {
    if (!/\.iaz$/i.test(file)) throw new Error("请使用安装算量工程的文件名")
    const bytes = files.read(file, 128 * 1024 * 1024)
    const archive = new Archive(bytes)
    const { layout } = inspectNative(archive, sharedTables(archive))
    return { archive, layout, asset: { file, sha256: files.digest(bytes) } }
  }
  const baseline = read(base), template = read(sample)
  const clips = inferClips(baseline, template)
  return calibration.parse({ baseline: baseline.asset, template: template.asset, clips })
}
