-- 개발·테스트 전용 가상 자료. 기준일 2026-10-05, 실제 회원·인증 정보가 아니다.
-- 날짜는 개월 계산 명세의 확정 예시다. 기존 GitHub 일수 상품을 환산하지 않는다.
-- scripts/seed-database.ts의 빈 DB 확인 및 원자적 batch를 통해서만 적용한다.

INSERT INTO dojos (id, slug, name, timezone, created_at, updated_at) VALUES
  ('rouge-suwon', 'suwon', '수원점', 'Asia/Seoul', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('rouge-gwangju', 'gwangju', '광주점', 'Asia/Seoul', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('10thplanet-seongnam', 'seongnam', '성남점', 'Asia/Seoul', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z');

INSERT INTO admins (id, google_sub, role, disabled_at, created_at, updated_at) VALUES
  ('fixture-admin', 'fixture-disabled-google-sub', 'super_admin', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z');

INSERT INTO admin_dojo_permissions (admin_id, dojo_id, created_at) VALUES
  ('fixture-admin', 'rouge-suwon', '2026-10-04T00:00:00.000Z'),
  ('fixture-admin', 'rouge-gwangju', '2026-10-04T00:00:00.000Z'),
  ('fixture-admin', '10thplanet-seongnam', '2026-10-04T00:00:00.000Z');

INSERT INTO membership_products (id, dojo_id, name, duration_months, price_krw, is_active, created_at, updated_at) VALUES
  ('rouge-suwon-month-1', 'rouge-suwon', '가상 1개월권', 1, 100000, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('rouge-suwon-month-3', 'rouge-suwon', '가상 3개월권', 3, 270000, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('rouge-gwangju-month-1', 'rouge-gwangju', '가상 1개월권', 1, 100000, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('rouge-gwangju-month-3', 'rouge-gwangju', '가상 3개월권', 3, 270000, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('10thplanet-seongnam-month-1', '10thplanet-seongnam', '가상 1개월권', 1, 100000, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('10thplanet-seongnam-month-3', '10thplanet-seongnam', '가상 3개월권', 3, 270000, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z');

INSERT INTO members (id, dojo_id, name, phone, phone_last4, belt, stripes, registered_date, notes, withdrawn_at, current_period_id, version, created_at, updated_at) VALUES
  ('fixture-suwon-active', 'rouge-suwon', '가상 정상', '01000001001', '1001', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-duplicate', 'rouge-suwon', '가상 공유전화', '01000001001', '1001', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-expired', 'rouge-suwon', '가상 만료', '01000001003', '1003', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-paused', 'rouge-suwon', '가상 휴회', '01000001004', '1004', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-upcoming', 'rouge-suwon', '가상 시작전', '01000001005', '1005', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-none', 'rouge-suwon', '가상 기간없음', '01000001006', '1006', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-refunded', 'rouge-suwon', '가상 환불', '01000001007', '1007', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-cross-pause', 'rouge-suwon', '가상 연장후휴회', '01000001008', '1008', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-month-end', 'rouge-suwon', '가상 월말', '01000001009', '1009', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-leap', 'rouge-suwon', '가상 윤년', '01000001010', '1010', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-gwangju-active', 'rouge-gwangju', '가상 광주', '01000001001', '1001', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-seongnam-active', '10thplanet-seongnam', '가상 성남', '01000003001', '3001', 'white', 0, '2026-10-01', '개발 검증용 가상 회원', NULL, NULL, 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z');

INSERT INTO membership_periods (id, dojo_id, member_id, start_date, end_date, status, version, created_at, updated_at) VALUES
  ('fixture-suwon-active-period', 'rouge-suwon', 'fixture-suwon-active', '2026-10-02', '2026-11-01', 'active', 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-duplicate-period', 'rouge-suwon', 'fixture-suwon-duplicate', '2026-10-02', '2027-01-01', 'active', 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-expired-period', 'rouge-suwon', 'fixture-suwon-expired', '2026-09-01', '2026-09-30', 'active', 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-paused-period', 'rouge-suwon', 'fixture-suwon-paused', '2026-10-01', '2026-11-03', 'active', 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-upcoming-period', 'rouge-suwon', 'fixture-suwon-upcoming', '2026-10-10', '2026-11-09', 'active', 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-refunded-period', 'rouge-suwon', 'fixture-suwon-refunded', '2026-10-02', '2026-11-01', 'refunded', 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-cross-pause-period', 'rouge-suwon', 'fixture-suwon-cross-pause', '2026-10-01', '2026-12-07', 'active', 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-month-end-period', 'rouge-suwon', 'fixture-suwon-month-end', '2027-01-31', '2027-02-28', 'active', 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-leap-period', 'rouge-suwon', 'fixture-suwon-leap', '2028-01-31', '2028-02-29', 'active', 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-gwangju-active-period', 'rouge-gwangju', 'fixture-gwangju-active', '2026-10-02', '2026-11-01', 'active', 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-seongnam-active-period', '10thplanet-seongnam', 'fixture-seongnam-active', '2026-10-02', '2026-11-01', 'active', 1, '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-active-prior', 'rouge-suwon', 'fixture-suwon-active', '2026-07-01', '2026-07-31', 'active', 1, '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z');

-- 현재 기간은 한 참조로 관리하며 이전 기간의 날짜를 보존한다.
UPDATE members SET current_period_id = id || '-period' WHERE id <> 'fixture-suwon-none';

INSERT INTO membership_purchases (id, dojo_id, member_id, period_id, product_id, product_name_snapshot, duration_months_snapshot, amount_krw, sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at) VALUES
  ('fixture-suwon-active-purchase', 'rouge-suwon', 'fixture-suwon-active', 'fixture-suwon-active-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-10-02', '2026-11-01', 'fixture-admin', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-duplicate-purchase', 'rouge-suwon', 'fixture-suwon-duplicate', 'fixture-suwon-duplicate-period', 'rouge-suwon-month-3', '가상 3개월권', 3, 270000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-10-02', '2027-01-01', 'fixture-admin', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-expired-purchase', 'rouge-suwon', 'fixture-suwon-expired', 'fixture-suwon-expired-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-09-01', '2026-09-30', 'fixture-admin', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-paused-purchase', 'rouge-suwon', 'fixture-suwon-paused', 'fixture-suwon-paused-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-10-01', '2026-10-31', 'fixture-admin', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-upcoming-purchase', 'rouge-suwon', 'fixture-suwon-upcoming', 'fixture-suwon-upcoming-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-10-10', '2026-11-09', 'fixture-admin', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-refunded-purchase', 'rouge-suwon', 'fixture-suwon-refunded', 'fixture-suwon-refunded-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-10-02', '2026-11-01', 'fixture-admin', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-cross-pause-purchase', 'rouge-suwon', 'fixture-suwon-cross-pause', 'fixture-suwon-cross-pause-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-10-01', '2026-10-31', 'fixture-admin', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
  ('fixture-suwon-month-end-purchase', 'rouge-suwon', 'fixture-suwon-month-end', 'fixture-suwon-month-end-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2027-01-31', '2027-02-28', 'fixture-admin', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-leap-purchase', 'rouge-suwon', 'fixture-suwon-leap', 'fixture-suwon-leap-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2028-01-31', '2028-02-29', 'fixture-admin', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-gwangju-active-purchase', 'rouge-gwangju', 'fixture-gwangju-active', 'fixture-gwangju-active-period', 'rouge-gwangju-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-10-02', '2026-11-01', 'fixture-admin', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-seongnam-active-purchase', '10thplanet-seongnam', 'fixture-seongnam-active', 'fixture-seongnam-active-period', '10thplanet-seongnam-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-10-02', '2026-11-01', 'fixture-admin', '2026-10-04T00:00:00.000Z', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-active-prior-purchase', 'rouge-suwon', 'fixture-suwon-active', 'fixture-suwon-active-prior', 'rouge-suwon-month-1', '가상 기존 약정 31일', 1, 95000, '{"version":"legacy-fixed-contract","confirmedDatesPreserved":true,"description":"기존 확정 종료일 보존. 새 기간 규칙으로 재계산하지 않음."}', '2026-07-01', '2026-07-31', 'fixture-admin', '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z'),
  ('fixture-suwon-cross-pause-extension', 'rouge-suwon', 'fixture-suwon-cross-pause', 'fixture-suwon-cross-pause-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-11-01', '2026-11-30', 'fixture-admin', '2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z');

INSERT INTO payments (id, dojo_id, member_id, period_id, purchase_id, amount_krw, method, paid_at, notes, created_by_admin_id, created_at) VALUES
  ('fixture-suwon-active-purchase-payment', 'rouge-suwon', 'fixture-suwon-active', 'fixture-suwon-active-period', 'fixture-suwon-active-purchase', 100000, 'cash', '2026-10-04T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-duplicate-purchase-payment', 'rouge-suwon', 'fixture-suwon-duplicate', 'fixture-suwon-duplicate-period', 'fixture-suwon-duplicate-purchase', 270000, 'cash', '2026-10-04T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-expired-purchase-payment', 'rouge-suwon', 'fixture-suwon-expired', 'fixture-suwon-expired-period', 'fixture-suwon-expired-purchase', 100000, 'cash', '2026-10-04T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-paused-purchase-payment', 'rouge-suwon', 'fixture-suwon-paused', 'fixture-suwon-paused-period', 'fixture-suwon-paused-purchase', 100000, 'cash', '2026-10-04T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-upcoming-purchase-payment', 'rouge-suwon', 'fixture-suwon-upcoming', 'fixture-suwon-upcoming-period', 'fixture-suwon-upcoming-purchase', 100000, 'cash', '2026-10-04T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-refunded-purchase-payment', 'rouge-suwon', 'fixture-suwon-refunded', 'fixture-suwon-refunded-period', 'fixture-suwon-refunded-purchase', 100000, 'cash', '2026-10-04T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-cross-pause-purchase-payment', 'rouge-suwon', 'fixture-suwon-cross-pause', 'fixture-suwon-cross-pause-period', 'fixture-suwon-cross-pause-purchase', 100000, 'cash', '2026-10-01T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-01T00:00:00.000Z'),
  ('fixture-suwon-month-end-purchase-payment', 'rouge-suwon', 'fixture-suwon-month-end', 'fixture-suwon-month-end-period', 'fixture-suwon-month-end-purchase', 100000, 'cash', '2026-10-04T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-leap-purchase-payment', 'rouge-suwon', 'fixture-suwon-leap', 'fixture-suwon-leap-period', 'fixture-suwon-leap-purchase', 100000, 'cash', '2026-10-04T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-gwangju-active-purchase-payment', 'rouge-gwangju', 'fixture-gwangju-active', 'fixture-gwangju-active-period', 'fixture-gwangju-active-purchase', 100000, 'cash', '2026-10-04T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-seongnam-active-purchase-payment', '10thplanet-seongnam', 'fixture-seongnam-active', 'fixture-seongnam-active-period', 'fixture-seongnam-active-purchase', 100000, 'cash', '2026-10-04T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-active-prior-purchase-payment', 'rouge-suwon', 'fixture-suwon-active', 'fixture-suwon-active-prior', 'fixture-suwon-active-prior-purchase', 95000, 'cash', '2026-07-01T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-07-01T00:00:00.000Z'),
  ('fixture-suwon-cross-pause-extension-payment', 'rouge-suwon', 'fixture-suwon-cross-pause', 'fixture-suwon-cross-pause-period', 'fixture-suwon-cross-pause-extension', 100000, 'cash', '2026-10-02T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-02T00:00:00.000Z');

INSERT INTO membership_pauses (id, dojo_id, member_id, period_id, requested_start_date, requested_end_date, actual_start_date, actual_end_date, granted_days, recovered_days, reason, status, created_by_admin_id, created_at, resolved_by_admin_id, resolved_at) VALUES
  ('fixture-current-pause', 'rouge-suwon', 'fixture-suwon-paused', 'fixture-suwon-paused-period', '2026-10-04', '2026-10-06', '2026-10-04', '2026-10-06', 3, 0, '', 'registered', 'fixture-admin', '2026-10-04T00:00:00.000Z', NULL, NULL),
  ('fixture-cross-pause', 'rouge-suwon', 'fixture-suwon-cross-pause', 'fixture-suwon-cross-pause-period', '2026-10-28', '2026-11-03', '2026-10-28', '2026-11-03', 7, 0, '', 'registered', 'fixture-admin', '2026-10-03T00:00:00.000Z', NULL, NULL);

INSERT INTO membership_refunds (id, dojo_id, member_id, period_id, amount_krw, refund_date, reason, created_by_admin_id, created_at) VALUES
  ('fixture-refund', 'rouge-suwon', 'fixture-suwon-refunded', 'fixture-suwon-refunded-period', 80000, '2026-10-04', '가상 환불 기록. 실제 지급 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z');

INSERT INTO membership_period_changes (id, dojo_id, member_id, period_id, purchase_id, pause_id, refund_id, kind, before_start_date, before_end_date, after_start_date, after_end_date, before_status, after_status, duration_months, days_delta, reason, created_by_admin_id, created_at) VALUES
  ('fixture-suwon-active-purchase-change', 'rouge-suwon', 'fixture-suwon-active', 'fixture-suwon-active-period', 'fixture-suwon-active-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-10-02', '2026-11-01', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-duplicate-purchase-change', 'rouge-suwon', 'fixture-suwon-duplicate', 'fixture-suwon-duplicate-period', 'fixture-suwon-duplicate-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-10-02', '2027-01-01', NULL, 'active', 3, NULL, '가상 등록', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-expired-purchase-change', 'rouge-suwon', 'fixture-suwon-expired', 'fixture-suwon-expired-period', 'fixture-suwon-expired-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-09-01', '2026-09-30', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-paused-purchase-change', 'rouge-suwon', 'fixture-suwon-paused', 'fixture-suwon-paused-period', 'fixture-suwon-paused-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-10-01', '2026-10-31', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-upcoming-purchase-change', 'rouge-suwon', 'fixture-suwon-upcoming', 'fixture-suwon-upcoming-period', 'fixture-suwon-upcoming-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-10-10', '2026-11-09', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-refunded-purchase-change', 'rouge-suwon', 'fixture-suwon-refunded', 'fixture-suwon-refunded-period', 'fixture-suwon-refunded-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-10-02', '2026-11-01', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-cross-pause-purchase-change', 'rouge-suwon', 'fixture-suwon-cross-pause', 'fixture-suwon-cross-pause-period', 'fixture-suwon-cross-pause-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-10-01', '2026-10-31', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-01T00:00:00.000Z'),
  ('fixture-suwon-month-end-purchase-change', 'rouge-suwon', 'fixture-suwon-month-end', 'fixture-suwon-month-end-period', 'fixture-suwon-month-end-purchase', NULL, NULL, 'registration', NULL, NULL, '2027-01-31', '2027-02-28', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-leap-purchase-change', 'rouge-suwon', 'fixture-suwon-leap', 'fixture-suwon-leap-period', 'fixture-suwon-leap-purchase', NULL, NULL, 'registration', NULL, NULL, '2028-01-31', '2028-02-29', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-gwangju-active-purchase-change', 'rouge-gwangju', 'fixture-gwangju-active', 'fixture-gwangju-active-period', 'fixture-gwangju-active-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-10-02', '2026-11-01', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-seongnam-active-purchase-change', '10thplanet-seongnam', 'fixture-seongnam-active', 'fixture-seongnam-active-period', 'fixture-seongnam-active-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-10-02', '2026-11-01', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-suwon-active-prior-change', 'rouge-suwon', 'fixture-suwon-active', 'fixture-suwon-active-prior', 'fixture-suwon-active-prior-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-07-01', '2026-07-31', NULL, 'active', 1, NULL, '가상 이전 계약 보존', 'fixture-admin', '2026-07-01T00:00:00.000Z'),
  ('fixture-cross-extension-change', 'rouge-suwon', 'fixture-suwon-cross-pause', 'fixture-suwon-cross-pause-period', 'fixture-suwon-cross-pause-extension', NULL, NULL, 'extension', '2026-10-01', '2026-10-31', '2026-10-01', '2026-11-30', 'active', 'active', 1, 30, '가상 추가 구매', 'fixture-admin', '2026-10-02T00:00:00.000Z'),
  ('fixture-current-pause-change', 'rouge-suwon', 'fixture-suwon-paused', 'fixture-suwon-paused-period', NULL, 'fixture-current-pause', NULL, 'pause', '2026-10-01', '2026-10-31', '2026-10-01', '2026-11-03', 'active', 'active', NULL, 3, '가상 휴회 일수 보상', 'fixture-admin', '2026-10-04T00:00:00.000Z'),
  ('fixture-cross-pause-change', 'rouge-suwon', 'fixture-suwon-cross-pause', 'fixture-suwon-cross-pause-period', NULL, 'fixture-cross-pause', NULL, 'pause', '2026-10-01', '2026-11-30', '2026-10-01', '2026-12-07', 'active', 'active', NULL, 7, '가상 휴회 일수 보상', 'fixture-admin', '2026-10-03T00:00:00.000Z'),
  ('fixture-refund-change', 'rouge-suwon', 'fixture-suwon-refunded', 'fixture-suwon-refunded-period', NULL, NULL, 'fixture-refund', 'refund', '2026-10-02', '2026-11-01', '2026-10-02', '2026-11-01', 'active', 'refunded', NULL, 0, '가상 환불 기록. 실제 지급 아님.', 'fixture-admin', '2026-10-04T00:00:00.000Z');

INSERT INTO kiosk_devices (id, dojo_id, name, credential_hash, created_by_admin_id, created_at, last_used_at, revoked_at) VALUES
  ('fixture-revoked-kiosk', 'rouge-suwon', '가상 해제 기기', 'fixture-not-a-valid-credential-hash', 'fixture-admin', '2026-10-04T00:00:00.000Z', NULL, '2026-10-04T00:00:00.000Z');

INSERT INTO attendances (id, dojo_id, member_id, attendance_date, checked_in_at, source, kiosk_device_id, created_by_admin_id, reason, created_at) VALUES
  ('fixture-attendance', 'rouge-suwon', 'fixture-suwon-active', '2026-10-05', '2026-10-05T00:00:00.000Z', 'admin', NULL, 'fixture-admin', '가상 출석 이력. 실제 체크인 아님.', '2026-10-05T00:00:00.000Z');

-- 시작 전 취소한 휴회는 원래 신청을 보존하고 실제 휴회 구간을 남기지 않는다.
INSERT INTO members (id, dojo_id, name, phone, phone_last4, belt, stripes, registered_date, notes, withdrawn_at, current_period_id, version, created_at, updated_at) VALUES
  ('fixture-suwon-cancelled-pause', 'rouge-suwon', '가상 휴회취소', '01000001011', '1011', 'white', 0, '2026-10-01', '시작 전 휴회 취소 검증용 가상 회원', NULL, NULL, 3, '2026-10-01T00:00:00.000Z', '2026-10-03T00:00:00.000Z');

INSERT INTO membership_periods (id, dojo_id, member_id, start_date, end_date, status, version, created_at, updated_at) VALUES
  ('fixture-suwon-cancelled-pause-period', 'rouge-suwon', 'fixture-suwon-cancelled-pause', '2026-10-01', '2026-10-31', 'active', 3, '2026-10-01T00:00:00.000Z', '2026-10-03T00:00:00.000Z');

UPDATE members SET current_period_id = 'fixture-suwon-cancelled-pause-period' WHERE id = 'fixture-suwon-cancelled-pause';

INSERT INTO membership_purchases (id, dojo_id, member_id, period_id, product_id, product_name_snapshot, duration_months_snapshot, amount_krw, sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at) VALUES
  ('fixture-suwon-cancelled-pause-purchase', 'rouge-suwon', 'fixture-suwon-cancelled-pause', 'fixture-suwon-cancelled-pause-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-10-01', '2026-10-31', 'fixture-admin', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');

INSERT INTO payments (id, dojo_id, member_id, period_id, purchase_id, amount_krw, method, paid_at, notes, created_by_admin_id, created_at) VALUES
  ('fixture-suwon-cancelled-pause-purchase-payment', 'rouge-suwon', 'fixture-suwon-cancelled-pause', 'fixture-suwon-cancelled-pause-period', 'fixture-suwon-cancelled-pause-purchase', 100000, 'cash', '2026-10-01T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-01T00:00:00.000Z');

INSERT INTO membership_pauses (id, dojo_id, member_id, period_id, requested_start_date, requested_end_date, actual_start_date, actual_end_date, granted_days, recovered_days, reason, status, created_by_admin_id, created_at, resolved_by_admin_id, resolved_at) VALUES
  ('fixture-cancelled-pause', 'rouge-suwon', 'fixture-suwon-cancelled-pause', 'fixture-suwon-cancelled-pause-period', '2026-10-04', '2026-10-06', NULL, NULL, 3, 3, '가상 미래 휴회 신청', 'cancelled', 'fixture-admin', '2026-10-02T00:00:00.000Z', 'fixture-admin', '2026-10-03T00:00:00.000Z');

INSERT INTO membership_period_changes (id, dojo_id, member_id, period_id, purchase_id, pause_id, refund_id, kind, before_start_date, before_end_date, after_start_date, after_end_date, before_status, after_status, duration_months, days_delta, reason, created_by_admin_id, created_at) VALUES
  ('fixture-cancelled-pause-registration-change', 'rouge-suwon', 'fixture-suwon-cancelled-pause', 'fixture-suwon-cancelled-pause-period', 'fixture-suwon-cancelled-pause-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-10-01', '2026-10-31', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-01T00:00:00.000Z'),
  ('fixture-cancelled-pause-grant-change', 'rouge-suwon', 'fixture-suwon-cancelled-pause', 'fixture-suwon-cancelled-pause-period', NULL, 'fixture-cancelled-pause', NULL, 'pause', '2026-10-01', '2026-10-31', '2026-10-01', '2026-11-03', 'active', 'active', NULL, 3, '가상 휴회 일수 보상', 'fixture-admin', '2026-10-02T00:00:00.000Z'),
  ('fixture-cancelled-pause-cancel-change', 'rouge-suwon', 'fixture-suwon-cancelled-pause', 'fixture-suwon-cancelled-pause-period', NULL, 'fixture-cancelled-pause', NULL, 'pause_cancel', '2026-10-01', '2026-11-03', '2026-10-01', '2026-10-31', 'active', 'active', NULL, -3, '가상 시작 전 휴회 취소', 'fixture-admin', '2026-10-03T00:00:00.000Z');

-- 오늘부터 조기 복귀한 휴회는 실제 쉰 하루만 유지하고 미사용 이틀을 회수한다.
INSERT INTO members (id, dojo_id, name, phone, phone_last4, belt, stripes, registered_date, notes, withdrawn_at, current_period_id, version, created_at, updated_at) VALUES
  ('fixture-suwon-returned-pause', 'rouge-suwon', '가상 조기복귀', '01000001012', '1012', 'white', 0, '2026-10-01', '진행 중 휴회 조기 복귀 검증용 가상 회원', NULL, NULL, 3, '2026-10-01T00:00:00.000Z', '2026-10-05T00:00:00.000Z');

INSERT INTO membership_periods (id, dojo_id, member_id, start_date, end_date, status, version, created_at, updated_at) VALUES
  ('fixture-suwon-returned-pause-period', 'rouge-suwon', 'fixture-suwon-returned-pause', '2026-10-01', '2026-11-01', 'active', 3, '2026-10-01T00:00:00.000Z', '2026-10-05T00:00:00.000Z');

UPDATE members SET current_period_id = 'fixture-suwon-returned-pause-period' WHERE id = 'fixture-suwon-returned-pause';

INSERT INTO membership_purchases (id, dojo_id, member_id, period_id, product_id, product_name_snapshot, duration_months_snapshot, amount_krw, sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at) VALUES
  ('fixture-suwon-returned-pause-purchase', 'rouge-suwon', 'fixture-suwon-returned-pause', 'fixture-suwon-returned-pause-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-10-01', '2026-10-31', 'fixture-admin', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');

INSERT INTO payments (id, dojo_id, member_id, period_id, purchase_id, amount_krw, method, paid_at, notes, created_by_admin_id, created_at) VALUES
  ('fixture-suwon-returned-pause-purchase-payment', 'rouge-suwon', 'fixture-suwon-returned-pause', 'fixture-suwon-returned-pause-period', 'fixture-suwon-returned-pause-purchase', 100000, 'cash', '2026-10-01T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-01T00:00:00.000Z');

INSERT INTO membership_pauses (id, dojo_id, member_id, period_id, requested_start_date, requested_end_date, actual_start_date, actual_end_date, granted_days, recovered_days, reason, status, created_by_admin_id, created_at, resolved_by_admin_id, resolved_at) VALUES
  ('fixture-returned-pause', 'rouge-suwon', 'fixture-suwon-returned-pause', 'fixture-suwon-returned-pause-period', '2026-10-04', '2026-10-06', '2026-10-04', '2026-10-04', 3, 2, '가상 미래 휴회 신청', 'returned', 'fixture-admin', '2026-10-02T00:00:00.000Z', 'fixture-admin', '2026-10-05T00:00:00.000Z');

INSERT INTO membership_period_changes (id, dojo_id, member_id, period_id, purchase_id, pause_id, refund_id, kind, before_start_date, before_end_date, after_start_date, after_end_date, before_status, after_status, duration_months, days_delta, reason, created_by_admin_id, created_at) VALUES
  ('fixture-returned-pause-registration-change', 'rouge-suwon', 'fixture-suwon-returned-pause', 'fixture-suwon-returned-pause-period', 'fixture-suwon-returned-pause-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-10-01', '2026-10-31', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-01T00:00:00.000Z'),
  ('fixture-returned-pause-grant-change', 'rouge-suwon', 'fixture-suwon-returned-pause', 'fixture-suwon-returned-pause-period', NULL, 'fixture-returned-pause', NULL, 'pause', '2026-10-01', '2026-10-31', '2026-10-01', '2026-11-03', 'active', 'active', NULL, 3, '가상 휴회 일수 보상', 'fixture-admin', '2026-10-02T00:00:00.000Z'),
  ('fixture-returned-pause-return-change', 'rouge-suwon', 'fixture-suwon-returned-pause', 'fixture-suwon-returned-pause-period', NULL, 'fixture-returned-pause', NULL, 'pause_return', '2026-10-01', '2026-11-03', '2026-10-01', '2026-11-01', 'active', 'active', NULL, -2, '가상 오늘부터 조기 복귀', 'fixture-admin', '2026-10-05T00:00:00.000Z');

-- 관리자 직접 기간 변경은 원구매·결제·이전 기간을 재계산하지 않고 별도 이력으로 보존한다.
INSERT INTO members (id, dojo_id, name, phone, phone_last4, belt, stripes, registered_date, notes, withdrawn_at, current_period_id, version, created_at, updated_at) VALUES
  ('fixture-suwon-adjusted-period', 'rouge-suwon', '가상 기간조정', '01000001013', '1013', 'white', 0, '2026-07-01', '관리자 직접 기간 변경 검증용 가상 회원', NULL, NULL, 3, '2026-07-01T00:00:00.000Z', '2026-10-03T00:00:00.000Z');

INSERT INTO membership_periods (id, dojo_id, member_id, start_date, end_date, status, version, created_at, updated_at) VALUES
  ('fixture-suwon-adjusted-period-period', 'rouge-suwon', 'fixture-suwon-adjusted-period', '2026-10-02', '2026-11-03', 'active', 3, '2026-10-01T00:00:00.000Z', '2026-10-03T00:00:00.000Z'),
  ('fixture-suwon-adjusted-period-prior', 'rouge-suwon', 'fixture-suwon-adjusted-period', '2026-07-01', '2026-07-31', 'active', 1, '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z');

UPDATE members SET current_period_id = 'fixture-suwon-adjusted-period-period' WHERE id = 'fixture-suwon-adjusted-period';

INSERT INTO membership_purchases (id, dojo_id, member_id, period_id, product_id, product_name_snapshot, duration_months_snapshot, amount_krw, sales_terms_snapshot_json, calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at) VALUES
  ('fixture-suwon-adjusted-period-purchase', 'rouge-suwon', 'fixture-suwon-adjusted-period', 'fixture-suwon-adjusted-period-period', 'rouge-suwon-month-1', '가상 1개월권', 1, 100000, '{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"시작일 포함·달력 개월·동일 일자 전날 또는 월말. 별도 일수 보장 없음."}', '2026-10-01', '2026-10-31', 'fixture-admin', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
  ('fixture-suwon-adjusted-period-prior-purchase', 'rouge-suwon', 'fixture-suwon-adjusted-period', 'fixture-suwon-adjusted-period-prior', 'rouge-suwon-month-1', '가상 기존 약정 31일', 1, 95000, '{"version":"legacy-fixed-contract","confirmedDatesPreserved":true,"description":"기존 확정 종료일 보존. 새 기간 규칙으로 재계산하지 않음."}', '2026-07-01', '2026-07-31', 'fixture-admin', '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z');

INSERT INTO payments (id, dojo_id, member_id, period_id, purchase_id, amount_krw, method, paid_at, notes, created_by_admin_id, created_at) VALUES
  ('fixture-suwon-adjusted-period-purchase-payment', 'rouge-suwon', 'fixture-suwon-adjusted-period', 'fixture-suwon-adjusted-period-period', 'fixture-suwon-adjusted-period-purchase', 100000, 'cash', '2026-10-01T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-10-01T00:00:00.000Z'),
  ('fixture-suwon-adjusted-period-prior-purchase-payment', 'rouge-suwon', 'fixture-suwon-adjusted-period', 'fixture-suwon-adjusted-period-prior', 'fixture-suwon-adjusted-period-prior-purchase', 95000, 'cash', '2026-07-01T00:00:00.000Z', '가상 수기 결제 기록. 실제 결제 아님.', 'fixture-admin', '2026-07-01T00:00:00.000Z');

INSERT INTO membership_period_changes (id, dojo_id, member_id, period_id, purchase_id, pause_id, refund_id, kind, before_start_date, before_end_date, after_start_date, after_end_date, before_status, after_status, duration_months, days_delta, reason, created_by_admin_id, created_at) VALUES
  ('fixture-suwon-adjusted-period-prior-registration-change', 'rouge-suwon', 'fixture-suwon-adjusted-period', 'fixture-suwon-adjusted-period-prior', 'fixture-suwon-adjusted-period-prior-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-07-01', '2026-07-31', NULL, 'active', 1, NULL, '가상 이전 계약 보존', 'fixture-admin', '2026-07-01T00:00:00.000Z'),
  ('fixture-suwon-adjusted-period-registration-change', 'rouge-suwon', 'fixture-suwon-adjusted-period', 'fixture-suwon-adjusted-period-period', 'fixture-suwon-adjusted-period-purchase', NULL, NULL, 'registration', NULL, NULL, '2026-10-01', '2026-10-31', NULL, 'active', 1, NULL, '가상 등록', 'fixture-admin', '2026-10-01T00:00:00.000Z'),
  ('fixture-suwon-adjusted-period-extend-change', 'rouge-suwon', 'fixture-suwon-adjusted-period', 'fixture-suwon-adjusted-period-period', NULL, NULL, NULL, 'adjustment', '2026-10-01', '2026-10-31', '2026-10-01', '2026-11-05', 'active', 'active', NULL, 5, '가상 시설 휴관 보상', 'fixture-admin', '2026-10-02T00:00:00.000Z'),
  ('fixture-suwon-adjusted-period-shorten-change', 'rouge-suwon', 'fixture-suwon-adjusted-period', 'fixture-suwon-adjusted-period-period', NULL, NULL, NULL, 'adjustment', '2026-10-01', '2026-11-05', '2026-10-02', '2026-11-03', 'active', 'active', NULL, -3, '가상 이용기간 입력 오류 정정', 'fixture-admin', '2026-10-03T00:00:00.000Z');

-- seed 표식도 같은 batch의 마지막에 기록한다. 재실행은 기존 변경을 보존한다.
INSERT INTO audit_logs (id, dojo_id, member_id, actor_admin_id, actor_kiosk_device_id, operation, target_type, target_id, before_json, after_json, reason, created_at) VALUES
  ('fixture-seed-v1', NULL, NULL, 'fixture-admin', NULL, 'development_fixture_seed', 'development_fixture', 'v1', NULL, '{"referenceDate":"2026-10-05","synthetic":true}', '빈 개발/테스트 DB 최초 가상 seed', '2026-10-04T00:00:00.000Z');
