import { registry } from "../contracts/operations.js"
import type { SitePorts } from "../contracts/site-ports.js"
import { auditOperations } from "./audit.js"
import { deliveryOperations } from "./delivery.js"
import { drawingOperations } from "./drawings.js"
import { measureOperations } from "./measure.js"
import { modelOperations } from "./models.js"
import { pricingOperations } from "./pricing.js"
import { pricingFileOperations } from "./pricing-files.js"
import { reportOperations } from "./reports.js"
import { routeOperations } from "./routes.js"
import { scheduleOperations } from "./schedules.js"
import { setupOperations } from "./setup.js"
import { site } from "./site.js"

export function createWorkspace(ports: SitePorts) {
  const current = site(ports)
  return registry({
    ...setupOperations(current),
    ...drawingOperations(current),
    ...measureOperations(current),
    ...modelOperations(current),
    ...routeOperations(current),
    ...pricingOperations(current),
    ...pricingFileOperations(current),
    ...reportOperations(current),
    ...auditOperations(current),
    ...scheduleOperations(current),
    ...deliveryOperations(current),
  })
}
