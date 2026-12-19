import { expect, it } from 'vitest'
import { parseAreaRun, parseAreaWhatIf } from './areaEstimate.ts'
const request = {
  targetProfile: 'mpc-frame',
  files: [{ path: 'test.v', content: 'module t; endmodule' }],
}
it('checks aggregate UTF-8 bytes, a single source, flat file names and clock options', () => {
  expect(parseAreaRun(request)).toEqual(request)
  for (const invalid of [
    { workspacePath: '/other' },
    { args: [] },
    { clockPort: 'clk', noClock: true },
    { topModule: '--json' },
    { files: [{ path: '../bad.v', content: 'x' }] },
  ])
    expect(() => parseAreaRun({ ...request, ...invalid })).toThrow(
      /预估参数|单一 RTL 来源/,
    )
  expect(() =>
    parseAreaRun({ ...request, files: [...request.files, ...request.files] }),
  ).toThrow('重名')
  expect(() =>
    parseAreaRun({ ...request, files: [{ path: 'a.sv', content: '中'.repeat(700000) }] }),
  ).toThrow('2 MiB')
})
it('rejects snapshot replacement and invalid physical assumptions', () => {
  const input = { targetProfile: 'mpw', snapshotId: '1'.repeat(36) }
  expect(parseAreaWhatIf(input)).toEqual(input)
  for (const invalid of [
    { measurement: {} },
    { targetFrequencyMhz: NaN },
    { signalIoCount: -1 },
    { aspectRatio: 4.1 },
    { hypotheticalMacros: [{ name: 'RAM', widthUm: 0, heightUm: 3, count: 2 }] },
  ])
    expect(() => parseAreaWhatIf({ ...input, ...invalid })).toThrow('What-If')
})
