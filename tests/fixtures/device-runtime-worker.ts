import { todayInSeoul } from '../../src/domain/membership.ts'
import worker from '../../workers/index.ts'
/** 로컬 test 전용 래퍼이며 실제 Worker의 라우팅과 기기 API를 그대로 실행한다. */
export default {
  async fetch(
    request: Request,
    environment: Omit<WorkerBindings, 'APP_ENV'> & { APP_ENV?: string },
  ) {
    if (
      environment.APP_ENV !== 'test' ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(request.url).hostname)
    )
      return new Response(null, { status: 503 })
    return worker.fetch(request, {
      ...environment,
      TEST_TODAY: todayInSeoul(),
      AUTH_ENABLED: 'true',
      AUTH_ORIGIN: 'http://localhost:5173',
      GOOGLE_CLIENT_ID: 'synthetic-device-client',
    })
  },
}
