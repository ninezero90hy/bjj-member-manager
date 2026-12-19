import { useId } from 'react'
import { useNavigation } from 'react-router'
import { SelectControl } from './SelectControl'
import { InfoNotice } from './InfoNotice'
import {
  memberSortOptions,
  parseMemberSort,
  sortAvailable,
  type MemberSort,
  type SortableMember,
} from '../domain/memberSort'

const labels: Record<MemberSort, string> = {
  default: '기본 순서',
  registered: '최근 등록순',
  updated: '최근 변경순',
  recent: '최근 출석순',
  count: '최근 30일 출석일수 많은 순',
  name: '이름 가나다순',
  oldest: '오래 미출석순',
  expiry: '만료 임박순',
}

function optionLabel(option: MemberSort, attendance: boolean): string {
  if (attendance && option === 'default') return '조회 기간 출석일수 많은 순'
  if (attendance && option === 'recent') return '조회 기간 최근 출석순'
  return labels[option]
}

export function MemberSortControl({
  members,
  sort,
  onChange,
  attendance = false,
  expiryDefault = false,
  disabled = false,
}: {
  members: SortableMember[]
  sort: MemberSort
  onChange: (sort: MemberSort) => void
  attendance?: boolean
  expiryDefault?: boolean
  disabled?: boolean
}) {
  const navigation = useNavigation()
  const helpId = useId()
  const options = memberSortOptions({ attendance, expiryDefault })
  const available = sortAvailable(members, sort)
  return (
    <div className="member-sort-control">
      <label className="date-filter-field">
        정렬
        <SelectControl
          disabled={disabled || navigation.state !== 'idle'}
          aria-describedby={helpId}
          value={available && options.includes(sort) ? sort : 'default'}
          onChange={(event) => onChange(parseMemberSort(event.target.value))}
        >
          {options.map((option) => (
            <option key={option} value={option} disabled={!sortAvailable(members, option)}>
              {optionLabel(option, attendance)}
            </option>
          ))}
        </SelectControl>
      </label>
      <InfoNotice className="member-sort-help" id={helpId}>
        최근 변경순에는 회원권 변경도 포함됩니다.
        {!available ? ' 이 정렬에 필요한 정보가 없어 기본 순서를 표시합니다.' : ''}
      </InfoNotice>
    </div>
  )
}
