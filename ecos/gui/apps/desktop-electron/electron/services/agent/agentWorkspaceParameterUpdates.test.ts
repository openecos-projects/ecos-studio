import type { DesktopAgentWorkspaceRerunParameterPatch } from '@ecos-studio/shared'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearWorkspaceParameterCatalogCache,
  rememberWorkspaceParameterCatalog,
} from '../workspaceParameterCatalogCache'
import {
  deriveAgentWorkspaceParameterUpdates,
  readAgentWorkspaceParameterValues,
  resolveAgentWorkspaceKnobs,
} from './agentWorkspaceParameterUpdates'

const CTS_PATCH: DesktopAgentWorkspaceRerunParameterPatch[] = [
  { knob_id: 'cts.skew_bound', value: 0.08 },
  { knob_id: 'cts.max_buf_tran', value: 0.12 },
  { knob_id: 'cts.root_input_slew', value: 0.05 },
  { knob_id: 'cts.max_sink_tran', value: 0.15 },
  { knob_id: 'cts.max_cap', value: 0.2 },
  { knob_id: 'cts.max_fanout', value: 16 },
  { knob_id: 'cts.routing_layer', value: [2, 4] },
  { knob_id: 'cts.buffer_type', value: ['BUF_X1', 'BUF_X2'] },
]
const CTS_PARAMETERS = {
  'cts.skew_bound': '0.08',
  'cts.max_buf_tran': '0.12',
  'cts.root_input_slew': '0.05',
  'cts.max_sink_tran': '0.15',
  'cts.max_cap': '0.2',
  'cts.max_fanout': 16,
  'cts.routing_layer': [2, 4],
  'cts.buffer_type': ['BUF_X1', 'BUF_X2'],
}

// CTS entries with knob ids from the current ECC workspace_spec.describe catalog.
const CTS_CATALOG_DISCOVERY = {
  parameterCatalog: [
    {
      id: 'cts.max_fanout',
      type: 'int',
      range: [1, 200],
      display_key: 'max_fanout',
      knob_id: 'cts.max_fanout',
    },
    { id: 'cts.skew_bound', type: 'str', knob_id: 'cts.skew_bound' },
    { id: 'cts.max_buf_tran', type: 'str', knob_id: 'cts.max_buf_tran' },
    { id: 'cts.root_input_slew', type: 'str', knob_id: 'cts.root_input_slew' },
    { id: 'cts.max_sink_tran', type: 'str', knob_id: 'cts.max_sink_tran' },
    { id: 'cts.max_cap', type: 'str', knob_id: 'cts.max_cap' },
    { id: 'cts.routing_layer', type: 'list[int]', knob_id: 'cts.routing_layer' },
    { id: 'cts.buffer_type', type: 'list[str]', knob_id: 'cts.buffer_type' },
  ],
}

const RETIRED_CTS_PATCH: DesktopAgentWorkspaceRerunParameterPatch[] = [
  { knob_id: 'cts.wirelength_unit_um', value: 0.5 },
  { knob_id: 'cts.wirelength_iterations', value: 4 },
  { knob_id: 'cts.slew_steps', value: 4 },
  { knob_id: 'cts.cap_steps', value: 4 },
  { knob_id: 'cts.char_buf_redundancy_pct', value: 0.1 },
  { knob_id: 'cts.force_branch_buffer', value: true },
  { knob_id: 'cts.htree_depth_explore_window', value: 2 },
  { knob_id: 'cts.htree_topology_tolerance', value: 0.1 },
  { knob_id: 'cts.enable_analytical_htree', value: true },
  { knob_id: 'cts.enable_sink_clustering', value: true },
]

const CATALOG_DISCOVERY = {
  parameterCatalog: [
    {
      id: 'design.frequency_mhz',
      display_key: 'frequency_max',
      knob_id: 'design.frequency_max',
      type: 'positive',
    },
    {
      id: 'floorplan.core_util',
      display_key: 'utilization',
      knob_id: 'floorplan.utilization',
      type: 'number',
      range: [0.01, 1],
    },
    {
      id: 'place.routability_opt_flag',
      knob_id: 'place.routability_opt',
      appliesTo: 'placement',
      type: 'boolean',
    },
    {
      // Catalog-only knob: validated from the catalog type/range.
      id: 'place.gp_noise_ratio',
      knob_id: 'place.gp_noise_ratio',
      type: 'number',
      range: [0, 1],
    },
    {
      // Not an Agent knob: excluded from the whitelist.
      id: 'floorplan.core_margin',
      display_key: 'margin',
      type: 'number',
    },
  ],
}

