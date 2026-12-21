export type AdminSaveConflict =
  | 'changed'
  | 'schedule-rejected'
  | 'reload-failed'
  | 'paused'
  | 'purchase-paused'
  | 'expired'
  | 'expired-sessions'
  | 'refunded'
  | 'withdrawn'

export const ADMIN_LATEST_LOOKUP_FAILURE =
  '최신 내용을 불러오지 못했어요. 잠시 후 다시 조회해 주세요.'
