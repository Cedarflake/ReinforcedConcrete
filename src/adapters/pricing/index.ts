import type { PricingReader } from "../../contracts/pricing-file.js"
import { ReadArchive } from "../read-archive.js"
import { cjzReader } from "./cjz.js"
import { nativeReader } from "./native.js"

export function openPricing(bytes: Uint8Array, file: string): PricingReader {
  if (/\.cjz$/i.test(file)) return cjzReader(new ReadArchive(bytes))
  if (/\.(iyst|ybkx)$/i.test(file)) return nativeReader(new ReadArchive(bytes), /\.ybkx$/i.test(file))
  throw new Error("请指定 CJZ、iYST 或 YBKX 计价文件")
}
