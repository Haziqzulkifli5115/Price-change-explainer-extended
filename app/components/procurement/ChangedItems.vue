<script setup lang="ts">
// "Items that changed" for one comparison: lines sorted by contribution (largest effect first), up in
// red, down in green, each expandable to its facts. Unchanged lines are behind a toggle.
import type { ComparisonView } from '#shared/procurement-api'
import { formatDate } from '#shared/time'

const props = defineProps<{ comparison: ComparisonView, csvUrl: string }>()

const showUnchanged = ref(false)
const open = ref<Set<string>>(new Set())
function toggle(line: string) {
  const next = new Set(open.value)
  if (next.has(line)) next.delete(line)
  else next.add(line)
  open.value = next
}

const pack = computed(() => props.comparison.evidence)
const abs = (v: string) => v.replace(/^-/, '')
const lines = computed(() => [...(pack.value?.lines ?? [])].sort((a, b) => {
  const x = Number(abs(b.contribution)) - Number(abs(a.contribution)) // order only; amounts stay text
  return x || a.line.localeCompare(b.line)
}))
const factsOf = (line: string) => pack.value?.facts.filter(f => f.line === line) ?? []
const tone = (v: string) => (v.startsWith('-') ? 'text-success' : Number(v) === 0 ? '' : 'text-error')
const icon = (d: string) => (d === 'up' ? 'i-lucide-arrow-up' : d === 'down' ? 'i-lucide-arrow-down' : 'i-lucide-minus')
const id = (line: string) => `facts-${props.comparison.kind}-${line}`
</script>

<template>
  <div class="space-y-3">
    <UAlert v-if="comparison.error" color="error" variant="solid" title="This comparison could not be calculated" :description="comparison.error" role="alert" />
    <template v-else-if="pack">
      <div class="flex flex-wrap items-center gap-2 text-sm">
        <span>
          {{ pack.comparison.old.name }} ({{ formatDate(pack.comparison.old.costing_date) }}) → {{ pack.comparison.new.name }} ({{ formatDate(pack.comparison.new.costing_date) }}):
          <strong class="tabular-nums" :class="tone(pack.comparison.total_change)">{{ signed(pack.comparison.total_change, 4) }} MYR</strong>
          <span v-if="pack.comparison.percent_change" class="tabular-nums"> ({{ signed(pack.comparison.percent_change) }}%)</span>
        </span>
        <UBadge v-if="pack.comparison.includes_not_approved" color="warning" variant="solid">Includes prices not approved</UBadge>
        <UButton class="ml-auto" size="sm" color="neutral" variant="outline" icon="i-lucide-download" :href="csvUrl" external>
          Download as CSV
        </UButton>
      </div>
      <p class="text-xs text-muted tabular-nums">
        Split of the change: supplier prices {{ signed(pack.comparison.totals.price_effect, 4) }} · exchange rates {{ signed(pack.comparison.totals.fx_effect, 4) }}
        · supplier added/removed {{ signed(pack.comparison.totals.mix_effect, 4) }} · BOM quantity {{ signed(pack.comparison.totals.quantity_effect, 4) }}
        · SAP rounding {{ signed(pack.comparison.totals.rounding_effect, 6) }} MYR. These add up exactly to the total.
      </p>

      <p v-if="!lines.length" class="text-muted">
        No item changed.
      </p>
      <div v-else class="overflow-x-auto rounded border border-default">
        <table class="w-full text-left text-sm">
          <caption class="sr-only">
            Items whose cost changed, largest effect first. Expand a row for the supplier price changes and exchange-rate effect behind it.
          </caption>
          <thead class="bg-elevated">
            <tr>
              <th scope="col" class="px-3 py-2">
                Item
              </th>
              <th scope="col" class="hidden px-3 py-2 text-right md:table-cell">
                Unit cost (MYR)
              </th>
              <th scope="col" class="hidden px-3 py-2 text-right md:table-cell">
                Qty
              </th>
              <th scope="col" class="px-3 py-2 text-right">
                Contribution (MYR)
              </th>
              <th scope="col" class="hidden px-3 py-2 text-right sm:table-cell">
                Share
              </th>
              <th scope="col" class="px-3 py-2">
                <span class="sr-only">Details</span>
              </th>
            </tr>
          </thead>
          <tbody v-for="l in lines" :key="l.line" class="border-t border-default">
            <tr class="align-top">
              <th scope="row" class="px-3 py-2 font-normal">
                <span class="flex items-start gap-1">
                  <UIcon :name="icon(l.direction)" :class="tone(l.contribution)" class="mt-0.5 shrink-0" :aria-label="l.direction === 'up' ? 'up' : l.direction === 'down' ? 'down' : 'same'" />
                  <span>
                    <span class="font-mono">{{ l.item }}</span> {{ l.item_description }}
                    <UBadge v-if="!l.explained" color="error" variant="solid" class="ml-1">Unexplained</UBadge>
                  </span>
                </span>
              </th>
              <td class="hidden whitespace-nowrap px-3 py-2 text-right tabular-nums md:table-cell">
                {{ l.old_unit_cost ?? '—' }} → {{ l.new_unit_cost ?? '—' }}
                <span class="block text-xs" :class="tone(l.delta)">{{ signed(l.delta, 5) }}</span>
              </td>
              <td class="hidden px-3 py-2 text-right tabular-nums md:table-cell">
                {{ l.new_qty }}
              </td>
              <td class="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums" :class="tone(l.contribution)">
                {{ signed(l.contribution, 4) }}
              </td>
              <td class="hidden px-3 py-2 text-right tabular-nums sm:table-cell">
                {{ sharePct(l.share) }}
              </td>
              <td class="px-3 py-2 text-right">
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="open.has(l.line) ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
                  :aria-expanded="open.has(l.line)"
                  :aria-controls="id(l.line)"
                  :aria-label="`${open.has(l.line) ? 'Hide' : 'Show'} why item ${l.item} changed`"
                  @click="toggle(l.line)"
                />
              </td>
            </tr>
            <tr v-show="open.has(l.line)" :id="id(l.line)">
              <td colspan="6" class="bg-elevated/40 px-3 py-3">
                <ul class="space-y-2" :aria-label="`Why item ${l.item} changed`">
                  <ProcurementFactItem v-for="f in factsOf(l.line)" :key="f.id" :fact="f" />
                </ul>
                <p class="mt-2 text-xs text-muted tabular-nums">
                  Supplier prices {{ signed(l.price_effect, 4) }} · exchange rates {{ signed(l.fx_effect, 4) }} · supplier added/removed {{ signed(l.mix_effect, 4) }}
                  · BOM quantity {{ signed(l.quantity_effect, 4) }} · SAP rounding {{ signed(l.rounding_effect, 6) }} = {{ signed(l.contribution, 4) }} MYR
                </p>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="comparison.unchangedLines.length">
        <USwitch v-model="showUnchanged" :label="`Show ${comparison.unchangedLines.length} unchanged ${comparison.unchangedLines.length === 1 ? 'item' : 'items'}`" />
        <ul v-if="showUnchanged" class="mt-2 divide-y divide-default rounded border border-default text-sm">
          <li v-for="u in comparison.unchangedLines" :key="u.line" class="flex flex-wrap justify-between gap-2 px-3 py-2">
            <span><span class="font-mono">{{ u.item }}</span> {{ u.itemDescription }}</span>
            <span class="tabular-nums text-muted">{{ u.qty }} × {{ u.unitCost }} = {{ u.value }} MYR</span>
          </li>
        </ul>
      </div>
    </template>
  </div>
</template>