afterEach(() => {
  clearWorkspaceParameterCatalogCache()
})

describe('Agent Workspace parameter mapping', () => {
  it('shapes the common CTS knobs from the cold-cache fallback', () => {
    expect(deriveAgentWorkspaceParameterUpdates(CTS_PATCH)).toEqual({
      workspace_parameters: CTS_PARAMETERS,
      step_configurations: [],
    })
  })

  it('reads logical values only from ECC canonical domain projections', () => {
    const values = readAgentWorkspaceParameterValues(
      {
        'design.frequency_mhz': 200,
        'placement:place.target_density': 0.4,
        'placement:place.routability_opt_flag': 0,
        'cts.skew_bound': 0.08,
        'route.RT.-thread_number': 8,
      },
      {},
    )

    expect(values).toMatchObject({
      'design.frequency_max': 200,
      'place.target_density': 0.4,
      'place.routability_opt': false,
      'cts.skew_bound': 0.08,
      'route.thread_number': 8,
    })
  })

  it('lets Backend Step Options override the workspace-wide knob values', () => {
    const values = readAgentWorkspaceParameterValues(
      {
        'placement:place.target_density': 0.4,
        'cts.skew_bound': '0.08',
      },
      {
        placement: { 'place.target_density': 0.55 },
        cts: { 'cts.skew_bound': '0.12' },
      },
    )

    expect(values).toMatchObject({
      'place.target_density': 0.55,
      'cts.skew_bound': 0.12,
    })
  })

  it('derives the exact ECC commands from a validated logical patch', () => {
    expect(
      deriveAgentWorkspaceParameterUpdates([
        { knob_id: 'place.routability_opt', value: false },
        { knob_id: 'cts.skew_bound', value: 0.08 },
        { knob_id: 'route.thread_number', value: 8 },
      ]),
    ).toEqual({
      workspace_parameters: {
        'placement:place.routability_opt_flag': 0,
        'cts.skew_bound': '0.08',
        'route.RT.-thread_number': '8',
      },
      step_configurations: [],
    })
  })

  it('keeps the legacy misspelled utilization knob id readable', () => {
    expect(
      deriveAgentWorkspaceParameterUpdates([
        { knob_id: 'floorplan.utilitization', value: 0.7 },
      ]),
    ).toEqual({
      workspace_parameters: { 'floorplan.core_util': 0.7 },
      step_configurations: [],
    })
  })
})

