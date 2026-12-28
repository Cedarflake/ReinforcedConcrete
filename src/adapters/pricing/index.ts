import { pricingFormat } from "../../contracts/pricing-file.js"
import type { PricingReader } from "../../contracts/pricing-file.js"
import { ReadArchive } from "../read-archive.js"
import { cjzReader } from "./cjz.js"
import { nativeReader } from "./native.js"

export function openPricing(bytes: Uint8Array, file: string): PricingReader {
  const format = pricingFormat(file)
  if (!format) throw new Error("请指定 CJZ、iYST、MBGX 或 YBKX 计价文件")
  if (bytes.length >= 8 && Buffer.from(bytes.subarray(0, 8)).toString("hex") === "d0cf11e0a1b11ae1")
    throw new Error("当前只支持 ZIP 计价文件，旧式复合文档请在软件内另存或导出 CJZ")
  const archive = new ReadArchive(bytes)
  return format === "cjz" ? cjzReader(archive) : nativeReader(archive, format)
}
