import { readdir, readFile } from 'node:fs/promises'
import { extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const SOURCE_DIRECTORIES = ['src', 'server', 'workers', 'scripts', 'tests']
const GENERATED_WORKER_TYPES = join('workers', 'runtime.generated.d.ts')
const SCRIPT_KINDS = new Map([
  ['.ts', ts.ScriptKind.TS],
  ['.tsx', ts.ScriptKind.TSX],
  ['.js', ts.ScriptKind.JS],
  ['.jsx', ts.ScriptKind.JSX],
  ['.mjs', ts.ScriptKind.JS],
  ['.cjs', ts.ScriptKind.JS],
])

export type StyleViolation = {
  filePath: string
  line: number
  column: number
  rule: 'no-else'
  message: string
}

/** 소스를 AST로 검사한다. 문자열·주석과 구분해 else와 else if만 거절한다. */
export function findStyleViolations(sourceText: string, filePath: string): StyleViolation[] {
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    SCRIPT_KINDS.get(extname(filePath)) ?? ts.ScriptKind.TS,
  )
  const violations: StyleViolation[] = []
  const visit = (node: ts.Node) => {
    if (ts.isIfStatement(node) && node.elseStatement) {
      const elseToken = node
        .getChildren(sourceFile)
        .find((child) => child.kind === ts.SyntaxKind.ElseKeyword)
      const position = sourceFile.getLineAndCharacterOfPosition(
        (elseToken ?? node.elseStatement).getStart(sourceFile),
      )
      violations.push({
        filePath,
        line: position.line + 1,
        column: position.character + 1,
        rule: 'no-else',
        message: 'else·else if 대신 guard clause 또는 early return을 사용하세요.',
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return violations
}

async function collectSourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const groups = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) return collectSourceFiles(path)
      if (entry.isFile() && SCRIPT_KINDS.has(extname(path))) return [path]
      return []
    }),
  )
  return groups.flat()
}

/** 프로젝트 코드와 루트 설정을 검사한다. 의존성·빌드·JSON·CSS는 읽지 않는다. */
export async function checkCodeStyle(projectRoot: string): Promise<StyleViolation[]> {
  const rootEntries = await readdir(projectRoot, { withFileTypes: true })
  const rootFiles = rootEntries
    .filter((entry) => entry.isFile() && SCRIPT_KINDS.has(extname(entry.name)))
    .map((entry) => join(projectRoot, entry.name))
  const directoryFiles = await Promise.all(
    SOURCE_DIRECTORIES.map((directory) => collectSourceFiles(join(projectRoot, directory))),
  )
  const paths = [...rootFiles, ...directoryFiles.flat()]
    .filter((path) => relative(projectRoot, path) !== GENERATED_WORKER_TYPES)
    .sort()
  const violations = await Promise.all(
    paths.map(async (path) =>
      findStyleViolations(await readFile(path, 'utf8'), relative(projectRoot, path)),
    ),
  )
  return violations.flat()
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = await checkCodeStyle(process.cwd())
  for (const violation of violations) {
    console.error(
      `${violation.filePath}:${violation.line}:${violation.column} [${violation.rule}] ${violation.message}`,
    )
  }
  if (violations.length) process.exitCode = 1
  if (!violations.length) console.log('AST 코드 스타일 검사 통과')
}
