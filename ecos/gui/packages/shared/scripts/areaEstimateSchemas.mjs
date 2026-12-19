// Regenerate with NODE_PATH pointing to a Zod 4 installation. The desktop bundle
// consumes only these data schemas, so it doesn't need a runtime Zod dependency.
import { URL } from 'node:url'
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
const { z } = createRequire(import.meta.url)('zod')
const identifier = z
  .string()
  .max(256)
  .regex(/^[a-zA-Z_][a-zA-Z0-9_$]*$/)
const utilization = z.number().min(0.25).max(0.95).optional()
const options = {
  targetProfile: z.enum(['mpc-frame', 'mpw', 'free']),
  aspectRatio: z.number().min(0.25).max(4).optional(),
  targetFrequencyMhz: z.number().positive().max(100000).optional(),
  signalIoCount: z.int().min(0).max(1000000).optional(),
  targetCoreUtil: z.number().min(0.01).max(1).optional(),
  utilization,
  overrideUtilizations: z
    .strictObject({
      compact: utilization,
      recommended: utilization,
      headroom: utilization,
    })
    .optional(),
}
const dimension = z.number().positive().max(100000)
const schemas = {
  run: z.strictObject({
    ...options,
    workspacePath: z.string().min(1).max(4096).optional(),
    files: z
      .array(
        z.strictObject({
          path: z
            .string()
            .max(240)
            .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.s?v$/),
          content: z.string().max(2097152),
        }),
      )
      .min(1)
      .max(256)
      .optional(),
    topModule: identifier.optional(),
    clockPort: identifier.optional(),
    noClock: z.boolean().optional(),
  }),
  whatIf: z.strictObject({
    ...options,
    snapshotId: z.string().regex(/^[a-f0-9-]{36}$/),
    hypotheticalMacros: z
      .array(
        z.strictObject({
          name: identifier,
          widthUm: dimension,
          heightUm: dimension,
          count: z.int().min(1).max(10000),
        }),
      )
      .max(64)
      .optional(),
  }),
}
const json = Object.fromEntries(
  Object.entries(schemas).map(([key, schema]) => [
    key,
    z.toJSONSchema(schema, { target: 'draft-7' }),
  ]),
)
writeFileSync(
  new URL('../src/contracts/areaEstimate.schema.json', import.meta.url),
  JSON.stringify(json, null, 2) + '\n',
)
