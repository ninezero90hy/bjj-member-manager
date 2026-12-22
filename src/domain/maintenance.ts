export const MAINTENANCE_PATH = '/api/runtime/maintenance'
export const MAINTENANCE_PROTOCOL = 1
export const MAINTENANCE_MESSAGE = '서비스 점검 중입니다.'
export const MAINTENANCE_RETURN_MESSAGE = '점검이 끝나면 화면이 자동으로 돌아옵니다.'
export const MAINTENANCE_CHECKING_MESSAGE = '서비스 상태를 확인하고 있습니다.'
export const MAINTENANCE_CODES = {
  maintenance: 'SERVICE_MAINTENANCE',
  checking: 'SERVICE_STATUS_UNAVAILABLE',
} as const
