import { readFile, writeFile } from 'node:fs/promises'
import { pwaManifests } from '../src/config/pwa.ts'

const checkOnly = process.argv.slice(2).includes('--check')
for (const entry of pwaManifests()) {
  const target = new URL(`../public${entry.path}`, import.meta.url)
  const expected = `${JSON.stringify(entry.manifest, null, 2)}\n`
  if (checkOnly) {
    const saved = await readFile(target, 'utf8')
    if (saved !== expected) throw new Error(`PWA 지점 설정을 다시 생성해주세요: ${entry.path}`)
    continue
  }
  await writeFile(target, expected)
}
console.info(
  checkOnly ? 'PWA 공개 지점 설치 설정 일치 검증 통과.' : 'PWA 공개 지점 설치 설정 생성 완료.',
)
