import { describe, expect, it, vi } from 'vitest'
import {
  buildReport,
  executeCase,
  prepareCase,
  recordCase,
  type Case,
  type Requirements,
  type Run,
} from './outcomes.ts'
import { parseAttempt } from './input.ts'
import { t004Readiness, t004Requirements, w017Requirements } from './weekly-preparation.ts'

const run: Run = { scope: 'operating', version: 'build-1', startedAt: '2026-12-25T00:00:00.000Z' }
const entry: Case = {
  id: 'X001',
  date: '2026-12-25',
  condition: '이전 주 7일권 사용',
  expected: '한도 초과 차단 및 신규 0건',
}
const after = '2026-12-25T00:01:00.000Z'
const read = (actual: boolean | number | string | null) => ({ actual, source: '합성 검증 근거' })
const definition: Requirements = {
  preparation: { prior: { label: '전환 전 실제 출석 일수', expected: 3 } },
  evidence: {
    screen: { label: '화면 한도 차단', expected: true },
    rows: { label: 'D1 신규 출석 행', expected: 0 },
  },
}
const passed = { screen: read(true), rows: read(0) }

const prepare = (testRun = run, row = entry, conditions = definition) =>
  prepareCase(testRun, row, { prior: read(3) }, conditions)

describe('#307 결과 판정', () => {
  it('W017의 원래 준비 조건 불일치를 미실시로 기록하고 실행하지 않는다', async () => {
    const row = prepareCase(
      run,
      { ...entry, id: 'W017' },
      { mondayVisits: read(0) },
      w017Requirements,
    )
    const execute = vi.fn(async () => passed)
    const attempt = await executeCase(run, row, execute, () => after)
    expect(execute).not.toHaveBeenCalled()
    expect(attempt.status).toBe('미실시')
    expect(attempt.reason).toContain('기대 1, 확인 0')
    expect(parseAttempt(attempt)).toEqual(attempt)
  })

  it('당일 준비 조건이 보완되면 새 준비 상태로 실행할 수 있다', async () => {
    const execute = vi.fn(async () => passed)
    const blocked = prepareCase(run, entry, { prior: read(2) }, definition)
    expect((await executeCase(run, blocked, execute, () => after)).status).toBe('미실시')
    expect((await executeCase(run, prepare(), execute, () => after)).status).toBe('성공')
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('화면 차단과 D1을 함께 확인하고 불일치가 있을 때만 실패한다', () => {
    expect(recordCase(run, prepare(), passed, after).status).toBe('성공')
    const failure = recordCase(run, prepare(), { ...passed, rows: read(1) }, after)
    expect(failure.status).toBe('실패')
    expect(failure.reason).toContain('기대 0, 확인 1')
    const incomplete = recordCase(
      run,
      prepare(),
      { screen: read(false), rows: { actual: null, source: '', unavailable: '조회 시간 초과' } },
      after,
    )
    expect(incomplete.status).toBe('미실시')
    expect(incomplete.observations.screen.actual).toBe(false)
    expect(incomplete.reason).toContain('조회 시간 초과')
    expect(() => parseAttempt({ ...incomplete, status: '성공' })).toThrow(
      '기록된 판정과 확인 근거가 다릅니다.',
    )
  })

  it('준비 정의가 없거나 정책 기준이 불명확하면 관찰을 보존하고 미실시로 둔다', () => {
    expect(recordCase(run, prepareCase(run, entry, {}), passed, after).status).toBe('미실시')
    const policy = { basis: '확정 전 정책 A', conflict: '기존 문서 B', resolved: false }
    const unresolved = recordCase(
      run,
      prepare(run, entry, { ...definition, policy }),
      passed,
      after,
    )
    expect(unresolved).toMatchObject({ status: '미실시', policy, observations: passed })
    expect(
      recordCase(
        run,
        prepare(run, entry, { ...definition, policy: { ...policy, resolved: true } }),
        passed,
        after,
      ).status,
    ).toBe('성공')
  })

  it('과거 날짜는 소급 실행하지 않고 한국 자정이 지나면 결과를 미실시로 둔다', async () => {
    const execute = vi.fn(async () => passed)
    const yesterday = { ...entry, date: '2026-12-24' }
    expect((await executeCase(run, prepare(run, yesterday), execute, () => after)).status).toBe(
      '미실시',
    )
    expect(
      (await executeCase(run, prepare(), execute, () => '2026-12-25T15:00:00.000Z')).status,
    ).toBe('미실시')
    expect(execute).not.toHaveBeenCalled()
    const isolated = { ...run, scope: 'isolated' as const }
    expect(
      (await executeCase(isolated, prepare(isolated, yesterday), execute, () => after)).status,
    ).toBe('성공')
  })

  it('실행 연결 오류도 미실시로 남기고 후속 케이스가 실행될 수 있다', async () => {
    const attempt = await executeCase(
      run,
      prepare(),
      async () => {
        throw new Error('network error')
      },
      () => after,
    )
    expect(attempt.status).toBe('미실시')
    expect(attempt.reason).toContain('실행 오류')
    expect(parseAttempt(attempt).status).toBe('미실시')
  })

  it('상속 프로퍼티가 준비나 결과 대신 쓰이지 않는다', () => {
    const unusual = { toString: { label: '저장 근거', expected: 0 } }
    const blocked = prepareCase(run, entry, {}, { ...definition, preparation: unusual })
    expect(recordCase(run, blocked, {}, after).reason).toContain('저장 근거: 확인 근거 없음')
    const missing = prepareCase(
      run,
      entry,
      { prior: read(3) },
      { ...definition, evidence: unusual },
    )
    expect(recordCase(run, missing, {}, after).reason).toContain('저장 근거: 확인 근거 없음')
  })

  it('고정 준비 요건을 덮어쓸 수 없고 불명확한 정책 근거는 보존한다', () => {
    const policy = { basis: '정책 A', conflict: '문서 B', resolved: false }
    const w017 = prepareCase(
      run,
      { ...entry, id: 'W017' },
      { mondayVisits: read(0) },
      {
        ...definition,
        policy,
      },
    )
    expect(w017.blockers).toEqual(
      expect.arrayContaining(['판정 기준 확인 필요', expect.stringContaining('기대 1, 확인 0')]),
    )
    const t004 = prepareCase(
      run,
      { ...entry, id: 'T004' },
      { prior: read(3) },
      {
        ...definition,
        policy,
      },
    )
    const attempt = recordCase(run, t004, passed, after)
    expect(parseAttempt(attempt)).toMatchObject({ status: '미실시', policy, observations: passed })
    expect(() => parseAttempt({ ...attempt, requirements: definition, status: '성공' })).toThrow()
  })

  it('E001 경계의 일자가 맞아도 자정 앞뒤 확인 없이는 미실시로 둔다', () => {
    const boundary = { ...entry, id: 'E001', date: '2026-12-21~2026-12-22' }
    const correctDay = { ...run, startedAt: '2026-12-21T14:58:00.000Z' }
    const incomplete = prepareCase(
      correctDay,
      boundary,
      {
        beforeMidnight: read('2026-12-21'),
        contractEnd: read('2026-12-21'),
        remaining: read(true),
      },
      definition,
    )
    const result = recordCase(
      correctDay,
      incomplete,
      { denied: read(true) },
      '2026-12-21T15:01:00.000Z',
    )
    expect(result.status).toBe('미실시')
    expect(result.reason).toContain('12/22 자정 후')
    expect(prepareCase(run, boundary, {}, definition).blockers.join(' ')).toContain(boundary.date)
  })

  it('원본의 같은 버전 운영 결과와 근거를 유지하며 이후 버전에 합산하지 않는다', () => {
    const original = {
      ...entry,
      archive: {
        version: 'aa97b49d8fb3f85c49f034c6120ef0de8f344658',
        recordedAt: after,
        actual: '출석 1건 확인',
        source: '원본 운영 D1',
      },
    }
    const versioned = { ...run, version: 'aa97b49d8fb3f85c49f034c6120ef0de8f344658' }
    const skip = recordCase(versioned, prepareCase(versioned, original, {}), {}, after)
    const current = buildReport([original], [skip], {
      operating: versioned.version,
      isolated: 'local-1',
    })
    expect(current.operating).toEqual({ 성공: 1, 실패: 0, 미실시: 0 })
    const unknown = { ...original, archive: { ...original.archive, version: undefined } }
    const missing = buildReport([unknown], [skip], {
      operating: versioned.version,
      isolated: 'local-1',
    })
    expect(missing.operating.미실시).toBe(1)
    expect(missing.rows[0].archivedOperating?.reason).toContain('배포 버전 미확인')
    const policy = { basis: '현재 정책', conflict: '기존 문서', resolved: false }
    const undecided = recordCase(
      versioned,
      prepareCase(
        versioned,
        original,
        {},
        {
          ...definition,
          policy,
        },
      ),
      {},
      after,
    )
    expect(
      buildReport([original], [undecided], { operating: versioned.version, isolated: 'local-1' })
        .operating.미실시,
    ).toBe(1)
    const other = { ...entry, archive: { ...original.archive, version: 'aa97b49' } }
    expect(
      buildReport([other], [], { operating: 'aa97b49-new-deployment', isolated: 'local-1' })
        .operating.미실시,
    ).toBe(1)
    const next = buildReport([original], [skip], { operating: 'deaddad', isolated: 'local-1' })
    expect(next.operating.미실시).toBe(1)
    expect(next.rows[0].archivedOperating?.observations.original.actual).toBe('출석 1건 확인')
  })

  it('같은 케이스 재검증의 성공을 최신 집계에 한 번만 반영하고 날짜·버전·환경을 분리한다', () => {
    const old = recordCase(run, prepare(), { ...passed, rows: read(1) }, after)
    const current = recordCase(run, prepare(), passed, '2026-12-25T00:02:00.000Z')
    const next = { ...entry, date: '2026-12-26' }
    const nextRun = { ...run, startedAt: '2026-12-26T00:00:00.000Z' }
    const isolated = { ...run, scope: 'isolated' as const, version: 'local-1' }
    const separate = recordCase(isolated, prepare(isolated), passed, after)
    const tomorrow = recordCase(nextRun, prepare(nextRun, next), passed, '2026-12-26T00:01:00.000Z')
    const attempts = [old, current, separate, tomorrow, current]
    const report = buildReport([entry, next], attempts, {
      operating: 'build-1',
      isolated: 'local-1',
    })
    expect(report.operating).toEqual({ 성공: 2, 실패: 0, 미실시: 0 })
    expect(report.isolated).toEqual({ 성공: 1, 실패: 0, 미실시: 1 })
    expect(report.rows[0].history.map((item) => item.status)).toEqual(['성공', '실패', '성공'])
    expect(report.rows[0].history.find((item) => item.status === '실패')?.reason).toContain(
      '확인 1',
    )
    expect(report.byDate[1].operating.성공).toBe(1)
    expect(
      buildReport([entry, next], attempts, { operating: 'build-2', isolated: 'local-1' }).operating
        .미실시,
    ).toBe(2)
    expect(
      buildReport([entry, next], [tomorrow], { operating: 'build-1', isolated: 'local-1' }).rows[0]
        .operating.status,
    ).toBe('미실시')
  })
})

describe('T004 실제 기록 준비', () => {
  const t004 = { ...entry, id: 'T004' }
  const snapshot = {
    start_date: '2026-12-22',
    end_date: '2026-12-24',
    weekly_attendance_days: 7,
    future_advance: 0,
    attendances: ['2026-12-22', '2026-12-23', '2026-12-24'].map((day, index) => ({
      day,
      source: 'kiosk',
      weekly_limit: 7,
      week_total: index + 1,
    })),
  }
  it('기간·한도와 실제 키오스크 출석 세 날짜를 확인한 경우에만 시도한다', async () => {
    const execute = vi.fn(async () => ({
      renewed: read(true),
      kioskCode: read('MEMBERSHIP_WEEKLY_LIMIT'),
      weekCount: read(3),
      newRows: read(0),
    }))
    for (const invalid of [
      { ...snapshot, attendances: snapshot.attendances.slice(0, 2) },
      { ...snapshot, attendances: [...snapshot.attendances, { day: '2026-12-25' }] },
      {
        ...snapshot,
        attendances: snapshot.attendances.map((row) => ({ ...row, source: 'admin' })),
      },
      { ...snapshot, end_date: '2026-12-25' },
      { ...snapshot, start_date: '2026-12-23' },
      { ...snapshot, start_date: '2026-02-31' },
    ]) {
      const row = prepareCase(run, t004, t004Readiness(invalid, '격리 D1 조회'), t004Requirements)
      expect((await executeCase(run, row, execute, () => after)).status).toBe('미실시')
    }
    expect(execute).not.toHaveBeenCalled()
    const ready = prepareCase(run, t004, t004Readiness(snapshot, '격리 D1 조회'), t004Requirements)
    expect((await executeCase(run, ready, execute, () => after)).status).toBe('성공')
    expect(execute).toHaveBeenCalledTimes(1)
    const coveringPeriod = { ...snapshot, start_date: '2026-11-28' }
    const valid = prepareCase(run, t004, t004Readiness(coveringPeriod, '격리 D1 조회'))
    expect(valid.blockers).toEqual([])
  })
})
