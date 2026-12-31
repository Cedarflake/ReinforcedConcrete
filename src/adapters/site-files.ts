import { spawnSync } from "node:child_process"
import { lstatSync, realpathSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"

import { checked, project } from "../contracts/model.js"
import type { FormatAdapter, Workspace } from "../contracts/ports.js"
import { fileRef, sourceProfile } from "../contracts/site.js"
import type { PointGroup, Source } from "../contracts/site.js"
import type { Asset, SitePorts } from "../contracts/site-ports.js"
import { equipmentLabels, markEquipment } from "./iaz/equipment.js"
import { modelHints } from "./iaz/hints.js"
import { digest, directory, readJson, regularFile } from "./local.js"
import { openPricing } from "./pricing/index.js"
import { readQuotaDirectory } from "./pricing/quota-directory.js"
import { image, render } from "./raster.js"
import { readTable, workbook } from "./tables.js"

const mib = 1024 * 1024
const drawingBridge = fileURLToPath(new URL("../../../native/drawing/bin/DwgQuery.dll", import.meta.url))

function safeRoot(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!isAbsolute(path) || !stat?.isDirectory() || stat.isSymbolicLink()) throw new Error("请指定本机普通目录的绝对路径")
  return realpathSync(path)
}

function within(root: string, file: string) {
  let path = root
  for (const part of checked(fileRef, file).split("/")) {
    path = join(path, part)
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info || info.isSymbolicLink() || info.isFile() && info.nlink !== 1) throw new Error("登记文件缺失或是链接")
  }
  if (realpathSync(path) !== path) throw new Error("请核对登记文件的大小写和目录")
  return path
}

function mark(data: Uint8Array, source: Source, groups: PointGroup[]) {
  if (/\.iaz$/i.test(source.file)) return markEquipment(data, source.labelRules, groups, source.blockPoints)
  const model = checked(project, readJson(data))
  const equipment = model.equipment ?? []
  const seen = new Set(equipment.map(e => e.handle))
  for (const group of groups) {
    for (const handle of group.handles) {
      const label = source.labels.find(l => l.handle === handle)
      if (!label?.canMark || label.text !== group.text || label.area !== group.area)
        throw new Error("标注、分区或可标记条件不匹配")
      if (seen.has(handle)) throw new Error("重复的设备句柄")
      seen.add(handle)
      equipment.push({ id: "mark-" + handle, handle, name: group.name, category: group.category, unit: group.unit,
        multiplier: group.multiplier, area: group.area, position: label.position, specification: group.text,
        includeInSummary: true })
    }
  }
  const next = checked(project, { ...model, equipment })
  return Buffer.from(JSON.stringify(next) + "\n")
}

export function localSite(formats: FormatAdapter[], projects?: string, profileFile?: string): SitePorts {
  let workspace: Workspace | undefined
  const workspacePath = projects && safeRoot(projects)
  if (projects) workspace = directory(projects)
  if (profileFile && !isAbsolute(profileFile)) throw new Error("--profile 需要配置文件绝对路径")
  const profile = checked(sourceProfile, profileFile ? readJson(regularFile(profileFile, 16 * mib)) : { version: 1 })
  const root = profileFile && safeRoot(profile.root ?? dirname(profileFile))
  function locate(file: string, working = false) {
    const folder = working ? workspacePath : root
    if (!folder) throw new Error("请先配置本地资料目录")
    return within(folder, file)
  }
  function read(asset: Asset, limit: number) {
    const bytes = regularFile(locate(asset.file), limit)
    if (asset.sha256 && digest(bytes) !== asset.sha256.toLowerCase()) throw new Error("资料指纹与登记值不符")
    return bytes
  }
  return {
    profile, workspace, formats, read, digest, image, render, mark, workbook, modelHints, pricing: openPricing,
    quotaDirectory(source, expectedSha256) {
      const limit = 128 * mib
      let bytes: Uint8Array
      if (typeof source === "string") {
        if (!workspace || !/\.dekx$/i.test(source)) throw new Error("请在工作目录中选择定额目录文件")
        bytes = workspace.read(source, limit)
      } else {
        const file = source.root ? within(safeRoot(source.root), source.file) : locate(source.file)
        bytes = regularFile(file, limit)
      }
      const sha256 = digest(bytes)
      if ((typeof source !== "string" && source.sha256 !== sha256) || (expectedSha256 && expectedSha256 !== sha256))
        throw new Error("定额目录指纹不符，请重新核对文件版本和记录编号")
      return { sha256, entries: readQuotaDirectory(bytes) }
    },
    decodeBase64: data => Buffer.from(data, "base64"),
    labels: (input, entry) => /\.iaz$/i.test(entry.file) ? equipmentLabels(input, entry.labelRules, entry.blockPoints) : entry.labels,
    table: readTable,
    dwg(asset, action, input, working) {
      if (!lstatSync(drawingBridge, { throwIfNoEntry: false })?.isFile())
        throw new Error("本机尚未构建 DWG 组件，请查看 docs/workspace.md 的读图步骤")
      const path = asset && locate(asset.file, working)
      if (asset && (!/\.dwg$/i.test(asset.file) || !asset.sha256)) throw new Error("读取 DWG 需要登记原图和文件指纹")
      const request = { ...input, path, digest: asset?.sha256?.toUpperCase(), action }
      const result = spawnSync("dotnet", [drawingBridge], { input: JSON.stringify(request) + "\n", cwd: dirname(drawingBridge),
        encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 32 * mib })
      if (result.error || !result.stdout) throw new Error("DWG 组件未返回结果，请核对 .NET 桌面运行时和读图依赖")
      const parsed: unknown = JSON.parse(result.stdout)
      if (parsed && typeof parsed === "object") {
        if ("error" in parsed && typeof parsed.error === "string") throw new Error(parsed.error)
        if (result.status === 0 && "data" in parsed) return parsed.data
      }
      throw new Error("未能读取 DWG，请检查图纸和视口")
    },
  }
}
