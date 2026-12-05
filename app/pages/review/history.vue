<script setup lang="ts">
import { FLAG_LABELS, formatChange, formatPrice } from '#shared/pricing'
import { STAGE_COLORS, STAGE_LABELS } from '#shared/review'
import type { DecidedRow } from '#shared/review-api'
import { formatDate, formatMalaysiaDateTime } from '#shared/time'

definePageMeta({ roles: ['item_manager'] })
useHead({ title: 'Decided prices' })

const filter = reactive({ status: '', supplier: '', item: '', from: '', to: '' })
const applied = ref({ ...filter })
const { data, status, error, refresh } = await useFetch<DecidedRow[]>('/api/review/decided', { query: applied, default: () => [] })
const statusItems = [{ label: 'Approved and rejected', value: '' }, { label: 'Approved', value: 'approved' }, { label: 'Rejected', value: 'rejected' }]
const apply = () => {
  applied.value = { ...filter }
}
const clear = () => {
  Object.assign(filter, { status: '', supplier: '', item: '', from: '', to: '' })
  apply()
}
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-6">
    <div>
      <h1 id="page-title" class="text-xl font-semibold">
        Decided prices
      </h1>
      <p class="text-sm text-muted">
        Approved and rejected submissions, newest decision first. Dates are Malaysia time.
      </p>
    </div>

    <form class="grid gap-3 rounded border border-default p-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="Filter decided prices" @submit.prevent="apply">
      <UFormField label="Decision" name="status">
        <USelect v-model="filter.status" :items="statusItems" class="w-full" />
      </UFormField>
      <UFormField label="Supplier (vendor no.)" name="supplier">
        <UInput v-model="filter.supplier" placeholder="0000100001" class="w-full" />
      </UFormField>
      <UFormField label="Item" name="item">
        <UInput v-model="filter.item" placeholder="100016" class="w-full" />
      </UFormField>
      <UFormField label="Decided from" name="from">
        <UInput v-model="filter.from" type="date" class="w-full" />
      </UFormField>
      <UFormField label="Decided to" name="to">
        <UInput v-model="filter.to" type="date" class="w-full" />
      </UFormField>
      <div class="flex items-end gap-2">
        <UButton type="submit">
          Filter
        </UButton>
        <UButton color="neutral" variant="ghost" @click="clear">
          Clear
        </UButton>
      </div>
    </form>

    <p v-if="status === 'pending'" class="text-muted" role="status">
      Loading…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="The decisions could not be loaded" :description="apiErrorMessage(error)" role="alert">
      <template #actions>
        <UButton size="sm" color="neutral" variant="outline" @click="() => refresh()">
          Try again
        </UButton>
      </template>
    </UAlert>
    <p v-else-if="data.length === 0" class="text-muted">
      No decided prices match.
    </p>
    <div v-else class="overflow-x-auto rounded border border-default">
      <table class="w-full text-left text-sm">
        <caption class="sr-only">
          Decided price submissions
        </caption>
        <thead class="bg-elevated">
          <tr>
            <th scope="col" class="px-3 py-2">
              Stage
            </th>
            <th scope="col" class="px-3 py-2">
              Decided
            </th>
            <th scope="col" class="px-3 py-2">
              Supplier
            </th>
            <th scope="col" class="px-3 py-2">
              Item
            </th>
            <th scope="col" class="px-3 py-2 text-right">
              Price
            </th>
            <th scope="col" class="px-3 py-2">
              Effective
            </th>
            <th scope="col" class="px-3 py-2">
              Note / reason
            </th>
            <th scope="col" class="px-3 py-2">
              <span class="sr-only">Action</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in data" :key="r.id" class="border-t border-default align-top">
            <td class="px-3 py-2">
              <UBadge :color="STAGE_COLORS[r.stage]" variant="subtle">
                {{ STAGE_LABELS[r.stage] }}
              </UBadge>
              <span v-if="r.effect" class="mt-1 block text-xs">{{ r.effect }}</span>
            </td>
            <td class="whitespace-nowrap px-3 py-2">
              {{ formatMalaysiaDateTime(r.reviewedAt) }}
              <span class="block text-xs text-muted">{{ r.reviewedByName }}</span>
            </td>
            <td class="px-3 py-2">
              {{ r.supplierName ?? r.supplierLifnr }}
            </td>
            <td class="px-3 py-2">
              <span class="font-mono">{{ r.item }}</span>
              <span v-if="r.description" class="block text-xs text-muted">{{ r.description }}</span>
            </td>
            <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">
              {{ r.currency }} {{ formatPrice(r.price) }} / {{ r.priceUnit }}
              <span class="block text-xs text-muted">change {{ formatChange(r.approvedChangePct ?? r.changePct) }}</span>
              <span v-if="(r.approvedFlags ?? r.flags).length" class="mt-1 flex flex-wrap justify-end gap-1">
                <UBadge v-for="f in r.approvedFlags ?? r.flags" :key="f" size="sm" color="warning" variant="outline">{{ FLAG_LABELS[f] }}</UBadge>
              </span>
            </td>
            <td class="whitespace-nowrap px-3 py-2">
              {{ formatDate(r.effectiveDate) }}
            </td>
            <td class="max-w-xs break-words px-3 py-2">
              {{ r.reviewReason ?? r.decisionNote ?? '—' }}
            </td>
            <td class="px-3 py-2 text-right">
              <UButton size="xs" color="neutral" variant="outline" :to="`/review/${r.id}`" :aria-label="`Open item ${r.item} decided ${formatMalaysiaDateTime(r.reviewedAt)}`">
                Open
              </UButton>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
