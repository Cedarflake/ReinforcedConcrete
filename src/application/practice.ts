import type { Session } from "./session.js"

export function practice(call: Session["call"]) {
  const original = call("open_example")
  const version = original.version
  const report = call("check_report", { version })
  const south = call("locate_lines", { version, group: "南窗" })
  const remove = south.items.map(s => s.id)
  const preview = call("plan_change", { version, remove })
  const copy = call("save_copy", { version, planId: preview.planId })
  const diff = call("compare_versions", { before: version, after: copy.version })
  const delta = call("check_report", { version: copy.version })
  const restore = call("plan_change", { version: copy.version, restore: { version, ids: remove } })
  const final = call("save_copy", { version: copy.version, planId: restore.planId })
  const check = call("compare_versions", { before: version, after: final.version })
  const ducts = call("locate_lines", { version, group: "展架" })
  return { original, report, south, preview, copy, diff, delta, restore, final, check, ducts }
}

export type Practice = ReturnType<typeof practice>
