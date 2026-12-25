import { Link } from 'react-router'
import { type ExpiringMember } from '../domain/adminDashboard'
import { daysUntil } from '../domain/membership'
import { formatPhoneNumber } from '../domain/phone'
import { TruncatedText } from '../components/TruncatedText'
import { BusinessStatusBadge } from '../components/ui/badge'

type Props = {
  members: ExpiringMember[]
  today: string
  adminPath: string
  recent?: boolean
}

function ExpiryDistance({ days, recent }: { days: number; recent: boolean }) {
  if (recent) return <BusinessStatusBadge tone="neutral">{-days}일 경과</BusinessStatusBadge>
  if (days === 0) return <BusinessStatusBadge tone="warning">오늘 만료</BusinessStatusBadge>
  return <>D-{days}</>
}

/** 두 만료 목록과 좁은 화면 카드에서 같은 회원 정보 순서를 유지한다. */
export function DashboardExpiryTable({ members, today, adminPath, recent = false }: Props) {
  const distanceLabel = recent ? '만료 후' : '남은 기간'
  const endLabel = recent ? '마지막 이용일' : '종료일'
  return (
    <table
      className="dashboard-expiry-table"
      aria-label={recent ? '최근 만료 회원 목록' : '만료 예정 회원 목록'}
    >
      <thead>
        <tr>
          <th scope="col">회원</th>
          <th scope="col">{distanceLabel}</th>
          <th scope="col">회원권</th>
          <th scope="col">{endLabel}</th>
          <th scope="col">전화번호</th>
          <th scope="col">등록일</th>
        </tr>
      </thead>
      <tbody>
        {members.map((member) => (
          <tr key={member.id}>
            <td data-label="회원">
              <Link
                className="member-name-link"
                to={`${adminPath}/members/${encodeURIComponent(member.id)}`}
              >
                <TruncatedText className="person-name" text={member.name} />
              </Link>
            </td>
            <td data-label={distanceLabel}>
              <ExpiryDistance days={daysUntil(member.endDate, today)} recent={recent} />
            </td>
            <td data-label="회원권">
              <TruncatedText text={member.productName ?? '—'} />
            </td>
            <td data-label={endLabel}>{member.endDate}</td>
            <td data-label="전화번호">
              {member.phone ? formatPhoneNumber(member.phone) : (member.phoneLast4 ?? '—')}
            </td>
            <td data-label="등록일">{member.registeredDate ?? '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
