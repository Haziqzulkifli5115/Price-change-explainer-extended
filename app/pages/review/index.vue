<script setup lang="ts">
import { FLAG_LABELS, formatChange, formatPrice } from '#shared/pricing'
import type { QueueResponse } from '#shared/review-api'
import { formatDate } from '#shared/time'

definePageMeta({ roles: ['item_manager'] })
useHead({ title: 'Approval queue' })

const { data, status, error, refresh } = await useFetch<QueueResponse>('/api/review/queue')
const rows = computed(() => data.value?.rows ?? [])
const flaggedCount = computed(() => rows.value.filter(r => r.flags.length).length)
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-6">
    <div>
      <h1 id="page-title" class="text-xl font-semibold">
        Approval queue
      </h1>
      <p class="text-sm text-muted">
        Prices waiting for your decision: flagged ones first, then the oldest. Dates are Malaysia time.
      </p>
    </div>

    <p v-if="status === 'pending'" class="text-muted" role="status">
      Loading the queue…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="The queue could not be loaded" :description="apiErrorMessage(error)" role="alert">
      <template #actions>
        <UButton size="sm" color="neutral" variant="outline" @click="() => refresh()">
          Try again
        </UButton>
      </template>
    </UAlert>
    <p v-else-if="rows.length === 0" class="text-muted">
      Nothing to review: there are no pending prices.
    </p>
    <template v-else>
      <p class="text-sm" aria-live="polite">
        {{ rows.length }} pending, {{ flaggedCount }} flagged.
      </p>
      <div class="overflow-x-auto rounded border border-default">
        <table class="w-full text-left text-sm">
          <caption class="sr-only">
            Pending price submissions: supplier, item, old and new price, change, effective date, flags and age
          </caption>
          <thead class="bg-elevated">
            <tr>
              <th scope="col" class="px-3 py-2">
                Supplier
              </th>
              <th scope="col" class="px-3 py-2">
                Item
              </th>
              <th scope="col" class="px-3 py-2 text-right">
                Old → new price
              </th>
              <th scope="col" class="px-3 py-2 text-right">
                Change
              </th>
              <th scope="col" class="px-3 py-2">
                Effective
              </th>
              <th scope="col" class="px-3 py-2">
                Flags
              </th>
              <th scope="col" class="px-3 py-2">
                Age
              </th>
              <th scope="col" class="px-3 py-2">
                <span class="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id" class="border-t border-default align-top">
              <td class="px-3 py-2">
                {{ r.supplierName ?? r.supplierLifnr }}
                <span class="block font-mono text-xs text-muted">{{ r.supplierLifnr }}</span>
              </td>
              <td class="px-3 py-2">
                <span class="font-mono">{{ r.item }}</span>
                <span v-if="r.description" class="block text-xs text-muted">{{ r.description }}</span>
              </td>
              <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                <span v-if="r.previous" class="text-muted">{{ r.previous.currency }} {{ formatPrice(r.previous.price) }} / {{ r.previous.priceUnit }}</span>
                <span v-else class="text-muted">none</span>
                <span aria-hidden="true"> → </span><span class="sr-only"> to </span>
                <span class="font-medium">{{ r.currency }} {{ formatPrice(r.price) }} / {{ r.priceUnit }}</span>
              </td>
              <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums" :class="r.flags.includes('large_change') ? 'font-semibold text-warning' : ''">
                {{ formatChange(r.changePct) }}
              </td>
              <td class="whitespace-nowrap px-3 py-2">
                {{ formatDate(r.effectiveDate) }}
              </td>
              <td class="px-3 py-2">
                <span v-if="r.flags.length" class="flex flex-wrap gap-1">
                  <UBadge v-for="f in r.flags" :key="f" size="sm" color="warning" variant="subtle">{{ FLAG_LABELS[f] }}</UBadge>
                </span>
                <span v-else class="text-muted">—</span>
              </td>
              <td class="whitespace-nowrap px-3 py-2">
                {{ formatAge(r.submittedAt, data!.now) }}
              </td>
              <td class="px-3 py-2 text-right">
                <UButton size="xs" :to="`/review/${r.id}`" :aria-label="`Review item ${r.item} from ${r.supplierName ?? r.supplierLifnr}`">
                  Review
                </UButton>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>
