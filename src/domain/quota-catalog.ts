import type { BillRow } from "../contracts/site.js"
import type { QuotaEntry } from "../contracts/site-ports.js"

function interval(range: string) {
  const match = /^([A-Z]{1,12})(\d{1,10})(?:\s*[~～]\s*([A-Z]{1,12})(\d{1,10}))?$/i.exec(range)
  if (!match) return
  const [, prefix, start, other = prefix, end = start] = match
  if (prefix.toUpperCase() !== other.toUpperCase() || start.length !== end.length || start > end) return
  return { prefix: prefix.toUpperCase(), start, end }
}

export function containsRate(range: string, id: string) {
  const bounds = interval(range)
  if (!bounds || !id.toUpperCase().startsWith(bounds.prefix)) return false
  const n = id.slice(bounds.prefix.length)
  return /^\d+$/.test(n) && n.length === bounds.start.length && bounds.start <= n && n <= bounds.end
}

export function bySpecificity(a: QuotaEntry, b: QuotaEntry) {
  function width(entry: QuotaEntry) {
    const bounds = interval(entry.range)
    return bounds ? Number(bounds.end) - Number(bounds.start) : Infinity
  }
  return width(a) - width(b) || b.depth - a.depth || a.recordId - b.recordId
}

interface Heading extends QuotaEntry {
  section?: string
  codeHints: string[]
  hintRecordId?: number
}

export function headings(entries: QuotaEntry[]): Heading[] {
  const sections = new Map<string, QuotaEntry | null>()
  const rows = entries.map(entry => {
    const section = /^([A-Z](?:\.[A-Z0-9]+){0,16})(?=\s|$|[（(])/i.exec(entry.title)?.[1].toUpperCase()
    if (section) sections.set(section, sections.has(section) ? null : entry)
    return { ...entry, section }
  })
  // 文件里的相邻记录可能属于不同分册。仅沿唯一的章节号向上查找编码。
  return rows.map(row => {
    let chapter = row.section, source: QuotaEntry | null | undefined = row
    while (source) {
      const hints = /编码\s*[:：]\s*(\d{9}(?!\d)(?:\s*[,、，]\s*\d{9}(?!\d))*)/u.exec(source.title)
      if (hints) return { ...row, codeHints: hints[1].split(/\s*[,、，]\s*/u), hintRecordId: source.recordId }
      if (!chapter?.includes(".")) break
      chapter = chapter.slice(0, chapter.lastIndexOf("."))
      source = sections.get(chapter)
    }
    return { ...row, codeHints: [], hintRecordId: undefined }
  })
}

export function reviewRanges(row: BillRow, entries: Heading[]) {
  const prefix = row.code.slice(0, 9)
  const differingRecords = entries.filter(r => r.codeHints.length && !r.codeHints.includes(prefix)).map(r => r.recordId)
  const rates = row.quota ? [row.quota] : row.candidates ?? []
  const uncoveredRates = rates.filter(id => !entries.some(r => containsRate(r.range, id)))
  return { entries, differingRecords, uncoveredRates }
}
