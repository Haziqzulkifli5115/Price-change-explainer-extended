<script setup lang="ts">
import { formatPrice } from '#shared/pricing'
import { formatDate } from '#shared/time'
import type { SupplierItemsResponse } from '#shared/supplier-api'

definePageMeta({ roles: ['supplier'] })
useHead({ title: 'My items' })

const { data, status, error, refresh } = await useFetch<SupplierItemsResponse>('/api/supplier/items')
const items = computed(() => data.value?.items ?? [])
const SOURCE = { sap_condition: 'SAP', submission: 'Approved submission' } as const
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-6">
    <div class="flex flex-wrap items-center gap-3">
      <div>
        <h1 id="page-title" class="text-xl font-semibold">
          My items
        </h1>
        <p class="text-sm text-muted">
          The items you supply, with the price in force today<span v-if="data"> ({{ formatDate(data.today) }}, Malaysia time)</span>.
        </p>
      </div>
      <UButton class="ml-auto" to="/supplier/submissions" color="neutral" variant="outline" icon="i-lucide-history">
        My submissions
      </UButton>
    </div>

    <p v-if="status === 'pending'" class="text-muted" role="status">
      Loading your items…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="Your items could not be loaded" :description="apiErrorMessage(error)" role="alert">
      <template #actions>
        <UButton size="sm" color="neutral" variant="outline" @click="() => refresh()">
          Try again
        </UButton>
      </template>
    </UAlert>
    <p v-else-if="items.length === 0" class="text-muted">
      No items are linked to your supplier number yet. Please contact the purchasing team.
    </p>
    <div v-else class="overflow-x-auto rounded border border-default">
      <table class="w-full text-left text-sm">
        <caption class="sr-only">
          Items you supply, with the latest price and an action to submit a new price
        </caption>
        <thead class="bg-elevated">
          <tr>
            <th scope="col" class="px-3 py-2">
              Item code
            </th>
            <th scope="col" class="px-3 py-2">
              Description
            </th>
            <th scope="col" class="px-3 py-2 text-right">
              Latest price
            </th>
            <th scope="col" class="px-3 py-2">
              Currency
            </th>
            <th scope="col" class="px-3 py-2 text-right">
              Per
            </th>
            <th scope="col" class="px-3 py-2">
              Valid since
            </th>
            <th scope="col" class="px-3 py-2">
              <span class="sr-only">Action</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="i in items" :key="i.item" class="border-t border-default">
            <td class="px-3 py-2 font-mono">
              {{ i.item }}
            </td>
            <td class="px-3 py-2">
              {{ i.description ?? '—' }}
            </td>
            <td class="px-3 py-2 text-right tabular-nums">
              {{ i.latest ? formatPrice(i.latest.price) : '—' }}
            </td>
            <td class="px-3 py-2">
              {{ i.latest?.currency ?? '—' }}
            </td>
            <td class="px-3 py-2 text-right tabular-nums">
              {{ i.latest?.priceUnit ?? i.sapPriceUnit ?? '—' }}
            </td>
            <td class="px-3 py-2">
              <template v-if="i.latest">
                {{ formatDate(i.latest.validSince) }}
                <span class="block text-xs text-muted">{{ SOURCE[i.latest.source] }}</span>
              </template>
              <span v-else class="text-muted">No current price</span>
            </td>
            <td class="px-3 py-2 text-right">
              <UButton size="xs" :to="{ path: '/supplier/submit', query: { item: i.item } }" :aria-label="`Submit new price for item ${i.item}`">
                Submit new price
              </UButton>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
