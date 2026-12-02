import { sameFlowStepName } from '@/api/type'

export interface TopologyStep {
  id: string
}

export interface FlowPosition {
  id: string
  column: number
  row: number
}

export interface FlowEdge {
  from: string
  to: string
  route?: 'collector' | 'bypass'
}

export interface FlowLane {
  id: 'floorplan' | 'implementation' | 'verification'
  titleKey: 'flowLaneFloorplan' | 'flowLaneImplementation' | 'flowLaneVerification'
  rowStart: number
  rowSpan: number
}

export interface FlowTopology {
  nodes: FlowPosition[]
  edges: FlowEdge[]
  lanes: FlowLane[]
  columns: number
  rows: number
}

export const SIGNOFF_MILESTONE_ID = 'signoff-package-review'

const floorplan = [
  'Synthesis',
  'Floorplan',
  'preFloorplan',
  'macroPlacement',
  'postFloorplan',
]
const implementation = [
  'preplace',
  'place',
  'diffOpt',
  'cts',
  'legalize',
  'sizer',
  'route',
  'filler',
]
const verification = [
  ['lvs'],
  ['drc'],
  ['antennaCheck'],
  ['postRouteLec'],
  ['RCX', 'sta'],
  ['powerAnalysis', 'emir'],
]
const matches = (step: TopologyStep, names: string[]) =>
  names.some((name) => sameFlowStepName(step.id, name))

export function withSignoffMilestone(
  topology: FlowTopology,
  steps: readonly TopologyStep[],
): FlowTopology {
  const finalStep = steps[steps.length - 1]
  if (
    !finalStep ||
    !matches(finalStep, ['Harden']) ||
    steps.some((step) => matches(step, ['Signoff']))
  )
    return topology
  const finalNode = topology.nodes.find((node) => node.id === finalStep.id)
  if (!finalNode) return topology
  const column = finalNode.column + 1
  return {
    ...topology,
    nodes: [...topology.nodes, { id: SIGNOFF_MILESTONE_ID, column, row: finalNode.row }],
    edges: [...topology.edges, { from: finalNode.id, to: SIGNOFF_MILESTONE_ID }],
    columns: Math.max(topology.columns, column + 1),
  }
}

export function buildFlowTopology(steps: readonly TopologyStep[]): FlowTopology {
  const nodes: FlowPosition[] = []
  const edges: FlowEdge[] = []
  const lanes: FlowLane[] = []
  const filler = steps.findIndex((step) => matches(step, ['filler']))
  const harden = steps.findIndex((step) => matches(step, ['Harden']))
  const verifyEnd = harden < 0 ? steps.length : harden
  const checks = filler < 0 ? [] : steps.slice(filler + 1, verifyEnd)
  const branches = verification
    .map((group) =>
      group.flatMap((name) => checks.filter((step) => matches(step, [name]))),
    )
    .filter((branch) => branch.length)
  const firstImplementation = steps.findIndex((step) => matches(step, implementation))
  const lastFloorplan = steps.reduce(
    (last, step, index) => (matches(step, floorplan) ? index : last),
    -1,
  )
  const split = lastFloorplan >= 0 && firstImplementation > lastFloorplan
  const hasVerification =
    checks.length > 0 &&
    branches.flat().length === checks.length &&
    (branches.length > 1 || split)
  const mainline = hasVerification ? steps.slice(0, filler + 1) : steps
  const join = (from?: TopologyStep, to?: TopologyStep, route?: FlowEdge['route']) => {
    if (from && to) edges.push({ from: from.id, to: to.id, ...(route ? { route } : {}) })
  }
  const addChain = (
    chain: readonly TopologyStep[],
    column: number,
    row: number,
    vertical = false,
  ) => {
    chain.forEach((step, index) => {
      nodes.push({
        id: step.id,
        column: column + (vertical ? 0 : index),
        row: row + (vertical ? index : 0),
      })
      join(chain[index - 1], step)
    })
  }

  if (steps.length <= 4 || (!hasVerification && !split)) {
    steps.forEach((step, index) => {
      nodes.push({ id: step.id, column: index % 8, row: Math.floor(index / 8) })
    })
    // Keep the compact single row while preserving the fork's dependencies.
    if (hasVerification && branches.length > 1) {
      for (let index = 1; index <= filler; index++) join(steps[index - 1], steps[index])
      branches.forEach((branch) => {
        join(
          steps[filler],
          branch[0],
          steps[filler + 1] === branch[0] ? undefined : 'bypass',
        )
        for (let index = 1; index < branch.length; index++)
          join(
            branch[index - 1],
            branch[index],
            steps.indexOf(branch[index]) - steps.indexOf(branch[index - 1]) === 1
              ? undefined
              : 'bypass',
          )
        const leaf = branch[branch.length - 1]
        join(leaf, steps[harden], steps[harden - 1] === leaf ? undefined : 'collector')
      })
      if (harden >= 0) {
        for (let index = harden + 1; index < steps.length; index++)
          join(steps[index - 1], steps[index])
      }
    } else {
      for (let index = 1; index < steps.length; index++)
        join(steps[index - 1], steps[index])
    }
  } else {
    const floorplanCount =
      lastFloorplan >= 0 && (split || firstImplementation < 0) ? lastFloorplan + 1 : 0
    const early = mainline.slice(0, floorplanCount)
    const physical = mainline.slice(floorplanCount)
    if (early.length) {
      addChain(early, 0, lanes.length)
      lanes.push({
        id: 'floorplan',
        titleKey: 'flowLaneFloorplan',
        rowStart: 0,
        rowSpan: 1,
      })
    }
    if (physical.length) {
      const rowStart = lanes.length
      const columns = hasVerification ? physical.length : 8
      physical.forEach((step, index) => {
        nodes.push({
          id: step.id,
          column: index % columns,
          row: rowStart + Math.floor(index / columns),
        })
        join(physical[index - 1], step)
      })
      lanes.push({
        id: 'implementation',
        titleKey: 'flowLaneImplementation',
        rowStart,
        rowSpan: Math.ceil(physical.length / columns),
      })
      join(early[early.length - 1], physical[0])
    }
    if (hasVerification) {
      const rowStart = lanes.length
      const rowSpan = Math.max(...branches.map((branch) => branch.length))
      lanes.push({
        id: 'verification',
        titleKey: 'flowLaneVerification',
        rowStart,
        rowSpan,
      })
      branches.forEach((branch, column) => {
        addChain(branch, column, rowStart, true)
        join(mainline[mainline.length - 1], branch[0])
        join(branch[branch.length - 1], steps[harden], 'collector')
      })
      if (harden >= 0)
        addChain(steps.slice(harden), branches.length, rowStart + (rowSpan - 1) / 2)
    }
  }
  return {
    nodes,
    edges,
    lanes,
    columns: Math.max(0, ...nodes.map((node) => node.column + 1)),
    rows: Math.max(1, ...nodes.map((node) => Math.ceil(node.row + 1))),
  }
}
