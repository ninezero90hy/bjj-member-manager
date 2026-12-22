import assert from 'node:assert/strict'
import { link, mkdir, rm, mkdtemp } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { array, catalog, nonemptyText, object, parseAttempt, readJson, saveJson } from './input.ts'
import { buildReport, caseKey } from './outcomes.ts'

const bundle = process.env.BJJ_ARTIFACT_NODE_MODULES
const requireArtifact = bundle
  ? createRequire(join(resolve(bundle), 'bjj-xlsx.cjs'))
  : createRequire(import.meta.url)
const artifact = await import(pathToFileURL(requireArtifact.resolve('@oai/artifact-tool')).href)
const { FileBlob, SpreadsheetFile } = artifact
const previousSheet = '현행 재검증'
const verificationSheet = '#307 케이스 판정'
const summarySheet = '#307 결과 집계'
const historySheet = '#307 시도 이력'
const purchaseDateVerification = {
  cases: new Set(['321-F01', '321-F02', '321-E01', '321-E02', '321-R01', '321-R02']),
  date: '2026-12-22',
  version: 'aa97b49d8fb3f85c49f034c6120ef0de8f344658',
  evidence: 'https://github.com/ninezero90hy/bjj-member-manager/issues/321#issuecomment-7938737784',
}
const dateKey = (date) => date ?? '날짜 지정 없음'
function note(fact) {
  const checked = JSON.stringify(fact.actual)
  const description = [checked, fact.unavailable && '미확인 ' + fact.unavailable]
    .filter(Boolean)
    .join(' · ')
  return description + (fact.source ? ' [' + fact.source + ']' : '')
}
const evidenceText = (facts) =>
  Object.entries(facts)
    .map(([name, value]) => name + ' ' + note(value))
    .join('\n')
const policyText = (policy) => (policy ? [policy.basis, policy.conflict].join('\n') : '')
const rowData = (row) => [
  row.status,
  row.checkedAt,
  evidenceText(row.preparation),
  evidenceText(row.observations),
  row.reason,
  policyText(row.policy),
]

function originalRows(workbook) {
  const sheet = workbook.worksheets.getItem(previousSheet)
  const used = sheet.getUsedRange()
  const records = sheet
    .getRange(`A7:N${used.rowIndex + used.rowCount}`)
    .values.filter(([id]) => typeof id === 'string' && id.trim())
  const header = sheet.getRange('A3').values[0][0]
  const context =
    typeof header === 'string' &&
    /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) KST\s*·\s*운영 배포 ([a-f0-9]{7,40})\b/.exec(header)
  const cases = catalog(
    records.map(
      ([id, rawDate, , condition, expected, , , environment, actual, outcome, , , , reference]) => {
        const date = rawDate === '2026-12-21→22' ? '2026-12-21~2026-12-22' : rawDate
        const archived =
          context &&
          outcome === '성공' &&
          ['운영 D1', '운영 키오스크·D1', '운영 관리자·D1'].includes(environment) &&
          typeof actual === 'string' &&
          actual.trim() &&
          typeof reference === 'string' &&
          reference.trim()
        const confirmedVersion =
          context &&
          date === purchaseDateVerification.date &&
          purchaseDateVerification.version.startsWith(context[3]) &&
          purchaseDateVerification.cases.has(id) &&
          environment === '운영 관리자·D1'
        const archive = archived
          ? {
              version: confirmedVersion ? purchaseDateVerification.version : undefined,
              recordedAt: new Date(context[1] + 'T' + context[2] + '+09:00').toISOString(),
              actual,
              source: [
                '원본 현행 재검증',
                environment,
                reference,
                confirmedVersion && purchaseDateVerification.evidence,
              ]
                .filter(Boolean)
                .join(' · '),
            }
          : undefined
        return { id, date, condition, expected, archive }
      },
    ),
  )
  const previous = new Map(
    cases.map((entry, index) => [
      caseKey(entry),
      [records[index][6], records[index][5]].filter(Boolean).join(' · '),
    ]),
  )
  return { cases, previous }
}

async function importWorkbook(file) {
  return SpreadsheetFile.importXlsx(await FileBlob.load(file))
}

