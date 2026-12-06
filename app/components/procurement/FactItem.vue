<script setup lang="ts">
// One fact of the evidence pack: a supplier's price step with its original words and source, or a
// computed FX / BOM quantity effect. The supplier's words are shown as plain text in quotation marks.
import { factSourceText, isSupplierFact, type Fact } from '#shared/evidence'
import { FACT_FLAG_LABELS, REASON_QUALITY_LABELS } from '#shared/procurement'
import { formatPrice } from '#shared/pricing'
import { formatDate } from '#shared/time'

const props = defineProps<{ fact: Fact }>()
const s = computed(() => (isSupplierFact(props.fact) ? props.fact : null))
const c = computed(() => (isSupplierFact(props.fact) ? null : props.fact))
const qualityColor = { ok: 'success', blank: 'error', vague: 'warning', doubtful: 'warning' } as const
const effectClass = (v: string) => (v.startsWith('-') ? 'text-success' : 'text-error')
</script>

<template>
  <li class="rounded border border-default p-3 text-sm">
    <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <UBadge color="neutral" variant="outline" class="font-mono" :aria-label="`Fact ${fact.id}`">
        {{ fact.id }}
      </UBadge>
      <template v-if="s">
        <span class="font-medium">{{ s.supplier_name }}</span>
        <span v-if="s.kind === 'supplier_price_change'" class="tabular-nums">
          {{ s.currency }} {{ formatPrice(s.old_price) }} → {{ formatPrice(s.new_price) }} per {{ s.per }}
          <span v-if="s.effective_date" class="text-muted">from {{ formatDate(s.effective_date) }}</span>
        </span>
        <span v-else-if="s.kind === 'supplier_added'">added at {{ s.currency }} {{ formatPrice(s.new_price) }} per {{ s.per }}</span>
        <span v-else>no longer quotes (was {{ s.currency }} {{ formatPrice(s.old_price) }} per {{ s.old_per }})</span>
        <UBadge v-if="s.not_approved" color="warning" variant="solid">Not approved</UBadge>
      </template>
      <template v-else-if="c?.kind === 'fx'">
        <span class="font-medium">Exchange rate {{ c.currency }}</span>
        <span class="tabular-nums">{{ c.old_rate }} → {{ c.new_rate }} MYR</span>
        <UBadge color="neutral" variant="subtle">Computed</UBadge>
      </template>
      <template v-else-if="c">
        <span class="font-medium">BOM quantity</span>
        <span class="tabular-nums">{{ c.old_qty }} → {{ c.new_qty }}</span>
        <UBadge color="neutral" variant="subtle">Computed</UBadge>
      </template>
      <span class="ml-auto font-semibold tabular-nums" :class="effectClass(fact.myr_effect)">{{ signed(fact.myr_effect, 4) }} MYR</span>
    </div>

    <div v-if="s" class="mt-2 flex flex-wrap items-start gap-2">
      <blockquote v-if="s.reason_text !== null && s.reason_quality !== 'blank'" class="border-l-2 border-default pl-2 italic">
        “{{ s.reason_text }}”
      </blockquote>
      <UBadge :color="qualityColor[s.reason_quality]" :variant="s.reason_quality === 'ok' ? 'subtle' : 'solid'">
        {{ REASON_QUALITY_LABELS[s.reason_quality] }}
      </UBadge>
      <UBadge v-for="f in s.flags" :key="f" color="warning" variant="outline">
        {{ FACT_FLAG_LABELS[f] }}
      </UBadge>
    </div>
    <p class="mt-1 break-words text-xs text-muted">
      Source: {{ factSourceText(fact.source, true) }}
    </p>
  </li>
</template>
