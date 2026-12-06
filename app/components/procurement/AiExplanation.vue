<script setup lang="ts">
// The AI explanation panel. Loads AFTER the comparison (which the page already shows), streaming
// progress from POST /api/procurement/products/:code/explain.
//
// The answer is BUILT HERE from two parts: the verified AI JSON (words only: summary, themes,
// comments, which words to quote) and the evidence pack (every number and every source, from code).
// A quote is shown only because the server checked it is an exact part of the supplier's reason.
// When the AI is not available, the same facts are shown without AI, with the reason why.
import type { ComparisonView } from '#shared/procurement-api'
import { EXPLAIN_STAGES, type ExplainResult, type ExplainStage } from '#shared/ai'
import { factSourceText, isSupplierFact, type EvidenceLine, type Fact } from '#shared/evidence'
import { REASON_QUALITY_LABELS } from '#shared/procurement'
import { formatPrice } from '#shared/pricing'
import { readSse } from '#shared/sse'

const props = defineProps<{ code: string, comparison: ComparisonView, date?: string, includePending: boolean }>()

const stages = ref<ExplainStage[]>([])
const result = ref<ExplainResult | null>(null)
const failure = ref<string | null>(null)
const running = ref(false)
let ctrl: AbortController | null = null

const pack = computed(() => props.comparison.evidence)
const hasChanges = computed(() => (pack.value?.lines.length ?? 0) > 0)

async function run(refresh = false) {
  ctrl?.abort()
  ctrl = new AbortController()
  running.value = true
  result.value = null
  failure.value = null
  stages.value = []
  try {
    const res = await fetch(`/api/procurement/products/${props.code}/explain`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept': 'text/event-stream' },
      body: JSON.stringify({ comparison: props.comparison.kind, ...(props.date ? { date: props.date } : {}), includePending: props.includePending, refresh }),
      signal: ctrl.signal,
    })
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { message?: string } | null
      failure.value = body?.message ?? `The request failed (HTTP ${res.status}).`
      return
    }
    await readSse(res, (e) => {
      if (e.event === 'progress') stages.value = [...stages.value, (JSON.parse(e.data) as { stage: ExplainStage }).stage]
      else if (e.event === 'result') result.value = JSON.parse(e.data) as ExplainResult
    })
    if (!result.value) failure.value = 'The explanation stopped before it finished.'
  }
  catch (err) {
    if ((err as Error).name !== 'AbortError') failure.value = 'The explanation could not be loaded (network error).'
  }
  finally {
    running.value = false
  }
}
onMounted(() => {
  if (hasChanges.value) void run()
})
onBeforeUnmount(() => ctrl?.abort())

// A verified answer is used only if it was checked against the evidence shown on this page.
const answer = computed(() => {
  const r = result.value
  return r?.outcome === 'answer' && r.explanation && r.evidenceHash === props.comparison.evidenceHash ? r.explanation : null
})
const fallbackReason = computed(() => {
  if (failure.value) return failure.value
  const r = result.value
  if (!r) return null
  if (r.outcome === 'answer' && r.evidenceHash !== props.comparison.evidenceHash) return 'The data changed while the AI was answering. Reload the page.'
  return r.message
})

const facts = computed(() => new Map((pack.value?.facts ?? []).map(f => [f.id, f])))
const abs = (v: string) => v.replace(/^-/, '')
const lines = computed(() => [...(pack.value?.lines ?? [])].sort((a, b) => Number(abs(b.contribution)) - Number(abs(a.contribution)) || a.line.localeCompare(b.line)))
const lineFacts = (l: EvidenceLine) => l.fact_ids.map(id => facts.value.get(id)!).filter(Boolean)
const aiItem = (id: string) => answer.value?.items.find(i => i.fact_id === id) ?? null
const isUnexplained = (id: string) => answer.value?.unexplained_fact_ids.includes(id) ?? false
const unexplainedLines = computed(() => lines.value.filter(l => !l.explained))
const aiWarnings = computed(() => {
  const given = new Map((result.value?.warnings ?? []).map(w => [w.id, w]))
  return (answer.value?.warnings ?? []).map((text) => {
    const m = /^\s*(W\d+)\s*:\s*([\s\S]*)$/.exec(text)
    return { id: m?.[1] ?? '', text: m?.[2] ?? text, original: m ? given.get(m[1]!) ?? null : null }
  })
})

