export function expressionKey(value: string) {
  const raw = value.replace(/\s/g, "").replaceAll("×", "*")
  const scaled = /^\((.+)\)\*([1-9]\d*)\[倍数\]$/.exec(raw)
  const body = scaled?.[1] ?? raw
  const totals = new Map<string, number>()
  const ventilation = body.startsWith("(")
  const term = ventilation ? /^(\(\d+(?:\.\d+)?\*2\*\(\d+(?:\.\d+)?\+\d+(?:\.\d+)?\)\))(?:\*([1-9]\d{0,3}))?$/
    : /^(\d+(?:\.\d+)?)(?:\*([1-9]\d{0,3}))?$/
  for (const piece of body.split(ventilation ? /\+(?=\()/ : /\+/)) {
    const part = term.exec(piece)
    if (!part) return raw
    totals.set(part[1], (totals.get(part[1]) ?? 0) + Number(part[2] ?? 1))
  }
  return JSON.stringify([scaled?.[2] ?? "1", [...totals].sort()])
}
