// The explain graph as a Mermaid diagram (LangGraph's own export), for docs/ai-graph.mmd.
import { buildExplainGraph } from './explain-graph'
import { createMemoryAiStore } from './store'
import { DEFAULT_AI_SETTINGS } from './settings'

export async function explainGraphMermaid(): Promise<string> {
  // The structure does not depend on the dependencies; these are never called.
  const graph = buildExplainGraph({
    loadComparison: async () => null,
    llm: null,
    model: 'diagram',
    provider: 'none',
    store: createMemoryAiStore(),
    prompt: { version: 'diagram', system: '' },
    settings: DEFAULT_AI_SETTINGS,
  })
  return `${(await graph.getGraphAsync()).drawMermaid().trim()}\n`
}
