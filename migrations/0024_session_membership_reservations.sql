-- Resolve an earlier reservation start only when the preceding session contract is exhausted.
-- The final attendance, its session-end record and this adjustment share the same D1 transaction.
CREATE TRIGGER advance_reservation_on_session_end
AFTER UPDATE OF sessions_ended_on ON membership_periods
WHEN OLD.sessions_ended_on IS NULL AND NEW.sessions_ended_on IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM members m WHERE m.id=NEW.member_id AND m.dojo_id=NEW.dojo_id
      AND m.current_period_id=NEW.id
      AND m.reserved_start_date>date(NEW.sessions_ended_on,'+1 day')
  )
BEGIN
  INSERT INTO audit_logs (id, dojo_id, member_id, actor_admin_id, actor_kiosk_device_id, operation,
    target_type, target_id, before_json, after_json, created_at)
  SELECT 'reservation-session-end:' || NEW.id, NEW.dojo_id, NEW.member_id,
    actor_admin, actor_kiosk, 'membership_reservation_advanced', 'membership_period', period_id,
    json_object('startDate', before_start, 'endDate', before_end),
    json_object('startDate', new_start, 'endDate',
      CASE WHEN term_mode='days' THEN date(new_start,printf('+%d days',term_value-1))
           WHEN term_months IS NOT NULL THEN
             CASE WHEN strftime('%d',date(new_start,printf('+%d months',term_months)))=strftime('%d',new_start)
                  THEN date(new_start,printf('+%d months',term_months),'-1 day')
                  ELSE date(new_start,'start of month',printf('+%d months',term_months+1),'-1 day')
             END
           ELSE before_end END,
      'precedingPeriodId', NEW.id, 'attendanceId', attendance_id),
    NEW.updated_at
  FROM (
    SELECT reserved.id AS period_id, reserved.start_date AS before_start,
      reserved.end_date AS before_end, date(NEW.sessions_ended_on,'+1 day') AS new_start,
      COALESCE(a.created_by_admin_id,e.admin_id) AS actor_admin, a.kiosk_device_id AS actor_kiosk,
      a.id AS attendance_id,
      json_extract(purchase.sales_terms_snapshot_json,'$.reservationTerm.mode') AS term_mode,
      json_extract(purchase.sales_terms_snapshot_json,'$.reservationTerm.value') AS term_value,
      CASE WHEN reserved.membership_type='months' THEN purchase.duration_months_snapshot
           WHEN json_extract(purchase.sales_terms_snapshot_json,'$.reservationTerm.mode')='months'
             THEN json_extract(purchase.sales_terms_snapshot_json,'$.reservationTerm.value')
      END AS term_months
    FROM members m
    JOIN membership_periods reserved ON reserved.id=m.reserved_period_id AND reserved.dojo_id=m.dojo_id
      AND reserved.member_id=m.id AND reserved.status='active'
    JOIN membership_purchases purchase ON purchase.dojo_id=m.dojo_id
      AND purchase.member_id=m.id AND purchase.period_id=reserved.id
    JOIN membership_session_ends e ON e.period_id=NEW.id AND e.ended_on=NEW.sessions_ended_on
    LEFT JOIN attendances a ON a.id=e.attendance_id AND a.dojo_id=m.dojo_id AND a.member_id=m.id
    WHERE m.id=NEW.member_id AND m.dojo_id=NEW.dojo_id AND m.current_period_id=NEW.id
  );

  UPDATE membership_periods SET (start_date,end_date)=(
    SELECT json_extract(after_json,'$.startDate'),json_extract(after_json,'$.endDate')
    FROM audit_logs WHERE id='reservation-session-end:' || NEW.id
  ), version=version+1, updated_at=NEW.updated_at
  WHERE id=(SELECT target_id FROM audit_logs WHERE id='reservation-session-end:' || NEW.id);

  UPDATE membership_schedules SET (start_date,end_date,protected_end_date)=(
    SELECT start_date,end_date,end_date FROM membership_periods WHERE id=membership_schedules.period_id
  )
  WHERE dojo_id=NEW.dojo_id AND member_id=NEW.member_id
    AND period_id=(SELECT target_id FROM audit_logs WHERE id='reservation-session-end:' || NEW.id);

  UPDATE members SET reserved_start_date=date(NEW.sessions_ended_on,'+1 day'),
    version=version+1, updated_at=NEW.updated_at
  WHERE id=NEW.member_id AND dojo_id=NEW.dojo_id
    AND reserved_period_id=(SELECT target_id FROM audit_logs WHERE id='reservation-session-end:' || NEW.id);
END;
