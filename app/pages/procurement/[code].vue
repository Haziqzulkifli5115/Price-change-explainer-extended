<script setup lang="ts">
import type { ProductComparisonResponse } from '#shared/procurement-api'
import type { ComparisonKind } from '#shared/procurement'
import { formatDate } from '#shared/time'

definePageMeta({ roles: ['procurement', 'admin', 'item_manager'] })

const route = useRoute()
const router = useRouter()
const code = computed(() => String(route.params.code))

// The date and the what-if toggle live in the URL, so a view can be shared or reloaded.
const query = computed(() => ({
  ...(typeof route.query.date === 'string' && route.query.date ? { date: route.query.date } : {}),
  includePending: route.query.includePending === 'true' ? 'true' : 'false',
}))
const { data, status, error } = await useFetch<ProductComparisonResponse>(() => `/api/procurement/products/${code.value}/comparison`, { query })
useHead({ title: () => (data.value ? `${data.value.product.code} ${data.value.product.description ?? ''} cost change` : 'Product cost change') })

const dateInput = ref(typeof route.query.date === 'string' ? route.query.date : '')
watch(data, (d) => {
  if (d && !dateInput.value) dateInput.value = d.date
}, { immediate: true })
const includePending = computed({
  get: () => route.query.includePending === 'true',
  set: v => router.replace({ query: { ...route.query, includePending: v ? 'true' : undefined } }),
})
function applyDate() {
  router.replace({ query: { ...route.query, date: dateInput.value || undefined } })
}
function resetDate() {
  dateInput.value = data.value?.today ?? ''
  router.replace({ query: { ...route.query, date: undefined } })
}

