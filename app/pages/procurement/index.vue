<script setup lang="ts">
import type { ProductsResponse } from '#shared/procurement-api'

definePageMeta({ roles: ['procurement', 'admin', 'item_manager'] })
useHead({ title: 'Product cost changes' })

const { data, status, error } = await useFetch<ProductsResponse>('/api/procurement/products')
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-4">
    <div>
      <h1 id="page-title" class="text-xl font-semibold">
        Product cost changes
      </h1>
      <p class="max-w-2xl text-sm text-muted">
        Material cost of each product in FY2025 and in SAP today, largest change first. Open a product to see which items changed and why.
      </p>
    </div>

    <p v-if="status === 'pending'" class="text-muted" role="status">
      Loading…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="The products could not be loaded" :description="apiErrorMessage(error)" role="alert" />
    <p v-else-if="!data?.products.length" class="text-muted">
      No products. Run the import first.
    </p>
    <template v-else>
      <!-- Phone: one card per product -->
      <ul class="space-y-2 sm:hidden" aria-label="Products">
        <li v-for="p in data.products" :key="p.code">
          <NuxtLink :to="`/procurement/${p.code}`" class="block rounded border border-default p-3 hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary">
            <span class="flex items-baseline justify-between gap-2">
              <span class="font-medium"><span class="font-mono">{{ p.code }}</span> {{ p.description }}</span>
              <span class="font-semibold tabular-nums" :class="p.change?.startsWith('-') ? 'text-success' : 'text-error'">{{ signed(p.changePct) }}%</span>
            </span>
            <span class="mt-1 block text-sm tabular-nums text-muted">
              MYR {{ fixed(p.fy2025, 4) }} → {{ fixed(p.current, 4) }} ({{ signed(p.change, 4) }})
            </span>
            <UBadge v-if="!p.checksPassed" color="error" variant="solid" class="mt-1">Reproduction check failed</UBadge>
          </NuxtLink>
        </li>
      </ul>

      <!-- Tablet and desktop: a table -->
      <div class="hidden overflow-x-auto rounded border border-default sm:block">
        <table class="w-full text-left text-sm">
          <caption class="sr-only">
            Products with FY2025 and current material cost in MYR, sorted by percent change, largest first
          </caption>
          <thead class="bg-elevated">
            <tr>
              <th scope="col" class="px-3 py-2">
                Product
              </th>
              <th scope="col" class="px-3 py-2 text-right">
                FY2025 (MYR)
              </th>
              <th scope="col" class="px-3 py-2 text-right">
                Current SAP (MYR)
              </th>
              <th scope="col" class="px-3 py-2 text-right">
                Change (MYR)
              </th>
              <th scope="col" class="px-3 py-2 text-right" aria-sort="descending">
                Change %
              </th>
              <th scope="col" class="px-3 py-2">
                <span class="sr-only">Checks</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in data.products" :key="p.code" class="border-t border-default hover:bg-elevated/50">
              <th scope="row" class="px-3 py-2 font-normal">
                <NuxtLink :to="`/procurement/${p.code}`" class="text-primary underline">
                  <span class="font-mono">{{ p.code }}</span> {{ p.description }}
                </NuxtLink>
              </th>
              <td class="px-3 py-2 text-right tabular-nums">
                {{ fixed(p.fy2025, 4) }}
              </td>
              <td class="px-3 py-2 text-right tabular-nums">
                {{ fixed(p.current, 4) }}
              </td>
              <td class="px-3 py-2 text-right tabular-nums" :class="p.change?.startsWith('-') ? 'text-success' : 'text-error'">
                {{ signed(p.change, 4) }}
              </td>
              <td class="px-3 py-2 text-right font-semibold tabular-nums" :class="p.change?.startsWith('-') ? 'text-success' : 'text-error'">
                {{ signed(p.changePct) }}%
              </td>
              <td class="px-3 py-2">
                <UBadge v-if="!p.checksPassed" color="error" variant="solid">
                  Reproduction check failed
                </UBadge>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>
