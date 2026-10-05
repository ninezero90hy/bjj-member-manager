import { readFile, writeFile } from 'node:fs/promises'
import { summarizeCpuEvidence } from './remote/cpu-evidence.ts'

const reportPath = process.argv[2] ?? '.wrangler/remote/preview-http.json'
const logsPath = process.argv[3] ?? '.wrangler/remote/preview-invocations.json'
const outputPath = process.argv[4] ?? '.wrangler/remote/preview-cpu.json'
const rootSpansPath = process.argv[5]
const report: unknown = JSON.parse(await readFile(reportPath, 'utf8'))
const logs: unknown = JSON.parse(await readFile(logsPath, 'utf8'))
const rootSpans: unknown = rootSpansPath ? JSON.parse(await readFile(rootSpansPath, 'utf8')) : []
const summary = summarizeCpuEvidence(report, logs, rootSpans)
await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`)
console.log(
  JSON.stringify(
    {
      matched: summary.matched,
      versions: summary.versions,
      sourceCounts: summary.sourceCounts,
      crossChecked: summary.crossChecked,
      summary: summary.summary,
    },
    null,
    2,
  ),
)