const headline = computed(() => {
  const p = data.value?.comparisons.fy2025_to_current.evidence?.comparison
  if (!p) return null
  return `Material cost ${signed(p.total_change)} MYR (${signed(p.percent_change)}%) since FY2025`
})
const tab = ref<ComparisonKind>('fy2025_to_current')
const tabs = computed(() => [
  { label: 'Since FY2025', value: 'fy2025_to_current', slot: 'fy2025_to_current' as const },
  { label: 'New submissions', value: 'current_to_submissions', slot: 'current_to_submissions' as const },
])
function csvUrl(kind: ComparisonKind) {
  const q = new URLSearchParams({ comparison: kind, includePending: query.value.includePending })
  if (query.value.date) q.set('date', query.value.date)
  return `/api/procurement/products/${code.value}/comparison.csv?${q}`
}
const severityColor = { error: 'error', warning: 'warning', info: 'info' } as const
const warningCounts = computed(() => {
  const w = data.value?.warnings ?? []
  return { error: w.filter(x => x.severity === 'error').length, warning: w.filter(x => x.severity === 'warning').length, info: w.filter(x => x.severity === 'info').length }
})
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-6">
    <UButton to="/procurement" color="neutral" variant="link" icon="i-lucide-arrow-left" class="px-0">
      All products
    </UButton>

    <p v-if="status === 'pending' && !data" class="text-muted" role="status">
      Loading…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="This product could not be loaded" :description="apiErrorMessage(error)" role="alert" />
    <template v-else-if="data">
      <div>
        <h1 id="page-title" class="text-xl font-semibold">
          <span class="font-mono">{{ data.product.code }}</span> {{ data.product.description }}
        </h1>
        <p v-if="headline" class="mt-1 text-lg font-medium" :class="data.comparisons.fy2025_to_current.evidence?.comparison.total_change.startsWith('-') ? 'text-success' : 'text-error'">
          {{ headline }}
        </p>
      </div>

      <!-- Three costings -->
      <div class="grid gap-4 md:grid-cols-3">
        <ProcurementCostCard :costing="data.costings.fy2025" />
        <ProcurementCostCard :costing="data.costings.current" />
        <ProcurementCostCard :costing="data.costings.submissions">
          <form class="space-y-2 border-t border-default pt-2" aria-label="Costing date and what-if" @submit.prevent="applyDate">
            <UFormField label="Costing date" name="date" :help="`Default: today in Malaysia (${formatDate(data.today)})`">
              <div class="flex gap-2">
                <UInput v-model="dateInput" type="date" class="w-full" />
                <UButton type="submit" size="sm">
                  Apply
                </UButton>
              </div>
            </UFormField>
            <UButton v-if="route.query.date" size="xs" color="neutral" variant="link" class="px-0" @click="resetDate">
              Back to today
            </UButton>
            <USwitch v-model="includePending" label="What-if: include pending submissions" description="Not approved. Only for comparison." />
          </form>
          <div v-if="data.costings.submissions.submissionsUsed.length" class="text-xs">
            <p class="font-medium">
              Submitted prices used:
            </p>
            <ul class="mt-1 space-y-1">
              <li v-for="s in data.costings.submissions.submissionsUsed" :key="s.id" class="flex flex-wrap items-center gap-1">
                <span class="font-mono">{{ s.item }}</span> {{ s.supplierName }}
                <UBadge v-if="s.status === 'pending'" color="warning" variant="solid" size="sm">Not approved</UBadge>
                <UBadge v-else color="success" variant="subtle" size="sm">Approved</UBadge>
              </li>
            </ul>
          </div>
          <p v-else class="text-xs text-muted">
            No submitted price is in force on this date; this is SAP's price.
          </p>
        </ProcurementCostCard>
      </div>

      <!-- Data warnings: nothing is hidden -->
      <UCard>
        <template #header>
          <h2 class="flex flex-wrap items-center gap-2 font-semibold">
            Data warnings
            <UBadge v-if="warningCounts.error" color="error" variant="solid">{{ warningCounts.error }} errors</UBadge>
            <UBadge v-if="warningCounts.warning" color="warning" variant="subtle">{{ warningCounts.warning }} warnings</UBadge>
            <UBadge v-if="warningCounts.info" color="info" variant="subtle">{{ warningCounts.info }} notes</UBadge>
          </h2>
        </template>
        <p v-if="!data.warnings.length" class="text-sm text-muted">
          No warnings for this product.
        </p>
        <ul v-else class="max-h-96 space-y-2 overflow-y-auto text-sm">
          <li v-for="(w, i) in data.warnings" :key="i" class="flex items-start gap-2">
            <UBadge :color="severityColor[w.severity]" :variant="w.severity === 'error' ? 'solid' : 'subtle'" class="shrink-0">
              {{ w.severity }}
            </UBadge>
            <span>
              {{ w.message }}
              <span v-if="w.source" class="block text-xs text-muted">Source: {{ w.source }}</span>
            </span>
          </li>
        </ul>
      </UCard>

      <!-- Items that changed -->
      <section aria-labelledby="changed-title" class="space-y-3">
        <h2 id="changed-title" class="text-lg font-semibold">
          Items that changed
        </h2>
        <UTabs v-model="tab" :items="tabs" :unmount-on-hide="false" class="w-full">
          <template #fy2025_to_current>
            <ProcurementChangedItems :comparison="data.comparisons.fy2025_to_current" :csv-url="csvUrl('fy2025_to_current')" />
          </template>
          <template #current_to_submissions>
            <ProcurementChangedItems :comparison="data.comparisons.current_to_submissions" :csv-url="csvUrl('current_to_submissions')" />
          </template>
        </UTabs>
      </section>

      <!-- AI explanation of the selected comparison: loads after the comparison above (client only).
           Re-created when the comparison's evidence changes (tab, date, what-if). -->
      <ClientOnly>
        <ProcurementAiExplanation
          :key="`${tab}|${data.comparisons[tab].evidenceHash}|${query.date ?? ''}|${query.includePending}`"
          :code="data.product.code"
          :comparison="data.comparisons[tab]"
          :date="query.date"
          :include-pending="query.includePending === 'true'"
        />
      </ClientOnly>
      <p class="break-all font-mono text-xs text-muted">
        Evidence: {{ data.comparisons[tab].evidenceHash ?? '—' }}
      </p>
    </template>
  </section>
</template>
