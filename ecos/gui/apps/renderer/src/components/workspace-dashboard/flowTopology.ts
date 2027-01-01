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
  route?: 'collector' | 'bypass' | 'stacked-entry' | 'mid-collector'
}

export interface FlowLane {
  id: keyof typeof laneTitles
  titleKey: (typeof laneTitles)[FlowLane['id']]
  rowStart: number
  rowSpan: number
  colStart: number
  colSpan: number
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
// The four PlaceOpt implementation cards fit on one row. Historical ledgers
// retain their extra cards and split at CTS below.
const placement = ['placement', 'cts', 'preplace', 'diff_opt', 'diff_sizing']
const routing = [
  'legalization',
  'legalize',
  'sizer',
  'Timing optimization',
  'routing',
  'filler',
]
const implementation = [...placement, ...routing]
const laneTitles = {
  floorplan: 'flowLaneFloorplan',
  placement: 'flowLanePlacement',
  routing: 'flowLaneRouting',
  implementation: 'flowLaneImplementation',
  verification: 'flowLaneVerification',
} as const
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
    lanes: topology.lanes.map((lane) =>
      lane.id === 'verification'
        ? { ...lane, colSpan: Math.max(lane.colSpan, column - lane.colStart + 1) }
        : lane,
    ),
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
  const splitFloorplan = lastFloorplan >= 0 && firstImplementation > lastFloorplan
  const floorplanCount =
    lastFloorplan >= 0 && (splitFloorplan || firstImplementation < 0)
      ? lastFloorplan + 1
      : 0
  const physicalSteps = steps.slice(
    floorplanCount,
    filler >= 0 ? filler + 1 : steps.length,
  )
  const clockTree = physicalSteps.findIndex((step) => matches(step, ['cts']))
  const splitImplementation =
    physicalSteps.length > 4 &&
    clockTree >= 0 &&
    physicalSteps.slice(clockTree + 1).some((step) => matches(step, routing))
  const hasVerification =
    checks.length > 0 &&
    branches.flat().length === checks.length &&
    (branches.length > 1 || splitFloorplan || splitImplementation)
  const mainline = hasVerification ? steps.slice(0, filler + 1) : steps
  const early = mainline.slice(0, floorplanCount)
  const physical = mainline.slice(floorplanCount)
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

  let rowStart = 0
  const addLane = (id: FlowLane['id'], rowSpan: number, firstNode: number) => {
    const columns = nodes.slice(firstNode).map((node) => node.column)
    const colStart = Math.min(...columns)
    lanes.push({
      id,
      titleKey: laneTitles[id],
      rowStart,
      rowSpan,
      colStart,
      colSpan: Math.max(...columns) - colStart + 1,
    })
    rowStart += rowSpan
  }
  const addStage = (
    id: FlowLane['id'],
    stage: readonly TopologyStep[],
    columns = stage.length,
  ) => {
    if (!stage.length) return
    const firstNode = nodes.length
    stage.forEach((step, index) => {
      nodes.push({
        id: step.id,
        column: index % columns,
        row: rowStart + Math.floor(index / columns),
      })
      join(stage[index - 1], step)
    })
    addLane(id, Math.ceil(stage.length / columns), firstNode)
  }

  if (
    steps.length <= 4 ||
    (!hasVerification && !splitFloorplan && !splitImplementation)
  ) {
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
    addStage('floorplan', early)
    join(early[early.length - 1], physical[0])
    if (splitImplementation) {
      addStage('placement', physical.slice(0, clockTree + 1))
      join(physical[clockTree], physical[clockTree + 1])
      addStage('routing', physical.slice(clockTree + 1))
    } else {
      addStage('implementation', physical, hasVerification ? physical.length : 8)
    }
    if (hasVerification) {
      const firstNode = nodes.length
      const rowSpan = Math.max(...branches.map((branch) => branch.length))
      const singleChecks = branches.filter((branch) => branch.length === 1)
      const chainChecks = branches.filter((branch) => branch.length > 1)
      const stackSingles = chainChecks.length > 0 && singleChecks.length >= 2
      const singleColCount = stackSingles ? Math.ceil(singleChecks.length / 2) : 0
      if (stackSingles) {
        singleChecks.forEach(([step], index) => {
          const bottomRow = index % 2 === 1
          nodes.push({
            id: step.id,
            column: Math.floor(index / 2),
            row: rowStart + Number(bottomRow),
          })
          join(steps[filler], step, bottomRow ? 'stacked-entry' : undefined)
          join(step, steps[harden], bottomRow ? 'collector' : 'mid-collector')
        })
      }
      const remainingBranches = stackSingles ? chainChecks : branches
      remainingBranches.forEach((branch, index) => {
        addChain(branch, singleColCount + index, rowStart, true)
        join(steps[filler], branch[0])
        join(branch[branch.length - 1], steps[harden], 'collector')
      })
      if (harden >= 0)
        addChain(
          steps.slice(harden),
          singleColCount + remainingBranches.length,
          rowStart + (rowSpan - 1) / 2,
        )
      addLane('verification', rowSpan, firstNode)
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
