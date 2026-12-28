import { withExtension } from "./src/adapters/extension.js"
import { iazAdapter } from "./src/adapters/iaz/index.js"
import { jsonAdapter } from "./src/adapters/json.js"
import { digest, localPorts, memoryStore } from "./src/adapters/local.js"
import { localSite } from "./src/adapters/site-files.js"
import { createSession } from "./src/application/session.js"
import { createWorkspace } from "./src/application/workspace.js"

export function createLocalSession(projects?: string, profile?: string) {
  const ports = localSite([jsonAdapter, iazAdapter], projects, profile)
  const core = createSession(localPorts(), {
    workspace: ports.workspace, formats: ports.formats,
    plans: memoryStore(), fingerprint: digest,
  })
  const workspace = createWorkspace(ports)
  const names = new Set(workspace.tools.map(t => t.name))
  if (core.tools.some(t => names.has(t.name))) throw new Error("工程工具与基础操作重名")
  return {
    tools: [...core.tools, ...workspace.tools],
    call: core.call, project: workspace.call,
    dispatch(name: string, args: unknown = {}) {
      return names.has(name) ? workspace.dispatch(name, args) : core.dispatch(name, args)
    },
  }
}

export interface RuntimeOptions {
  projects?: string
  profile?: string
  extension?: string
}

export async function openTools({ projects, profile, extension }: RuntimeOptions = {}) {
  const session = createLocalSession(projects, profile)
  const server = extension ? await withExtension(session, extension) : session
  return { tools: server.tools, call: server.dispatch }
}
