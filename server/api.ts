import type { IncomingMessage, ServerResponse } from 'node:http'
import { maskName, phoneLastFour } from '../src/domain/membership.ts'
import type { DatabaseCache } from './database.ts'

export async function previewResponse(cache: DatabaseCache, request: Request): Promise<Response> {
  const url = new URL(request.url)
  const route = /^\/api\/preview\/branches\/([^/]+)(\/kiosk)?$/.exec(url.pathname)
  const respond = (data: unknown, status = 200) =>
    Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
  if (!route) return respond({ error: '경로를 찾을 수 없습니다.' }, 404)
  const kiosk = Boolean(route[2])
  if (request.method !== (kiosk ? 'POST' : 'GET'))
    return respond({ error: '지원하지 않는 요청입니다.' }, 405)
  try {
    const data = await cache.branch(decodeURIComponent(route[1]))
    if (!data) return respond({ error: '등록되지 않은 지점입니다.' }, 404)
    if (!kiosk) return respond(data)
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return respond({ error: '입력 형식을 확인해주세요.' }, 400)
    }
    const lastFour =
      body && typeof body === 'object' && 'lastFour' in body ? body.lastFour : undefined
    if (typeof lastFour !== 'string' || !/^\d{4}$/.test(lastFour))
      return respond({ error: '번호 뒤 4자리를 입력해주세요.' }, 400)
    return respond(
      data.members
        .filter((member) => phoneLastFour(member.phone) === lastFour)
        .map((member) => ({
          id: member.id,
          displayName: maskName(member.name),
          membership: member.membership,
        })),
    )
  } catch {
    return respond({ error: '데이터 캐시를 불러오지 못했습니다. 서버 설정을 확인해주세요.' }, 503)
  }
}

export function previewMiddleware(cache: DatabaseCache) {
  return async (req: IncomingMessage, res: ServerResponse, next?: () => void) => {
    if (!req.url?.startsWith('/api/')) {
      if (next) return next()
      res.writeHead(404).end()
      return
    }
    try {
      const buffers: Buffer[] = []
      let length = 0
      for await (const chunk of req) {
        length += chunk.length
        if (length > 4096) {
          res.writeHead(413).end()
          return
        }
        buffers.push(Buffer.from(chunk))
      }
      const method = req.method || 'GET'
      const body = Buffer.concat(buffers)
      const request = new Request(`http://localhost${req.url}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(method === 'GET' || method === 'HEAD' || !body.length ? {} : { body }),
      })
      const response = await previewResponse(cache, request)
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(await response.text())
    } catch {
      res.writeHead(400, { 'Cache-Control': 'no-store' }).end()
    }
  }
}
