import type { Capabilities } from "../contracts/ports.js"
import { pricingFormat } from "../contracts/pricing-file.js"
import type { PricingHeader } from "../contracts/pricing-file.js"
import type { ModelHints, SetupRequest } from "../contracts/setup.js"
import { drawingFile, fileRef, sourceProfile } from "../contracts/site.js"
import type { Source } from "../contracts/site.js"
import { anchorIndex } from "../domain/registration.js"
import { drawingCatalog } from "./frames.js"
import { distinct, parseJson, requireValue } from "./site.js"
import type { Site } from "./site.js"

const mib = 1024 * 1024
const allowed = (file: string) => /\.(?:dwg|iaz|json)$/i.test(file) || !!pricingFormat(file)
const generated = /^(?:profile|draft|mapping|item|manifest|audit|copy)-[a-f0-9]{20}\.json$|^site-[a-f0-9]{12}-[a-f0-9]{16}\./i

export function setupCandidate(file: string) {
  return allowed(file) && !generated.test(file)
}

interface Drawing {
  entry: Source
  catalog?: ReturnType<typeof drawingCatalog>
  index?: ReturnType<typeof anchorIndex>
  scale?: number
  warnings: string[]
}

interface Takeoff {
  entry: Source
  areas: { name: string; rows: number; pipes: number; ducts: number }[]
  rows: number
  lines: number
  capabilities: Capabilities
  hints: ModelHints
}

interface Pricing {
  id: string
  file: string
  sha256: string
  header: PricingHeader
}

export function scanWorkspace(site: Site, args: SetupRequest) {
  const workspace = site.writable()
  const all = distinct(workspace.candidates(), f => f.file, "工作目录文件")
  const candidates = args.files ? [...distinct(args.files, f => f, "文件名").keys()].map(file =>
    requireValue(all.get(file), "所选文件不存在或是链接，请核对文件名和大小写")) :
    [...all.values()].filter(f => setupCandidate(f.file))
  if (candidates.length > 32 || candidates.reduce((size, f) => size + f.size, 0) > 512 * mib)
    throw new Error("请用 files 选择至多 32 个文件，总计不超过 512 MiB")
  const drawings = new Map<string, Drawing>()
  const projects = new Map<string, Takeoff>()
  const pricing: Pricing[] = []
  const skipped: { file: string; reason: string }[] = []
  const inputs: { file: string; sha256: string; size: number }[] = []
  const ids = new Set<string>()
  let labels = 0
  for (const { file, size } of candidates.sort((a, b) => a.file.localeCompare(b.file, "en"))) {
    const dwg = /\.dwg$/i.test(file), json = /\.json$/i.test(file)
    const limit = (dwg ? 192 : json ? 48 : 128) * mib
    if (!allowed(file) || !fileRef.safeParse(file).success || size === 0 || size > limit) {
      skipped.push({ file, reason: "文件类型、名称或大小不适用" })
      continue
    }
    const bytes = workspace.read(file, limit)
    const sha256 = site.digest(bytes)
    inputs.push({ file, sha256, size })
    const id = file.length <= 96 ? file : "source-" + sha256.slice(0, 16)
    if (ids.has(id)) throw new Error("同名资料或长文件名别名重复，请缩短文件名")
    ids.add(id)
    const asset = { id, file, sha256 }
    try {
      if (pricingFormat(file)) {
        pricing.push({ ...asset, header: site.ports.pricing(bytes, file).header })
        continue
      }
      if (dwg && !/^AC10\d{2}/.test(new TextDecoder().decode(bytes.subarray(0, 6))))
        throw new Error("未识别到 DWG 文件头")
      const drawing = dwg || (json && drawingFile.safeParse(parseJson(bytes)).success)
      const entry = sourceProfile.parse({ version: 1, sources: [{ ...asset, kind: drawing ? "drawing" : "project" }] }).sources[0]
      if (drawing) {
        const doc = { ...asset, data: bytes, source: entry, workspaceFile: true }
        try {
          const catalog = drawingCatalog(site, doc, true)
          labels += catalog.labels.length
          drawings.set(file, { entry, catalog, index: anchorIndex(catalog.anchors), warnings: [] })
        } catch (error) {
          if (!dwg) throw error
          drawings.set(file, { entry, warnings: ["图纸仅登记指纹，请检查 DWG 组件、图层和文件版本"] })
        }
      } else {
        const adapter = site.ports.formats.find(a => a.extensions.some(ext => file.toLowerCase().endsWith(ext.toLowerCase())))
        if (!adapter || bytes.length > adapter.maxBytes) throw new Error("格式或大小不支持")
        const { capabilities, rows, areas, lines } = adapter.read(bytes)
        const hints: ModelHints = /\.iaz$/i.test(file) ? site.ports.modelHints(bytes) : { labels: [], warnings: [] }
        labels += hints.labels.length
        const counts = new Map(areas.map(a => [a.name, { name: a.name, rows: 0, pipes: 0, ducts: 0 }]))
        for (const row of rows) {
          const area = counts.get(row.area)
          if (area) area.rows++
        }
        for (const line of lines) {
          const area = counts.get(line.area)
          if (area) area[line.kind === "pipe" ? "pipes" : "ducts"]++
        }
        projects.set(file, { entry, hints, rows: rows.length, lines: lines.length, areas: [...counts.values()], capabilities })
      }
    } catch {
      skipped.push({ file, reason: json ? "未识别为中性图纸或管段底稿" : "未能验证工程格式或文件结构" })
    }
    if (labels > 200000) throw new Error("图纸标注过多，请用 files 分批选择")
  }
  return { inputs, drawings, projects, pricing, skipped }
}

export type Scan = ReturnType<typeof scanWorkspace>
