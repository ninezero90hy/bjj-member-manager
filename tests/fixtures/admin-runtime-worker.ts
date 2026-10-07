import type { D1Database } from '@cloudflare/workers-types'
import { createLocalJWKSet } from 'jose'
import { createGoogleVerifier } from '../../workers/auth/google.ts'
import { adminAuthResponse } from '../../workers/auth/router.ts'
import { adminManagementResponse } from '../../workers/auth/management-router.ts'
import { requireAdminBranchAccess } from '../../workers/auth/branch-access.ts'
import { createD1PreviewReader, previewResponse } from '../../workers/preview.ts'
import {
  ADMIN_RUNTIME_TEST_CLIENT_ID,
  ADMIN_RUNTIME_TEST_KEY_ID,
  ADMIN_RUNTIME_TEST_NOW,
  ADMIN_RUNTIME_TEST_ORIGIN,
} from './admin-runtime-settings.ts'

type TestBindings = {
  DB: D1Database
  APP_ENV: string
  LOCAL_AUTH_RUNTIME_TEST: string
  LOCAL_AUTH_PUBLIC_MODULUS: string
  LOCAL_AUTH_PUBLIC_EXPONENT: string
}

/** 격리 로컬 검증 전용 entry다. 임시 공개 키를 코드 의존성으로 주입하고 운영 설정을 읽지 않는다. */
export default {
  async fetch(request: Request, environment: TestBindings): Promise<Response> {
    const hostname = new URL(request.url).hostname
    if (
      environment.APP_ENV !== 'test' ||
      environment.LOCAL_AUTH_RUNTIME_TEST !== 'true' ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(hostname) ||
      typeof environment.LOCAL_AUTH_PUBLIC_MODULUS !== 'string' ||
      typeof environment.LOCAL_AUTH_PUBLIC_EXPONENT !== 'string'
    ) {
      return new Response(null, { status: 503 })
    }
    const now = () => new Date(ADMIN_RUNTIME_TEST_NOW)
    const authEnvironment = {
      DB: environment.DB,
      APP_ENV: 'test',
      AUTH_ENABLED: 'true',
      GOOGLE_CLIENT_ID: ADMIN_RUNTIME_TEST_CLIENT_ID,
      AUTH_ORIGIN: ADMIN_RUNTIME_TEST_ORIGIN,
    }
    const path = new URL(request.url).pathname
    if (path === '/api/admin/admins' || path.startsWith('/api/admin/admins/')) {
      return adminManagementResponse(request, authEnvironment, { now })
    }
    if (path.startsWith('/api/preview/')) {
      return previewResponse(
        request,
        {
          ...authEnvironment,
          PREVIEW_ENABLED: 'true',
          TEST_TODAY: ADMIN_RUNTIME_TEST_NOW.slice(0, 10),
        },
        createD1PreviewReader(environment.DB),
        (branchId) => requireAdminBranchAccess(request, authEnvironment, branchId, { now }),
      )
    }
    const keySet = createLocalJWKSet({
      keys: [
        {
          kty: 'RSA',
          alg: 'RS256',
          use: 'sig',
          kid: ADMIN_RUNTIME_TEST_KEY_ID,
          n: environment.LOCAL_AUTH_PUBLIC_MODULUS,
          e: environment.LOCAL_AUTH_PUBLIC_EXPONENT,
        },
      ],
    })
    return adminAuthResponse(request, authEnvironment, {
      verifyGoogle: createGoogleVerifier({ keySet, now }),
      now,
    })
  },
}
