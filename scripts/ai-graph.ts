// Writes the explain workflow's diagram, exported by LangGraph itself, to docs/ai-graph.mmd
// (Mermaid; GitHub renders it in the README). Run after changing server/ai/explain-graph.ts:
//   npm run ai:graph
// tests/unit/ai-graph.test.ts fails when the file and the graph disagree.
import { writeFileSync } from 'node:fs'
import { explainGraphMermaid } from '../server/ai/graph-diagram'

writeFileSync('docs/ai-graph.mmd', await explainGraphMermaid())
console.log('docs/ai-graph.mmd written')