async function writeWorkbook(workbook, destination) {
  const target = resolve(destination)
  await mkdir(dirname(target), { recursive: true })
  const dir = await mkdtemp(join(dirname(target), '.bjj-307-'))
  const temp = join(dir, 'report.xlsx')
  try {
    await (await SpreadsheetFile.exportXlsx(workbook)).save(temp)
    const reopened = await importWorkbook(temp)
    assert.deepEqual(
      reopened.worksheets.getItem(summarySheet).getRange('C5:E6').values,
      workbook.worksheets.getItem(summarySheet).getRange('C5:E6').values,
    )
    await link(temp, target)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function makeTable(workbook, name, headers, data, cols, nameForTable) {
  const sheet = workbook.worksheets.add(name)
  sheet.showGridLines = false
  const tableRange = sheet.getRangeByIndexes(0, 0, data.length + 1, headers.length)
  tableRange.values = [headers, ...data]
  if (data.length) {
    const table = sheet.tables.add(tableRange, true, nameForTable)
    table.style = 'TableStyleLight9'
    table.showBandedRows = false
    sheet.getRangeByIndexes(1, 0, data.length, headers.length).format = {
      rowHeight: 46,
      wrapText: true,
      verticalAlignment: 'center',
      font: { size: 10, color: '#20334A' },
    }
  }
  sheet.getRangeByIndexes(0, 0, 1, headers.length).format = {
    rowHeight: 25,
    fill: '#E9EFF5',
    font: { bold: true, size: 10, color: '#1C3348' },
    wrapText: true,
    verticalAlignment: 'center',
  }
  cols.forEach((width, index) => {
    sheet.getRangeByIndexes(0, index, 1, 1).format.columnWidth = width
  })
  sheet.freezePanes.freezeRows(1)
  return sheet
}

function mark(sheet, data, rowOffset, columns) {
  const colors = {
    성공: ['#DCFCE7', '#166534'],
    실패: ['#FEE2E2', '#991B1B'],
  }
  data.forEach((row, index) => {
    for (const column of columns) {
      const color = colors[row[column]]
      if (!color) continue
      const cell = sheet.getCell(index + rowOffset, column)
      cell.format.fill = color[0]
      cell.format.font.color = color[1]
    }
  })
}

async function render(source, reportPath, target) {
  const workbook = await importWorkbook(source)
  const { cases, previous } = originalRows(workbook)
  const supplied = object(await readJson(reportPath))
  const versions = object(supplied.versions)
  const suppliedRows = array(supplied.rows).map(object)
  assert.deepEqual(
    suppliedRows.map(caseKey),
    cases.map(caseKey),
    '원본의 케이스 목록과 순서를 유지해야 합니다.',
  )
  const attempts = suppliedRows.flatMap((row) => array(row.history).map(parseAttempt))
  const report = buildReport(cases, attempts, {
    operating: nonemptyText(versions.operating),
    isolated: nonemptyText(versions.isolated),
  })
  const data = report.rows.map((row) => [
    row.id,
    dateKey(row.date),
    row.condition,
    row.expected,
    ...rowData(row.operating),
    ...rowData(row.isolated),
    previous.get(caseKey(row)),
  ])
  const outcome = makeTable(
    workbook,
    verificationSheet,
    [
      '케이스',
      '대상 날짜',
      '조건',
      '기대 결과',
      '운영 판정',
      '운영 확인 시각 UTC',
      '운영 준비 근거',
      '운영 관찰 근거',
      '운영 판정 사유',
      '운영 정책 차이',
      '격리 판정',
      '격리 확인 시각 UTC',
      '격리 준비 근거',
      '격리 관찰 근거',
      '격리 판정 사유',
      '격리 정책 차이',
      '이전 엑셀 기록',
    ],
    data,
    [18, 18, 38, 44, 15, 22, 40, 40, 42, 30, 15, 22, 40, 40, 42, 30, 42],
    'Bjj307Outcomes',
  )
  mark(outcome, data, 1, [4, 10])
  const historical = report.rows.flatMap((row) => {
    const entries = row.archivedOperating ? [...row.history, row.archivedOperating] : row.history
    return entries.map((item) => [
      row.id,
      dateKey(row.date),
      item.scope === 'operating' ? '운영' : '격리',
      item.version ?? '실행 버전 미확인',
      ...rowData(item),
      item.startedAt ?? null,
    ])
  })
  mark(
    makeTable(
      workbook,
      historySheet,
      [
        '케이스',
        '대상 날짜',
        '환경',
        '배포 버전',
        '판정',
        '확인 시각 UTC',
        '준비 근거',
        '관찰 근거',
        '판정 사유',
        '정책 차이',
        '준비 시각 UTC',
      ],
      historical,
      [18, 18, 12, 42, 15, 24, 42, 42, 42, 42, 24],
      'Bjj307History',
    ),
    historical,
    1,
    [4],
  )
  const overview = workbook.worksheets.add(summarySheet)
  overview.showGridLines = false
  overview.getRange('A1').values = [['#307 현재 검증 집계']]
  overview.getRange('A2').values = [
    ['새 배포 버전의 운영 성공·실패는 해당 배포에서 근거를 확인한 결과입니다.'],
  ]
  overview.getRange('A1').format.font = { bold: true, size: 16, color: '#1C3348' }
  overview.getRange('A4:E6').values = [
    ['환경', '배포 버전', '성공', '실패', '미실시'],
    ['운영', report.versions.operating, null, null, null],
    ['격리', report.versions.isolated, null, null, null],
  ]
  overview.getRange('A4:E4').format.fill = '#E9EFF5'
  overview.getRange('A:A').format.columnWidth = 22
  overview.getRange('B:B').format.columnWidth = 47
  const last = data.length + 1
  const statusRange = (column) => `'${verificationSheet}'!${column}2:${column}${last}`
  const statuses = ['성공', '실패', '미실시']
  overview.getRange('C5:E6').formulas = ['E', 'K'].map((column) =>
    statuses.map((status) => `=COUNTIF(${statusRange(column)},"${status}")`),
  )
  overview.getRange('A8:F8').values = [['대상 날짜', '환경', '성공', '실패', '미실시', '배포 버전']]
  overview.getRange('F:F').format.columnWidth = 47
  overview.getRange('A8:F8').format.fill = '#E9EFF5'
  const dates = report.byDate.flatMap(({ date }) => [
    [dateKey(date), '운영', 'E'],
    [dateKey(date), '격리', 'K'],
  ])
  for (const [i, [date, scope, column]] of dates.entries()) {
    const row = i + 9
    overview.getRange(`A${row}:B${row}`).values = [[date, scope]]
    overview.getRange(`F${row}`).values = [
      [report.versions[scope === '운영' ? 'operating' : 'isolated']],
    ]
    overview.getRange(`C${row}:E${row}`).formulas = [
      statuses.map(
        (status) => `=COUNTIFS(${statusRange('B')},A${row},${statusRange(column)},"${status}")`,
      ),
    ]
  }
  workbook.worksheets.getItem('요약').getRange('E4').formulas = [
    [`=HYPERLINK("#'${summarySheet}'!A1","새 배포 버전 검증 집계")`],
  ]
  workbook.recalculate()
  assert.deepEqual(
    overview.getRange('C5:E6').values,
    [report.operating, report.isolated].map((counts) => statuses.map((status) => counts[status])),
  )
  const expectedByDate = report.byDate.flatMap(({ operating, isolated }) =>
    [operating, isolated].map((counts) => statuses.map((status) => counts[status])),
  )
  assert.deepEqual(overview.getRange(`C9:E${8 + dates.length}`).values, expectedByDate)
  await writeWorkbook(workbook, target)
}

const [action, source, second, target] = process.argv.slice(2)
if (action === 'catalog' && source && second && !target)
  await saveJson(second, originalRows(await importWorkbook(source)).cases)
if (action === 'render' && source && second && target) await render(source, second, target)
if (
  !(action === 'catalog' && source && second && !target) &&
  !(action === 'render' && source && second && target)
) {
  throw new Error('사용법은 docs/operational-verification-307.md를 확인하세요.')
}
