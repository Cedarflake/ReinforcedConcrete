import iconv from "iconv-lite"

import type { ModelHints } from "../../contracts/setup.js"
import { mib } from "../binary.js"
import { xmlRoot, xmlValue } from "../xml.js"
import { Archive } from "./archive.js"
import { discoverLabels } from "./equipment.js"

export function modelHints(data: Uint8Array): ModelHints {
  const archive = new Archive(data)
  const hints: ModelHints = { labels: [], warnings: [] }
  try {
    const bytes = archive.read("Ps_QdGclData", 4 * mib)
    const encoded = bytes.subarray(0, 120).toString("ascii")
    const encoding = /encoding\s*=\s*["'](?:gb2312|gbk)["']/i.test(encoded) ? "gbk" : "utf8"
    const packet = xmlRoot(iconv.decode(bytes, encoding), "PsDataPacket")
    hints.listRule = xmlValue(packet, "QdkId")
    hints.rateRule = xmlValue(packet, "DekId")
  } catch {
    hints.warnings.push("缺少可读取的清单库或定额库信息")
  }
  try {
    hints.labels = discoverLabels(archive)
  } catch {
    hints.warnings.push("未识别到完整单图底图，保留工程原有读取能力")
  }
  return hints
}
