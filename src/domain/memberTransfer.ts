import { parseMemberRegistration, type MemberRegistration } from './memberManagement.ts'

export const MEMBER_TRANSFER_HEADERS = ['회원 ID', '이름', '전화번호', '등록일', '메모'] as const
export const MAX_MEMBER_TRANSFER_ROWS = 500
export type ExportedMember = MemberRegistration & { id: string }
export type MemberSnapshot = { branchId: string; members: ExportedMember[] }
export type ImportRow = { row: number; input?: MemberRegistration; error?: string }

/** 내보내기 응답을 검증하고 현재 지점과 중복 없는 회원 ID를 확인한다. */
export function parseMemberSnapshot(value: unknown, branchId: string): MemberSnapshot {
  if (
    value === null ||
    typeof value !== 'object' ||
    !('branchId' in value) ||
    value.branchId !== branchId ||
    !('members' in value) ||
    !Array.isArray(value.members) ||
    value.members.length > MAX_MEMBER_TRANSFER_ROWS
  )
    throw new Error('회원 내보내기 응답을 확인하지 못했습니다.')
  const entries: unknown[] = value.members
  const members = entries.map((entry) => {
    if (
      entry === null ||
      typeof entry !== 'object' ||
      !('id' in entry) ||
      typeof entry.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,100}$/u.test(entry.id)
    )
      throw new Error('회원 ID를 확인하지 못했습니다.')
    const { id, ...input } = entry
    return { id, ...parseMemberRegistration(input) }
  })
  if (new Set(members.map((member) => member.id)).size !== members.length)
    throw new Error('중복 회원 ID를 확인해주세요.')
  return { branchId, members }
}

/** 텍스트 양식의 모든 행을 먼저 검증한다. ID가 있는 보존 파일은 신규 등록하지 않는다. */
export function reviewMemberImport(rows: unknown[][]): ImportRow[] {
  if (
    !rows.length ||
    rows[0].length !== MEMBER_TRANSFER_HEADERS.length ||
    MEMBER_TRANSFER_HEADERS.some((name, index) => rows[0][index] !== name)
  )
    throw new Error('양식의 열 이름과 순서를 유지해주세요.')
  const entries = rows.slice(1)
  if (!entries.length || entries.length > MAX_MEMBER_TRANSFER_ROWS)
    throw new Error(`회원은 1~${MAX_MEMBER_TRANSFER_ROWS}행으로 입력해주세요.`)
  const seen = new Set<string>()
  return entries.map((cells, index) => {
    const row = index + 2
    if (
      cells.length > MEMBER_TRANSFER_HEADERS.length ||
      cells.some((value) => value !== null && value !== undefined && typeof value !== 'string')
    )
      return {
        row,
        error:
          '모든 값을 텍스트로 입력해주세요. 전화번호 선행 0과 등록일 YYYY-MM-DD를 확인해주세요.',
      }
    if (cells[0])
      return {
        row,
        error: '회원 ID가 있는 행은 기존 회원입니다. 신규 가져오기에 사용할 수 없습니다.',
      }
    try {
      const input = parseMemberRegistration({
        name: cells[1] ?? '',
        phone: cells[2] ?? '',
        registeredDate: cells[3] ?? '',
        note: cells[4] ?? '',
      })
      const signature = JSON.stringify(input)
      if (seen.has(signature))
        return { row, error: '파일 안의 완전히 같은 등록 행을 확인해주세요.' }
      seen.add(signature)
      return { row, input }
    } catch {
      return { row, error: '이름·전화번호·등록일·메모를 확인해주세요.' }
    }
  })
}

/** 값은 문자열로만 내보내며 전화번호 선행 0과 수식처럼 보이는 메모를 보존한다. */
export function memberTransferTable(members: readonly ExportedMember[]): string[][] {
  return [
    [...MEMBER_TRANSFER_HEADERS],
    ...members.map((member) => [
      member.id,
      member.name,
      member.phone,
      member.registeredDate,
      member.note,
    ]),
  ]
}
