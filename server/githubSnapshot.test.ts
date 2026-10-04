import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDatabaseCache, loadGitHubDatabase } from './database.ts'
import { openGitHubSnapshot } from './githubSnapshot.ts'

const fixture = resolve('tests/fixtures/database')
const repository = 'ninezero90hy/bjj-member-manager-database'
const commit = 'a'.repeat(40)
const testToken = 'fictional-test-token'

function jsonResponse(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function githubServer(respond?: (request: Request) => Promise<Response> | Response) {
  const requests: Request[] = []
  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    requests.push(request)
    if (respond) return respond(request)
    const url = new URL(request.url)
    if (url.pathname.includes('/commits/')) return jsonResponse({ sha: commit })
    const path = decodeURIComponent(url.pathname.split('/contents/')[1])
    if (!path || url.searchParams.get('ref') !== commit)
      return jsonResponse({ message: 'Unexpected unpinned request' }, 404)
    return new Response(await readFile(join(fixture, path), 'utf8'), {
      headers: { 'Content-Type': 'application/vnd.github.raw+json; charset=utf-8' },
    })
  })
  vi.stubGlobal('fetch', transport)
  vi.stubEnv('DATABASE_REPOSITORY', repository)
  vi.stubEnv('DATABASE_REF', 'release/preview')
  vi.stubEnv('DATABASE_GITHUB_TOKEN', testToken)
  return { requests, transport }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('Octokit GitHub snapshot', () => {
  it('authenticates reads and pins every file to one commit even while the branch moves', async () => {
    const { requests } = githubServer()
    const snapshot = await loadGitHubDatabase()
    expect(snapshot.metadata.source).toBe('github')
    expect(snapshot.metadata.commit).toBe(commit)
    expect(snapshot.branches.map((branch) => branch.members.length)).toEqual([6, 1, 1])
    const urls = requests.map((request) => new URL(request.url))
    expect(urls[0].pathname).toBe(`/repos/${repository}/commits/release%2Fpreview`)
    expect(
      urls.slice(1).map((url) => decodeURIComponent(url.pathname.split('/contents/')[1])),
    ).toEqual([
      'manifest.json',
      'branches/rouge-suwon.json',
      'branches/rouge-gwangju.json',
      'branches/10thplanet-seongnam.json',
    ])
    for (const request of requests) {
      expect(request.method).toBe('GET')
      expect(request.headers.get('authorization')).toBe(`token ${testToken}`)
    }
    for (const url of urls.slice(1)) expect(url.searchParams.get('ref')).toBe(commit)
    expect(requests[1].headers.get('accept')).toContain('raw')
    expect(JSON.stringify(snapshot)).not.toContain(testToken)
  })

  it('accepts the existing SSH repository setting without executing Git', async () => {
    const { requests } = githubServer()
    vi.stubEnv('DATABASE_REPOSITORY', `git@github.com:${repository}.git`)
    await loadGitHubDatabase()
    expect(new URL(requests[0].url).pathname).toContain(`/repos/${repository}/`)
  })

  it.each(['', '   '])(
    'rejects missing credentials before sending any request (%j)',
    async (token) => {
      const { transport } = githubServer()
      vi.stubEnv('DATABASE_GITHUB_TOKEN', token)
      await expect(loadGitHubDatabase()).rejects.toThrow('DATABASE_GITHUB_TOKEN')
      expect(transport).not.toHaveBeenCalled()
    },
  )

  it.each([
    { repository: 'https://other.example/owner/repo', ref: 'main' },
    { repository: '../owner/repo', ref: 'main' },
    { repository, ref: '--unsafe' },
    { repository, ref: 'main?ref=other' },
  ])('rejects invalid repository or ref before network I/O: %j', async (settings) => {
    const { transport } = githubServer()
    await expect(openGitHubSnapshot({ ...settings, token: testToken })).rejects.toThrow()
    expect(transport).not.toHaveBeenCalled()
  })

  it('rejects invalid commit responses before requesting JSON', async () => {
    const { transport } = githubServer(() => jsonResponse({ sha: 'main' }))
    await expect(loadGitHubDatabase()).rejects.toThrow('커밋 정보')
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it.each([401, 403, 404, 429])(
    'does not retry HTTP %i or leak API error bodies',
    async (status) => {
      const { transport } = githubServer(() =>
        jsonResponse({ message: `private response ${testToken}` }, status, { 'Retry-After': '60' }),
      )
      const error = await loadGitHubDatabase().catch((error: unknown) => error)
      expect(error).toBeInstanceOf(Error)
      expect(String(error)).toContain(`HTTP ${status}`)
      expect(String(error)).not.toContain(testToken)
      expect(error).not.toHaveProperty('request')
      expect(error).not.toHaveProperty('response')
      expect(error).not.toHaveProperty('cause')
      expect(transport).toHaveBeenCalledTimes(1)
    },
  )

  it('retries a transient server error and still reads one complete snapshot', async () => {
    let attempts = 0
    const { requests } = githubServer(async (request) => {
      const url = new URL(request.url)
      if (url.pathname.includes('/commits/')) {
        attempts += 1
        if (attempts === 1) return jsonResponse({ message: 'Temporary failure' }, 503)
        return jsonResponse({ sha: commit })
      }
      return new Response(
        await readFile(
          join(fixture, decodeURIComponent(url.pathname.split('/contents/')[1])),
          'utf8',
        ),
      )
    })
    const snapshot = await loadGitHubDatabase()
    expect(attempts).toBe(2)
    expect(requests).toHaveLength(6)
    expect(snapshot.metadata.commit).toBe(commit)
  })

  it('aborts a timed-out request without retrying or exposing transport errors', async () => {
    const nativeSetTimeout = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...arguments_) => {
      return nativeSetTimeout(callback, delay === 30_000 ? 20 : delay, ...arguments_)
    })
    const { transport } = githubServer(
      (request) =>
        new Promise((_, reject) => {
          if (request.signal.aborted) {
            reject(request.signal.reason)
            return
          }
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          })
        }),
    )
    const startedAt = performance.now()
    await expect(loadGitHubDatabase()).rejects.toThrow('요청 제한 시간')
    expect(performance.now() - startedAt).toBeLessThan(1000)
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('does not publish or retry the cache after a branch file is unavailable', async () => {
    const { requests } = githubServer(async (request) => {
      const url = new URL(request.url)
      if (url.pathname.includes('/commits/')) return jsonResponse({ sha: commit })
      const path = decodeURIComponent(url.pathname.split('/contents/')[1])
      if (path === 'branches/rouge-gwangju.json') return jsonResponse({ message: 'Missing' }, 404)
      return new Response(await readFile(join(fixture, path), 'utf8'))
    })
    const cache = createDatabaseCache(loadGitHubDatabase)
    await expect(cache.ready()).rejects.toThrow('HTTP 404')
    await expect(cache.branch('rouge-suwon')).rejects.toThrow('HTTP 404')
    expect(requests).toHaveLength(4)
  })

  it('makes no GitHub requests for repeated or concurrent cached reads', async () => {
    const { requests } = githubServer()
    const cache = createDatabaseCache(loadGitHubDatabase)
    await Promise.all([cache.ready(), cache.branch('rouge-suwon'), cache.branch('rouge-gwangju')])
    const branch = await cache.branch('rouge-suwon')
    branch!.members[0].name = 'changed'
    expect((await cache.branch('rouge-suwon'))!.members[0].name).toBe('김도윤')
    expect(requests).toHaveLength(5)
  })

  it.each(['text/plain', 'application/octet-stream'])(
    'accepts raw JSON with %s encoding',
    async (contentType) => {
      githubServer(async (request) => {
        const url = new URL(request.url)
        if (url.pathname.includes('/commits/')) return jsonResponse({ sha: commit })
        return new Response(
          await readFile(
            join(fixture, decodeURIComponent(url.pathname.split('/contents/')[1])),
            'utf8',
          ),
          {
            headers: { 'Content-Type': contentType },
          },
        )
      })
      expect((await loadGitHubDatabase()).branches).toHaveLength(3)
    },
  )

  it('rejects non-file API responses', async () => {
    githubServer((request) => {
      if (new URL(request.url).pathname.includes('/commits/')) return jsonResponse({ sha: commit })
      return jsonResponse([{ type: 'dir', name: 'branches' }])
    })
    await expect(loadGitHubDatabase()).rejects.toThrow('JSON 파일 원문')
  })

  it('rejects malformed UTF-8 bytes in binary raw responses', async () => {
    githubServer((request) => {
      if (new URL(request.url).pathname.includes('/commits/')) return jsonResponse({ sha: commit })
      return new Response(new Uint8Array([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]), {
        headers: { 'Content-Type': 'application/octet-stream' },
      })
    })
    await expect(loadGitHubDatabase()).rejects.toThrow('UTF-8 인코딩')
  })

  it.each(['text/plain', 'application/octet-stream'])(
    'rejects files exceeding the existing 4 MiB limit (%s)',
    async (contentType) => {
      githubServer((request) => {
        if (new URL(request.url).pathname.includes('/commits/'))
          return jsonResponse({ sha: commit })
        return new Response(' '.repeat(4 * 1024 * 1024 + 1), {
          headers: { 'Content-Type': contentType },
        })
      })
      await expect(loadGitHubDatabase()).rejects.toThrow('4 MiB')
    },
  )

  it('sanitizes malformed JSON instead of exposing file contents in server errors', async () => {
    githubServer((request) => {
      if (new URL(request.url).pathname.includes('/commits/')) return jsonResponse({ sha: commit })
      return new Response(`private malformed file ${testToken}`)
    })
    const error = await loadGitHubDatabase().catch((error: unknown) => error)
    expect(String(error)).toContain('JSON 파일 형식')
    expect(String(error)).not.toContain(testToken)
  })
})
