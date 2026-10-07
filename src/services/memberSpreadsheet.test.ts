import { expect, it } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { inspectMemberWorkbook, memberWorkbook } from './memberSpreadsheet'
const archive = (worksheet: string, extra: Record<string, Uint8Array> = {}) =>
  zipSync({
    'xl/workbook.xml': strToU8('<workbook/>'),
    'xl/worksheets/sheet1.xml': strToU8(worksheet),
    ...extra,
  })
it('rejects formulas, extra worksheets, external links and oversized zip entries', () => {
  expect(() => inspectMemberWorkbook(archive('<row><c><f>1+1</f></c></row>'))).toThrow('수식')
  expect(() => inspectMemberWorkbook(archive('<row><c><f/></c></row>'))).toThrow('수식')
  expect(() =>
    inspectMemberWorkbook(
      archive('<row/>', { 'xl/worksheets/hidden-members.xml': strToU8('<row/>') }),
    ),
  ).toThrow('단일')
  expect(() =>
    inspectMemberWorkbook(archive('<row/>', { 'xl/worksheets/sheet2.xml': strToU8('<row/>') })),
  ).toThrow('단일')
  expect(() =>
    inspectMemberWorkbook(
      archive('<row/>', { 'xl/externalLinks/externalLink1.xml': strToU8('<link/>') }),
    ),
  ).toThrow()
  expect(() =>
    inspectMemberWorkbook(archive('<row/>', { oversized: new Uint8Array(9 * 1024 * 1024) })),
  ).toThrow('크기')
  expect(() => inspectMemberWorkbook(new Uint8Array(2 * 1024 * 1024 + 1))).toThrow('2MB')
})
it('writes true string XLSX cells without formulas and preserves leading zero and malicious-looking text', async () => {
  const file = await memberWorkbook([
    {
      id: 'synthetic-first',
      name: '=1+1',
      phone: '01011111234',
      registeredDate: '2026-10-07',
      note: '@SUM(1)',
    },
  ])
  const bytes = new Uint8Array(await file.arrayBuffer())
  inspectMemberWorkbook(bytes)
  const { readSheet } = await import('read-excel-file/browser')
  const rows = await readSheet(file)
  expect(rows[1]).toEqual(['synthetic-first', '=1+1', '01011111234', '2026-10-07', '@SUM(1)'])
})
