import iconv from "iconv-lite"

import type { PricingReader } from "../../contracts/pricing-file.js"
import { ensure, mib, span, word } from "../binary.js"
import type { ReadArchive } from "../read-archive.js"
import { xmlRoot, xmlValue } from "../xml.js"

const meta = "\u0005PS_SummerInfo"
const document = "\u0005PS_DefaultDocument"

export function nativeReader(archive: ReadArchive, backup: boolean): PricingReader {
  const bytes = archive.read(meta, mib)
  const size = word(bytes, 10)
  ensure(size && bytes[12 + size] === 0, "无法识别计价工程的版本记录")
  const packet = xmlRoot(iconv.decode(span(bytes, 12, size), "gbk"), "PsDataPacket")
  const product = xmlValue(packet, "OemVersion")
  ensure(product && /^YSTI20_[A-Za-z0-9._-]{1,40}$/i.test(product), "未识别为 i20 计价工程")
  const data = archive.read(document, 8 * mib).toString("utf8")
  const version = /_SYSTEMPLATEVERSION=(YSTV[\d.]{1,20})(?=[\0\r\n])/.exec(data)?.[1]
  ensure(version, "无法识别 i20 文档版本")
  const templates = [...data.matchAll(/SJDOC_CREATEMBPATH=([^\r\n\0]{1,512})(?=[\0\r\n])/g)]
  const filename = templates.length === 1 ? templates[0][1].split(/[\\/]/).at(-1) : undefined
  const hint = /^(?:20)?(08|13|24)清单/.exec(filename ?? "")?.[1]
  return {
    header: { format: backup ? "i20-backup" : "i20-project", version, product, units: [],
      templateHint: hint ? "20" + hint : undefined, canReadItems: false, canWrite: false },
    bill() {
      throw new Error("当前仅能读取此 i20 文件的版本和模板提示，请使用软件导出的 CJZ 查询清单")
    },
  }
}
