import type { D1DatabaseSession } from '@cloudflare/workers-types'

const PREFIX = 'pause-exhaustion:'
const OPERATION = 'membership_pause_exhausted'
const matchesPause = `log.id='${PREFIX}' || h.id AND log.operation='${OPERATION}'
  AND log.target_type='membership_pause' AND log.target_id=h.id
  AND log.dojo_id=h.dojo_id AND log.member_id=h.member_id`

/** 현재 휴회(h)를 소진으로 취소한 감사 이력에서 처리 시각 또는 사유를 읽는다. */
export function exhaustionAuditValue(column: 'created_at' | 'reason') {
  return `(SELECT log.${column} FROM audit_logs log WHERE ${matchesPause})`
}

/** 마지막 출석을 저장하는 배치에서 같은 이용기간의 미래 휴회만 감사에 기록하고 취소한다. */
export function exhaustedPauseStatements(
  session: D1DatabaseSession,
  dojoId: string,
  memberId: string,
  attendanceId: string,
) {
  return [
    // 신규 출석으로 확정된 소진만 연결한다. 취소 주체는 시스템이고 출석 요청자는 감사에 보존한다.
    session
      .prepare(
        `INSERT INTO audit_logs
        (id,dojo_id,member_id,actor_admin_id,actor_kiosk_device_id,operation,target_type,target_id,
         before_json,after_json,reason,created_at)
       SELECT '${PREFIX}' || h.id,h.dojo_id,h.member_id,a.created_by_admin_id,a.kiosk_device_id,
         '${OPERATION}','membership_pause',h.id,
         json_object('status',h.status,'grantedDays',h.granted_days,'endDate',e.before_end_date),
         json_object('status','cancelled','resolvedBy','system','attendanceId',a.id,'endDate',e.ended_on),
         '휴회 시작 전 마지막 출석으로 잔여 횟수가 0회가 되었습니다.',a.created_at
       FROM attendances a JOIN membership_session_ends e ON e.attendance_id=a.id
         AND e.dojo_id=a.dojo_id AND e.member_id=a.member_id AND e.period_id=a.contract_period_id
       JOIN membership_pauses h ON h.dojo_id=e.dojo_id AND h.member_id=e.member_id AND h.period_id=e.period_id
       WHERE a.id=? AND a.dojo_id=? AND a.member_id=? AND h.status='registered'
         AND h.resolved_at IS NULL AND h.actual_start_date>e.ended_on`,
      )
      .bind(attendanceId, dojoId, memberId),
    session
      .prepare(
        `UPDATE membership_pauses AS h SET status='cancelled',actual_start_date=NULL,actual_end_date=NULL
       WHERE h.dojo_id=? AND h.member_id=? AND h.status='registered' AND h.resolved_at IS NULL
         AND EXISTS (SELECT 1 FROM audit_logs log WHERE ${matchesPause} AND json_extract(log.after_json,'$.attendanceId')=?)`,
      )
      .bind(dojoId, memberId, attendanceId),
  ]
}
