import { copyFile, cp, mkdir, readFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { parse } from 'smol-toml'
import { repoRoot } from './launch'

export interface E2EDesignInput {
  inputId: string
  role: string
  path: string
}

/**
 * Project-level RTL import selection, handed to the create mutation so the
 * journey exercises `ecc init` + `ecc rtl import`.
 */
export interface E2EDesignRtlImport {
  filelist?: string
  verilog?: string[]
}

export interface E2EDesign {
  name: string
  /** Created (empty until `ecc init`) project directory under <outDir>/work/<name>. */
  projectRoot: string
  designName: string
  topModule: string
  clockPort: string
  frequencyMhz: number
  /** RTL sources imported into the project at creation. */
  rtlImport: E2EDesignRtlImport
  /** Workspace-level inputs (netlist/def/sdc) outside the RTL import. */
  inputs: E2EDesignInput[]
  parameters: Record<string, unknown>
}

const ROLE_BY_EXTENSION: Record<string, string> = {
  '.v': 'rtl',
  '.sv': 'rtl',
  '.sdc': 'sdc',
  '.f': 'filelist',
}

function roleFor(path: string): string {
  const extension = path.slice(path.lastIndexOf('.'))
  return ROLE_BY_EXTENSION[extension] ?? 'rtl'
}

interface EccTomlDesign {
  design?: {
    name?: string
    top?: string
    rtl?: string[]
    sdc?: string
    clock_port?: string
    frequency_mhz?: number
  }
  params?: Record<string, Record<string, unknown> | unknown>
}

/**
 * Load a design directory containing an ecc.toml (an ecc-ci-designs style
 * self-contained project). The design itself stays untouched as the import
 * SOURCE; the project root is created empty so `ecc init` accepts it and
 * `ecc rtl import` copies the sources into <projectRoot>/rtl/.
 */
export async function prepareDesignProject(
  designDir: string,
  workRoot: string,
): Promise<E2EDesign> {
  const toml = parse(await readFile(join(designDir, 'ecc.toml'), 'utf8')) as EccTomlDesign
  const design = toml.design ?? {}
  const name = basename(designDir)
  const projectRoot = join(workRoot, name)
  const sourceRoot = join(workRoot, `${name}-src`)
  await mkdir(workRoot, { recursive: true })
  await mkdir(projectRoot, { recursive: true })
  await cp(designDir, sourceRoot, { recursive: true })

  const rtl = design.rtl ?? []
  if (rtl.length === 0) throw new Error(`${designDir}/ecc.toml declares no rtl sources`)
  const rtlPaths = rtl.map((relative) => join(sourceRoot, relative))
  const filelistPath = rtlPaths.find((path) => roleFor(path) === 'filelist')
  const rtlImport: E2EDesignRtlImport = filelistPath
    ? { filelist: filelistPath }
    : { verilog: rtlPaths.filter((path) => roleFor(path) === 'rtl') }
  // A design can reference a shared timing file outside its own directory.
  // Stage that file explicitly so the workspace uses the case's clock names.
  const inputs: E2EDesignInput[] = []
  if (design.sdc) {
    const path = join(workRoot, `${name}-timing${extname(design.sdc)}`)
    await copyFile(resolve(designDir, design.sdc), path)
    inputs.push({ inputId: 'timing', role: 'sdc', path })
  } else if (!filelistPath) {
    for (const path of rtlPaths.filter((path) => roleFor(path) === 'sdc')) {
      inputs.push({ inputId: `src-${inputs.length + 1}`, role: 'sdc', path })
    }
  }

  const parameters: Record<string, unknown> = {}
  for (const [section, values] of Object.entries(toml.params ?? {})) {
    if (values !== null && typeof values === 'object') {
      for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
        parameters[`${section}.${key}`] = value
      }
    } else {
      parameters[section] = values
    }
  }

  return {
    name,
    projectRoot,
    designName: design.name ?? name,
    topModule: design.top ?? design.name ?? name,
    clockPort: design.clock_port ?? 'clk',
    frequencyMhz: design.frequency_mhz ?? 100,
    rtlImport,
    inputs,
    parameters,
  }
}

/**
 * Default local design: the gcd example shipped in the ecc submodule (no
 * ecc.toml there, so the config is synthesized here). The source stays
 * outside the project root so `ecc rtl import` copies it into rtl/.
 */
export async function prepareGcdProject(workRoot: string): Promise<E2EDesign> {
  const projectRoot = join(workRoot, 'gcd')
  const sourceRoot = join(workRoot, 'gcd-src')
  await mkdir(projectRoot, { recursive: true })
  await mkdir(sourceRoot, { recursive: true })
  await cp(join(repoRoot, 'ecc/docs/examples/gcd/gcd.v'), join(sourceRoot, 'gcd.v'))
  return {
    name: 'gcd',
    projectRoot,
    designName: 'gcd',
    topModule: 'gcd',
    clockPort: 'clk',
    frequencyMhz: 100,
    rtlImport: { verilog: [join(sourceRoot, 'gcd.v')] },
    inputs: [],
    parameters: {
      'floorplan.core_util': 0.6,
      'cts.max_fanout': 20,
      'placement:place.target_density': 0.2,
    },
  }
}

/** ECOS_E2E_DESIGN_DIR selects an ecc-ci-designs style design; gcd otherwise. */
export async function prepareDesign(workRoot: string): Promise<E2EDesign> {
  const designDir = process.env.ECOS_E2E_DESIGN_DIR
  const design = await (designDir
    ? prepareDesignProject(designDir, workRoot)
    : prepareGcdProject(workRoot))
  if (design.parameters['emir.technology_file_path'] == null) {
    design.parameters['emir.technology_file_path'] = join(
      repoRoot,
      'ecc/test/fixtures/emir/ics55_synthetic.tech',
    )
    console.warn('EMIR uses synthetic process data for flow testing, not signoff.')
  }
  return design
}
