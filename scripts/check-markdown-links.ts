import { spawnSync } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { format, type Plugin } from 'prettier'
import { parsers, printers } from 'prettier/plugins/markdown'

const MAX_GIT_OUTPUT_BYTES = 16 * 1024 * 1024
const EXTERNAL_DESTINATION = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i

type MarkdownLink = { destination: string; line: number }
export type LinkViolation = { filePath: string; line: number; destination: string; message: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function visitMarkdown(node: unknown, visit: (node: Record<string, unknown>) => void) {
  if (!isRecord(node) || typeof node.type !== 'string') throw new Error('Markdown AST 관측 실패')
  visit(node)
  if (!Array.isArray(node.children)) return
  for (const child of node.children) visitMarkdown(child, visit)
}

function nodeText(node: unknown): string {
  if (!isRecord(node)) return ''
  if (node.type === 'html') return ''
  if (typeof node.value === 'string') return node.value
  if (typeof node.alt === 'string') return node.alt
  if (!Array.isArray(node.children)) return ''
  return node.children.map(nodeText).join('')
}

function nodeLine(node: Record<string, unknown>) {
  if (!isRecord(node.position) || !isRecord(node.position.start)) return 1
  return typeof node.position.start.line === 'number' ? node.position.start.line : 1
}

/** 기존 Prettier Markdown 파서로 실제 링크·참조 링크·제목을 읽고 코드 예제는 제외한다. */
export async function readMarkdownLinks(source: string) {
  let root: unknown
  const capture: Plugin = {
    parsers: {
      'markdown-links': {
        ...parsers.markdown,
        parse: async (text, options) => {
          root = await parsers.markdown.parse(text, options)
          return root
        },
      },
    },
    printers,
  }
  await format(source, { parser: 'markdown-links', plugins: [capture] })
  const definitions = new Map<string, string>()
  const headings = new Set<string>()
  const links: MarkdownLink[] = []
  visitMarkdown(root, (node) => {
    if (
      node.type === 'definition' &&
      typeof node.identifier === 'string' &&
      typeof node.url === 'string' &&
      !definitions.has(node.identifier)
    )
      definitions.set(node.identifier, node.url)
    if (node.type !== 'heading') return
    const slug = nodeText(node)
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '')
      .replace(/ /g, '-')
    let suffix = 0
    let anchor = slug
    while (headings.has(anchor)) {
      suffix += 1
      anchor = `${slug}-${suffix}`
    }
    headings.add(anchor)
  })
  visitMarkdown(root, (node) => {
    if ((node.type === 'link' || node.type === 'image') && typeof node.url === 'string')
      links.push({ destination: node.url, line: nodeLine(node) })
    if (node.type !== 'linkReference' && node.type !== 'imageReference') return
    if (typeof node.identifier !== 'string') return
    const destination = definitions.get(node.identifier)
    if (destination) links.push({ destination, line: nodeLine(node) })
  })
  return { headings, links }
}