// This suite covers ECC workspace parameter projection. The static rerun
// allowlists in workspaceRerun.ts and ecos/agent intentionally exclude the ten retired CTS knobs.
describe('catalog-driven Agent Workspace parameter mapping', () => {
  it.each([
    { name: 'a cold cache', catalog: null },
    { name: 'the current CTS catalog', catalog: CTS_CATALOG_DISCOVERY },
  ])('enforces the CTS max fanout bound with $name', ({ catalog }) => {
    clearWorkspaceParameterCatalogCache()
    if (catalog) rememberWorkspaceParameterCatalog(catalog)

    expect(
      deriveAgentWorkspaceParameterUpdates([{ knob_id: 'cts.max_fanout', value: 200 }]),
    ).toEqual({
      workspace_parameters: { 'cts.max_fanout': 200 },
      step_configurations: [],
    })
    expect(
      deriveAgentWorkspaceParameterUpdates([{ knob_id: 'cts.max_fanout', value: 201 }]),
    ).toBeNull()
  })

  it.each([
    { name: 'wider', range: [0.05, 1.0], accepted: 0.95, rejected: [0.98, 0.08] },
    { name: 'tighter', range: [0.2, 0.8], accepted: 0.8, rejected: [0.85, 0.15] },
  ])(
    'intersects the Studio density range with a $name catalog range',
    ({ range, accepted, rejected }) => {
      const knob_id = 'place.target_density'
      rememberWorkspaceParameterCatalog({
        parameterCatalog: [
          { id: knob_id, knob_id, type: 'number', appliesTo: 'placement', range },
        ],
      })

      expect(
        deriveAgentWorkspaceParameterUpdates([{ knob_id, value: accepted }]),
      ).toEqual({
        workspace_parameters: { [`placement:${knob_id}`]: accepted },
        step_configurations: [],
      })
      for (const value of rejected) {
        expect(deriveAgentWorkspaceParameterUpdates([{ knob_id, value }])).toBeNull()
      }
    },
  )

  it.each([
    ['place.num_threads', 'place.num_threads', [0, 64], [1, 64], [1, 64], [0, 65]],
    [
      'place.density_weight',
      'place.density_weight',
      [-1, 1],
      [0, 1],
      [0, 1],
      [-0.5, 1.5],
    ],
    [
      'place.cell_padding_x',
      'place.cell_padding_x',
      [-5, 10],
      [0, 10],
      [0, 10],
      [-1, 11],
    ],
    [
      'design.frequency_max',
      'design.frequency_mhz',
      [-10, 5000],
      [0, 5000],
      [1, 5000],
      [-1, 0, 5001],
    ],
  ] as const)(
    'preserves the built-in minimum and catalog maximum for %s',
    (knob_id, id, range, effectiveRange, accepted, rejected) => {
      const step = id.startsWith('place.') ? 'placement' : 'synthesis'
      rememberWorkspaceParameterCatalog({
        parameterCatalog: [{ id, knob_id, range, appliesTo: step }],
      })
      const parameter = step === 'placement' ? `placement:${id}` : id

      expect(resolveAgentWorkspaceKnobs()[knob_id].range).toEqual(effectiveRange)
      for (const value of accepted) {
        expect(deriveAgentWorkspaceParameterUpdates([{ knob_id, value }])).toEqual({
          workspace_parameters: { [parameter]: value },
          step_configurations: [],
        })
      }
      for (const value of rejected) {
        expect(deriveAgentWorkspaceParameterUpdates([{ knob_id, value }])).toBeNull()
      }
    },
  )

  it('enforces a tighter catalog range for CTS max fanout', () => {
    rememberWorkspaceParameterCatalog({
      parameterCatalog: [
        { id: 'cts.max_fanout', knob_id: 'cts.max_fanout', type: 'int', range: [1, 64] },
      ],
    })

    expect(
      deriveAgentWorkspaceParameterUpdates([{ knob_id: 'cts.max_fanout', value: 64 }]),
    ).toEqual({
      workspace_parameters: { 'cts.max_fanout': 64 },
      step_configurations: [],
    })
    expect(
      deriveAgentWorkspaceParameterUpdates([{ knob_id: 'cts.max_fanout', value: 65 }]),
    ).toBeNull()
  })

  it('rejects values when the Studio and catalog ranges are disjoint', () => {
    const knob_id = 'cts.max_fanout'
    rememberWorkspaceParameterCatalog({
      parameterCatalog: [{ id: knob_id, knob_id, type: 'int', range: [201, 250] }],
    })

    expect(deriveAgentWorkspaceParameterUpdates([{ knob_id, value: 200 }])).toBeNull()
    expect(deriveAgentWorkspaceParameterUpdates([{ knob_id, value: 201 }])).toBeNull()
  })

  it('projects all eight CTS workspace knobs advertised by the current catalog', () => {
    rememberWorkspaceParameterCatalog(CTS_CATALOG_DISCOVERY)

    expect(Object.keys(resolveAgentWorkspaceKnobs()).sort()).toEqual(
      CTS_PATCH.map(({ knob_id }) => knob_id).sort(),
    )
    expect(readAgentWorkspaceParameterValues(CTS_PARAMETERS, {})).toEqual(
      Object.fromEntries(CTS_PATCH.map(({ knob_id, value }) => [knob_id, value])),
    )
    expect(deriveAgentWorkspaceParameterUpdates(CTS_PATCH)).toEqual({
      workspace_parameters: CTS_PARAMETERS,
      step_configurations: [],
    })
    expect(
      deriveAgentWorkspaceParameterUpdates([{ knob_id: 'cts.skew_bound', value: 1.01 }]),
    ).toBeNull()
  })

  it('preserves value shaping for retired CTS knobs explicitly advertised by a runtime', () => {
    rememberWorkspaceParameterCatalog({
      parameterCatalog: [
        // These numeric-string entries use the types emitted by ECC d3d15f2b.
        {
          id: 'cts.wirelength_iterations',
          knob_id: 'cts.wirelength_iterations',
          type: 'str',
        },
        { id: 'cts.slew_steps', knob_id: 'cts.slew_steps', type: 'str' },
        { id: 'cts.cap_steps', knob_id: 'cts.cap_steps', type: 'str' },
        {
          id: 'cts.enable_analytical_htree',
          knob_id: 'cts.enable_analytical_htree',
          type: 'bool',
        },
      ],
    })

    expect(Object.keys(resolveAgentWorkspaceKnobs()).sort()).toEqual([
      'cts.cap_steps',
      'cts.enable_analytical_htree',
      'cts.slew_steps',
      'cts.wirelength_iterations',
    ])
    expect(
      readAgentWorkspaceParameterValues(
        {
          'cts.wirelength_iterations': '3',
          'cts.slew_steps': '10',
          'cts.cap_steps': '10',
          'cts.enable_analytical_htree': 1,
        },
        {},
      ),
    ).toEqual({
      'cts.wirelength_iterations': 3,
      'cts.slew_steps': 10,
      'cts.cap_steps': 10,
      'cts.enable_analytical_htree': true,
    })
    expect(
      deriveAgentWorkspaceParameterUpdates([
        { knob_id: 'cts.wirelength_iterations', value: 4 },
        { knob_id: 'cts.slew_steps', value: 8 },
        { knob_id: 'cts.cap_steps', value: 12 },
        { knob_id: 'cts.enable_analytical_htree', value: true },
      ]),
    ).toEqual({
      workspace_parameters: {
        'cts.wirelength_iterations': '4',
        'cts.slew_steps': '8',
        'cts.cap_steps': '12',
        'cts.enable_analytical_htree': 1,
      },
      step_configurations: [],
    })
    for (const knob_id of [
      'cts.wirelength_iterations',
      'cts.slew_steps',
      'cts.cap_steps',
    ]) {
      for (const value of [4.5, 0, '4']) {
        expect(deriveAgentWorkspaceParameterUpdates([{ knob_id, value }])).toBeNull()
      }
    }
  })

  it.each([
    { name: 'a cold cache', catalog: null },
    {
      name: 'a catalog without knob ids',
      catalog: {
        parameterCatalog: [{ id: 'cts.wirelength_iterations', type: 'str' }],
      },
    },
    { name: 'the current catalog', catalog: CTS_CATALOG_DISCOVERY },
  ])('excludes all retired CTS knobs with $name', ({ catalog }) => {
    clearWorkspaceParameterCatalogCache()
    if (catalog) rememberWorkspaceParameterCatalog(catalog)

    const knobs = resolveAgentWorkspaceKnobs()
    for (const patch of RETIRED_CTS_PATCH) {
      expect(knobs).not.toHaveProperty([patch.knob_id])
      expect(deriveAgentWorkspaceParameterUpdates([patch])).toBeNull()
    }
  })

  it('whitelists catalog knob ids and maps them to the catalog spec keys', () => {
    rememberWorkspaceParameterCatalog(CATALOG_DISCOVERY)
    const knobs = resolveAgentWorkspaceKnobs()

    expect(Object.keys(knobs).sort()).toEqual([
      'design.frequency_max',
      'floorplan.utilitization',
      'floorplan.utilization',
      'place.gp_noise_ratio',
      'place.routability_opt',
    ])
    expect(knobs['floorplan.utilization'].parameter).toBe('floorplan.core_util')
    expect(knobs['place.gp_noise_ratio'].range).toEqual([0, 1])
  })

  it('accepts the canonical alias when an old ECC catalog is cached', () => {
    rememberWorkspaceParameterCatalog({
      parameterCatalog: [
        {
          id: 'floorplan.core_util',
          display_key: 'utilization',
          knob_id: 'floorplan.utilitization',
          type: 'number',
          range: [0.01, 1],
        },
      ],
    })

    expect(resolveAgentWorkspaceKnobs()['floorplan.utilization'].parameter).toBe(
      'floorplan.core_util',
    )
    expect(
      deriveAgentWorkspaceParameterUpdates([
        { knob_id: 'floorplan.utilization', value: 0.7 },
      ]),
    ).toEqual({
      workspace_parameters: { 'floorplan.core_util': 0.7 },
      step_configurations: [],
    })
  })

  it('keeps independent step values when two knobs bind the same parameter', () => {
    rememberWorkspaceParameterCatalog({
      parameterCatalog: [
        {
          id: 'place.timing_sizing_action',
          knob_id: 'place.sizing_action',
          type: 'str',
          appliesTo: 'placement',
        },
        {
          id: 'place.timing_sizing_action',
          knob_id: 'diff_opt.sizing_action',
          type: 'str',
          appliesTo: 'diff_opt',
        },
      ],
    })
    const patch = [
      { knob_id: 'place.sizing_action', value: 'up' },
      { knob_id: 'diff_opt.sizing_action', value: 'down' },
    ]
    expect(deriveAgentWorkspaceParameterUpdates(patch)?.workspace_parameters).toEqual({
      'placement:place.timing_sizing_action': 'up',
      'diff_opt:place.timing_sizing_action': 'down',
    })
    expect(
      readAgentWorkspaceParameterValues(
        {},
        {
          placement: { 'place.timing_sizing_action': 'up' },
          diff_opt: { 'place.timing_sizing_action': 'down' },
        },
      ),
    ).toEqual(Object.fromEntries(patch.map((item) => [item.knob_id, item.value])))
  })

  it('addresses the same knob independently on two ECC steps', () => {
    rememberWorkspaceParameterCatalog({
      parameterCatalog: [
        {
          id: 'place.timing_sizing_action',
          knob_id: 'place.sizing_action',
          type: 'str',
          appliesTo: 'placement, diff_opt',
        },
      ],
    })
    const patch = [
      { knob_id: 'place.sizing_action', step: 'placement', value: 'up' },
      { knob_id: 'place.sizing_action', step: 'diff_opt', value: 'down' },
    ]
    expect(deriveAgentWorkspaceParameterUpdates(patch)?.workspace_parameters).toEqual({
      'placement:place.timing_sizing_action': 'up',
      'diff_opt:place.timing_sizing_action': 'down',
    })
    expect(
      deriveAgentWorkspaceParameterUpdates([{ ...patch[0]!, step: 'routing' }]),
    ).toBeNull()
  })

  it('rejects conflicting canonical and legacy values for one parameter', () => {
    rememberWorkspaceParameterCatalog(CATALOG_DISCOVERY)

    expect(
      deriveAgentWorkspaceParameterUpdates([
        { knob_id: 'floorplan.utilization', value: 0.7 },
        { knob_id: 'floorplan.utilitization', value: 0.8 },
      ]),
    ).toBeNull()
  })

  it('derives updates from the catalog whitelist, honoring catalog ranges', () => {
    rememberWorkspaceParameterCatalog(CATALOG_DISCOVERY)

    expect(
      deriveAgentWorkspaceParameterUpdates([
        { knob_id: 'floorplan.utilization', value: 0.7 },
        { knob_id: 'place.routability_opt', value: true },
      ]),
    ).toEqual({
      workspace_parameters: {
        'floorplan.core_util': 0.7,
        'placement:place.routability_opt_flag': 1,
      },
      step_configurations: [],
    })
    expect(
      deriveAgentWorkspaceParameterUpdates([
        { knob_id: 'floorplan.utilization', value: 1.5 },
      ]),
    ).toBeNull()
    // Not a knob per the catalog (no knob_id).
    expect(
      deriveAgentWorkspaceParameterUpdates([
        { knob_id: 'floorplan.core_margin', value: 2 },
      ]),
    ).toBeNull()
  })

  it('reads workspace values through the catalog knob mapping', () => {
    rememberWorkspaceParameterCatalog(CATALOG_DISCOVERY)

    const values = readAgentWorkspaceParameterValues(
      {
        'design.frequency_mhz': 120,
        'floorplan.core_util': 0.55,
        'placement:place.routability_opt_flag': 1,
      },
      {},
    )
    expect(values).toEqual({
      'design.frequency_max': 120,
      'floorplan.utilization': 0.55,
      'place.routability_opt': true,
    })
  })

  it('falls back to the built-in table when the catalog lacks knob_id fields', () => {
    rememberWorkspaceParameterCatalog({
      parameterCatalog: [{ id: 'design.frequency_mhz', display_key: 'frequency_max' }],
    })
    expect(resolveAgentWorkspaceKnobs()['design.frequency_max'].parameter).toBe(
      'design.frequency_mhz',
    )
    expect(resolveAgentWorkspaceKnobs()['cts.max_fanout']).toBeDefined()

    clearWorkspaceParameterCatalogCache()
    expect(resolveAgentWorkspaceKnobs()['cts.max_fanout']).toBeDefined()
  })
})
