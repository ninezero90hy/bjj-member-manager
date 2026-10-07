import { unzipSync, strFromU8 } from 'fflate'
import {
  memberTransferTable,
  reviewMemberImport,
  MAX_MEMBER_TRANSFER_ROWS,
  type ExportedMember,
} from '../domain/memberTransfer'

export const MAX_MEMBER_WORKBOOK_BYTES = 2 * 1024 * 1024
const MAX_WORKBOOK_EXPANDED_BYTES = 8 * 1024 * 1024
const MAX_WORKBOOK_FILES = 100

/** XLSX 압축 해제 전에 크기를 제한하고 수식·매크로·여러 시트의 숨은 입력을 거절한다. */
export function inspectMemberWorkbook(bytes: Uint8Array): void {
  if (!bytes.length || bytes.length > MAX_MEMBER_WORKBOOK_BYTES)
    throw new Error('엑셀 파일은 2MB 이하로 선택해주세요.')
  const sizes: number[] = []
  const archive = unzipSync(bytes, {
    filter: (entry) => {
      sizes.push(entry.originalSize)
      if (
        sizes.length > MAX_WORKBOOK_FILES ||
        sizes.reduce((total, size) => total + size, 0) > MAX_WORKBOOK_EXPANDED_BYTES
      )
        throw new Error('엑셀 파일의 압축 해제 크기가 너무 큽니다.')
      return true
    },
  })
  const names = Object.keys(archive)
  const worksheets = names.filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/u.test(name))
  if (
    !archive['xl/workbook.xml'] ||
    worksheets.length !== 1 ||
    names.some((name) => /vbaProject|externalLinks/iu.test(name))
  )
    throw new Error('매크로·외부 연결 없는 단일 시트 XLSX 양식을 사용해주세요.')
  const worksheet = strFromU8(archive[worksheets[0]])
  if (/<(?:\w+:)?f\b/u.test(worksheet))
    throw new Error('수식 셀은 가져올 수 없습니다. 텍스트 값으로 입력해주세요.')
  if ((worksheet.match(/<(?:\w+:)?row\b/gu)?.length ?? 0) > MAX_MEMBER_TRANSFER_ROWS + 1)
    throw new Error('회원은 최대 500행으로 입력해주세요.')
}

/** 브라우저에서 파일을 검토하며 D1로 원본 파일이나 오류 행을 전송하지 않는다. */
export async function readMemberWorkbook(file: File) {
  if (!/\.xlsx$/iu.test(file.name) || file.size > MAX_MEMBER_WORKBOOK_BYTES)
    throw new Error('2MB 이하 XLSX 파일을 선택해주세요.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  inspectMemberWorkbook(bytes)
  const { readSheet } = await import('read-excel-file/browser')
  return reviewMemberImport(await readSheet(new Blob([bytes])))
}

/** XLSX 문자열 셀로 양식 또는 전체 지점 기본정보를 생성한다. 수식과 숫자 변환을 사용하지 않는다. */
export async function memberWorkbook(members: readonly ExportedMember[] = []): Promise<Blob> {
  const { default: writeXlsxFile } = await import('write-excel-file/browser')
  const rows = memberTransferTable(members).map((row) =>
    row.map((value) => ({ type: String, value })),
  )
  return writeXlsxFile(rows, {
    sheet: '회원',
    columns: [{ width: 40 }, { width: 20 }, { width: 20 }, { width: 16 }, { width: 60 }],
  }).toBlob()
}

/** 내려받기 동작이 끝나면 객체 URL을 해제한다. */
export function downloadMemberWorkbook(file: Blob, filename: string): void {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}
