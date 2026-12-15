import { expect, it } from 'vitest'
import { extractLogSourceLinks, projectSourcePath } from './logSourceLinks'

it('extracts Verilog, timing, and Tcl locations with either diagnostic syntax', () => {
  expect(
    extractLogSourceLinks(
      [
        '01:23:45 [ERROR] path/to/file.v:42:6: invalid width',
        'Warning: (design.sdc:12), and line 42 of rtl/gcd.v.',
        'Error: line 7 of "RTL files/top.sv"',
        'Error: C:\\project\\scripts\\setup.tcl:8',
        'design.sdc:12',
      ].join('\n'),
    ),
  ).toEqual([
    { file: 'path/to/file.v', line: 42 },
    { file: 'design.sdc', line: 12 },
    { file: 'rtl/gcd.v', line: 42 },
    { file: 'RTL files/top.sv', line: 7 },
    { file: 'C:/project/scripts/setup.tcl', line: 8 },
  ])
})

it('ignores timestamps, non-source paths, and invalid line numbers', () => {
  expect(
    extractLogSourceLinks(
      '[01:23:45] stats.txt:7 rtl/gcd.v:0 foo.sdc:9007199254740992 line 5 of foo.v.bak',
    ),
  ).toEqual([])
})

it('uses paths relative to the project or workspace and rejects external paths', () => {
  const root = '/projects/demo'
  const workspace = root + '/ws_0001'
  expect(projectSourcePath(workspace + '/rtl/gcd.v', root, workspace)).toBe('rtl/gcd.v')
  expect(projectSourcePath(root + '/design.sdc', root, workspace)).toBe('design.sdc')
  expect(projectSourcePath('./rtl/gcd.v', root, workspace)).toBe('rtl/gcd.v')
  expect(projectSourcePath('/projects/demo-other/sdc.tcl', root)).toBeUndefined()
  expect(projectSourcePath('../sdc.tcl', root)).toBeUndefined()
})