function gitOutput(projectRoot: string, arguments_: string[]) {
  const result = spawnSync('git', arguments_, {
    cwd: projectRoot,
    encoding: 'utf8',
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'Git 문서 목록 조회 실패')
  return result.stdout
}

function gitPaths(projectRoot: string, arguments_: string[]) {
  return gitOutput(projectRoot, arguments_).split('\0').filter(Boolean)
}

/** 변경 문서와 변경 대상을 가리키는 기존 문서의 로컬 링크를 검사한다. 파일·Git·네트워크를 변경하지 않는다. */
export async function checkMarkdownLinks(
  projectRoot: string,
  requestedBase?: string,
): Promise<LinkViolation[]> {
  const tracked = gitPaths(projectRoot, ['ls-files', '-z'])
  const untracked = gitPaths(projectRoot, ['ls-files', '--others', '--exclude-standard', '-z'])
  const sources = [...new Set([...tracked, ...untracked])].filter(
    (path) => extname(path).toLowerCase() === '.md',
  )
  const remote = spawnSync('git', ['rev-parse', '--verify', 'refs/remotes/origin/main'], {
    cwd: projectRoot,
    encoding: 'utf8',
  })
  const baseRef = requestedBase ?? (remote.status === 0 ? 'origin/main' : 'HEAD')
  const initialPush = /^0{40}$/.test(baseRef)
  const changed = new Set(untracked)
  if (initialPush) for (const path of tracked) changed.add(path)
  if (!initialPush) {
    const requestedSha = gitOutput(projectRoot, [
      'rev-parse',
      '--verify',
      '--end-of-options',
      `${baseRef}^{commit}`,
    ]).trim()
    const baseSha = gitOutput(projectRoot, ['merge-base', requestedSha, 'HEAD']).trim()
    for (const path of gitPaths(projectRoot, [
      'diff',
      '--name-only',
      '--no-renames',
      '-z',
      baseSha,
      '--',
    ]))
      changed.add(path)
    for (const path of gitPaths(projectRoot, [
      'diff',
      '--cached',
      '--name-only',
      '--no-renames',
      '-z',
      '--',
    ]))
      changed.add(path)
  }
  const violations: LinkViolation[] = []
  const documents = new Map<string, Awaited<ReturnType<typeof readMarkdownLinks>>>()
  const readDocument = async (path: string) => {
    const cached = documents.get(path)
    if (cached) return cached
    const document = await readMarkdownLinks(await readFile(resolve(projectRoot, path), 'utf8'))
    documents.set(path, document)
    return document
  }
  for (const filePath of sources) {
    const sourceExists = await stat(resolve(projectRoot, filePath)).catch(() => null)
    if (!sourceExists) continue
    const document = await readDocument(filePath)
    for (const { destination, line } of document.links) {
      if (EXTERNAL_DESTINATION.test(destination)) continue
      const fragmentIndex = destination.indexOf('#')
      const address = fragmentIndex < 0 ? destination : destination.slice(0, fragmentIndex)
      const fragment = fragmentIndex < 0 ? '' : destination.slice(fragmentIndex + 1)
      const report = (message: string) => violations.push({ filePath, line, destination, message })
      const decoded = (() => {
        try {
          return {
            path: decodeURIComponent(address.split('?', 1)[0]),
            anchor: decodeURIComponent(fragment ?? ''),
          }
        } catch {
          return null
        }
      })()
      if (!decoded) {
        if (changed.has(filePath)) report('로컬 링크의 URL 인코딩이 올바르지 않습니다.')
        continue
      }
      const target = decoded.path
        ? resolve(
            isAbsolute(decoded.path) ? projectRoot : dirname(resolve(projectRoot, filePath)),
            decoded.path.replace(/^\//, ''),
          )
        : resolve(projectRoot, filePath)
      const targetPath = relative(projectRoot, target)
      if (!changed.has(filePath) && !changed.has(targetPath)) continue
      if (targetPath === '..' || targetPath.startsWith('../')) {
        report('저장소 밖의 경로를 가리킵니다.')
        continue
      }
      const targetExists = await stat(target).catch(() => null)
      if (!targetExists) {
        report('링크 대상 파일 또는 디렉터리가 없습니다.')
        continue
      }
      if (!decoded.anchor || extname(target).toLowerCase() !== '.md' || !targetExists.isFile())
        continue
      if (!(await readDocument(targetPath)).headings.has(decoded.anchor))
        report('Markdown 제목 앵커가 없습니다.')
    }
  }
  return violations
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const arguments_ = process.argv.slice(2)
    if (
      arguments_.length &&
      (arguments_.length !== 2 || arguments_[0] !== '--base' || !arguments_[1])
    )
      throw new Error('사용법: npm run lint:docs -- [--base <비교 기준>]')
    const violations = await checkMarkdownLinks(
      process.cwd(),
      arguments_[1] ?? process.env.BJJ_DOCS_BASE,
    )
    for (const violation of violations)
      console.error(
        `${violation.filePath}:${violation.line} ${violation.destination}: ${violation.message}`,
      )
    if (violations.length) process.exitCode = 1
    if (!violations.length)
      console.log('변경 문서·변경 대상의 로컬 링크·Markdown 제목 앵커 검사 통과')
  } catch (error) {
    console.error(error instanceof Error ? error.message : '문서 링크 검사 실패')
    process.exitCode = 1
  }
}
