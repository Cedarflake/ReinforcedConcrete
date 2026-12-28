import { withExtension } from "./src/adapters/extension.js"
import { iazAdapter } from "./src/adapters/iaz/index.js"
import { jsonAdapter } from "./src/adapters/json.js"
import { digest, directory, localPorts, memoryStore } from "./src/adapters/local.js"
import { createSession } from "./src/application/session.js"

export function createLocalSession(projects?: string) {
  return createSession(localPorts(), {
    workspace: projects ? directory(projects) : undefined, formats: [jsonAdapter, iazAdapter],
    plans: memoryStore(), fingerprint: digest,
  })
}

export interface RuntimeOptions {
  projects?: string
  extension?: string
}

export async function openTools({ projects, extension }: RuntimeOptions = {}) {
  const session = createLocalSession(projects)
  const server = extension ? await withExtension(session, extension) : session
  return { tools: server.tools, call: server.dispatch }
}