/** Who / what a fact is about, from the evidence (code). */
function factWho(f: Fact): string {
  if (isSupplierFact(f)) return f.supplier_name
  return f.kind === 'fx' ? `Exchange rate ${f.currency}` : 'BOM quantity'
}
function factChange(f: Fact): string {
  if (isSupplierFact(f)) {
    if (f.kind === 'supplier_price_change') return `${f.currency} ${formatPrice(f.old_price)} → ${formatPrice(f.new_price)} per ${f.per}`
    return f.kind === 'supplier_added' ? `added at ${f.currency} ${formatPrice(f.new_price)}` : `removed (was ${f.currency} ${formatPrice(f.old_price)})`
  }
  return f.kind === 'fx' ? `${f.old_rate} → ${f.new_rate} MYR` : `${f.old_qty} → ${f.new_qty}`
}
const tone = (v: string) => (v.startsWith('-') ? 'text-success' : Number(v) === 0 ? '' : 'text-error')
const qualityColor = { ok: 'success', blank: 'error', vague: 'warning', doubtful: 'warning' } as const
const stageDone = (s: ExplainStage) => stages.value.includes(s)
const visibleStages = computed(() => EXPLAIN_STAGES.filter(s => s !== 'Done' && s !== 'Fallback'))
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="font-semibold">
          AI explanation
        </h2>
        <UBadge v-if="answer" color="success" variant="subtle" icon="i-lucide-shield-check">
          AI-written, checked against the data
        </UBadge>
        <UBadge v-else-if="!running && (result || failure)" color="warning" variant="subtle" icon="i-lucide-triangle-alert">
          AI unavailable, showing the facts only
        </UBadge>
        <UButton v-if="hasChanges && !running && (result || failure)" class="ml-auto" size="xs" color="neutral" variant="outline" icon="i-lucide-refresh-cw" @click="run(true)">
          Ask the AI again
        </UButton>
      </div>
    </template>

    <p v-if="!hasChanges" class="text-sm text-muted">
      Nothing changed in this comparison, so there is nothing to explain.
    </p>

    <!-- Progress (server-sent events) -->
    <ol v-else-if="running" class="space-y-1 text-sm" role="status" aria-live="polite" aria-label="Progress">
      <li v-for="s in visibleStages" :key="s" class="flex items-center gap-2" :class="stageDone(s) ? '' : 'text-muted'">
        <UIcon :name="stageDone(s) ? (stages.at(-1) === s ? 'i-lucide-loader-circle' : 'i-lucide-check') : 'i-lucide-circle'" :class="stages.at(-1) === s ? 'animate-spin' : ''" aria-hidden="true" />
        {{ s }}
      </li>
    </ol>

    <!-- A verified AI answer, built from the AI's words + the evidence pack's numbers and sources -->
    <div v-else-if="answer" class="space-y-5 text-sm">
      <p class="text-base leading-relaxed">
        {{ answer.summary }}
      </p>

      <section v-if="answer.themes.length" aria-label="Themes">
        <h3 class="mb-2 font-medium">
          Themes
        </h3>
        <ul class="grid gap-2 md:grid-cols-2">
          <li v-for="t in answer.themes" :key="t.theme" class="rounded border border-default p-3">
            <p class="font-medium">
              {{ t.theme }}
            </p>
            <p class="mt-1">
              {{ t.explanation }}
            </p>
            <p class="mt-2 flex flex-wrap gap-1">
              <UBadge v-for="id in t.fact_ids" :key="id" color="neutral" variant="outline" size="sm" class="font-mono">
                {{ id }} {{ facts.get(id)?.item }} {{ facts.get(id) ? factWho(facts.get(id)!) : '' }}
              </UBadge>
            </p>
          </li>
        </ul>
      </section>

      <section aria-label="Item by item">
        <h3 class="mb-2 font-medium">
          Item by item
        </h3>
        <ul class="space-y-3">
          <li v-for="l in lines" :key="l.line" class="rounded border border-default">
            <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 bg-elevated px-3 py-2">
              <span class="font-medium"><span class="font-mono">{{ l.item }}</span> {{ l.item_description }}</span>
              <span class="ml-auto tabular-nums text-xs text-muted">unit cost {{ signed(l.delta, 5) }}</span>
              <span class="font-semibold tabular-nums" :class="tone(l.contribution)">{{ signed(l.contribution, 4) }} MYR</span>
              <span class="tabular-nums text-xs">share {{ sharePct(l.share) }}</span>
            </div>
            <ul class="divide-y divide-default">
              <li v-for="f in lineFacts(l)" :key="f.id" class="space-y-1 px-3 py-2">
                <div class="flex flex-wrap items-baseline gap-x-2">
                  <UBadge color="neutral" variant="outline" size="sm" class="font-mono">
                    {{ f.id }}
                  </UBadge>
                  <span class="font-medium">{{ factWho(f) }}</span>
                  <span class="tabular-nums text-muted">{{ factChange(f) }}</span>
                  <span class="ml-auto font-semibold tabular-nums" :class="tone(f.myr_effect)">{{ signed(f.myr_effect, 4) }} MYR</span>
                </div>
                <div class="flex flex-wrap items-start gap-2">
                  <blockquote v-if="aiItem(f.id)?.quote" class="border-l-2 border-default pl-2 italic">
                    “{{ aiItem(f.id)!.quote }}”
                  </blockquote>
                  <UBadge v-if="isSupplierFact(f)" :color="qualityColor[f.reason_quality]" :variant="f.reason_quality === 'ok' ? 'subtle' : 'solid'" size="sm">
                    {{ REASON_QUALITY_LABELS[f.reason_quality] }}
                  </UBadge>
                  <UBadge v-else color="neutral" variant="subtle" size="sm">
                    Computed
                  </UBadge>
                  <UBadge v-if="isUnexplained(f.id)" color="error" variant="outline" size="sm">
                    Unexplained
                  </UBadge>
                </div>
                <p v-if="aiItem(f.id)" class="flex gap-1">
                  <UIcon name="i-lucide-sparkles" class="mt-0.5 shrink-0 text-muted" aria-label="AI comment" />
                  <span>{{ aiItem(f.id)!.comment }}</span>
                </p>
                <p class="break-words text-xs text-muted">
                  Source: {{ factSourceText(f.source, true) }}
                </p>
              </li>
            </ul>
          </li>
        </ul>
      </section>

      <section v-if="aiWarnings.length" aria-label="Data warnings in the AI's words">
        <h3 class="mb-2 font-medium">
          Data warnings
        </h3>
        <ul class="space-y-2">
          <li v-for="w in aiWarnings" :key="w.id" class="flex items-start gap-2">
            <UBadge :color="w.original?.severity === 'error' ? 'error' : w.original?.severity === 'warning' ? 'warning' : 'info'" variant="subtle" size="sm" class="font-mono shrink-0">
              {{ w.id }}
            </UBadge>
            <span>
              {{ w.text }}
              <span v-if="w.original" class="block text-xs text-muted">Data: {{ w.original.message }}</span>
            </span>
          </li>
        </ul>
      </section>

      <p class="text-xs text-muted">
        Model {{ result?.model }}, prompt {{ result?.promptVersion }}{{ result?.cached ? ', stored answer reused (no new AI call)' : '' }}.
        Numbers, quotes' origin and sources come from the data, not from the AI.
      </p>
    </div>

    <!-- Fallback: the facts without AI -->
    <div v-else-if="pack" class="space-y-4 text-sm">
      <UAlert color="warning" variant="subtle" :title="fallbackReason ?? 'The AI explanation is not available.'" description="The comparison above is complete. Below are the suppliers' reasons as recorded, grouped by item." />

      <section v-if="unexplainedLines.length" aria-label="Unexplained items">
        <h3 class="mb-1 font-medium">
          Items with no usable reason
        </h3>
        <ul class="list-inside list-disc">
          <li v-for="l in unexplainedLines" :key="l.line">
            <span class="font-mono">{{ l.item }}</span> {{ l.item_description }}:
            <span class="tabular-nums" :class="tone(l.contribution)">{{ signed(l.contribution, 4) }} MYR</span>
          </li>
        </ul>
      </section>

      <section aria-label="Reasons by item">
        <h3 class="mb-2 font-medium">
          Reasons by item
        </h3>
        <ul class="space-y-3">
          <li v-for="l in lines" :key="l.line" class="rounded border border-default">
            <div class="flex flex-wrap items-baseline gap-x-3 bg-elevated px-3 py-2">
              <span class="font-medium"><span class="font-mono">{{ l.item }}</span> {{ l.item_description }}</span>
              <span class="ml-auto font-semibold tabular-nums" :class="tone(l.contribution)">{{ signed(l.contribution, 4) }} MYR</span>
              <span class="tabular-nums text-xs">share {{ sharePct(l.share) }}</span>
            </div>
            <ul class="divide-y divide-default">
              <li v-for="f in lineFacts(l)" :key="f.id" class="space-y-1 px-3 py-2">
                <div class="flex flex-wrap items-baseline gap-x-2">
                  <span class="font-medium">{{ factWho(f) }}</span>
                  <span class="tabular-nums text-muted">{{ factChange(f) }}</span>
                  <span class="ml-auto tabular-nums" :class="tone(f.myr_effect)">{{ signed(f.myr_effect, 4) }} MYR</span>
                </div>
                <template v-if="isSupplierFact(f)">
                  <blockquote v-if="f.reason_text && f.reason_quality !== 'blank'" class="border-l-2 border-default pl-2 italic">
                    “{{ f.reason_text }}”
                  </blockquote>
                  <UBadge :color="qualityColor[f.reason_quality]" :variant="f.reason_quality === 'ok' ? 'subtle' : 'solid'" size="sm">
                    {{ REASON_QUALITY_LABELS[f.reason_quality] }}
                  </UBadge>
                </template>
                <p class="break-words text-xs text-muted">
                  Source: {{ factSourceText(f.source, true) }}
                </p>
              </li>
            </ul>
          </li>
        </ul>
      </section>
    </div>
  </UCard>
</template>
