// Generate from a built ecc_web checkout with node scripts/timingEstimateSchemas.mjs <web-root>.
// Only the JSON constraints ship with Studio. Cross-field checks stay in the IPC parser.
import process from 'node:process'
import { URL } from 'node:url'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
const requireWeb = createRequire(resolve(process.argv[2], 'package.json'))
const { z } = requireWeb('zod')
const { eccTimingMeasurementV1Schema, timingEstimateJobRequestSchema } = requireWeb(
  './packages/shared/dist/timingEstimation.js',
)
const { mode, profile, topPaths, sdcContent, congestionAssumption } =
  timingEstimateJobRequestSchema.shape
const schemas = {
  run: z.strictObject({ mode, profile, topPaths, sdcContent, congestionAssumption }),
  whatIf: z.strictObject({ congestionAssumption }),
  measurement: eccTimingMeasurementV1Schema,
}
const json = Object.fromEntries(
  Object.entries(schemas).map(([key, schema]) => [
    key,
    z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }),
  ]),
)
writeFileSync(
  new URL('../src/contracts/timingEstimate.schema.json', import.meta.url),
  JSON.stringify(json, null, 2) + '\n',
)
