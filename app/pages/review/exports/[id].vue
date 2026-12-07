<script setup lang="ts">
import { formatPrice } from '#shared/pricing'
import { STAGE_COLORS, STAGE_LABELS, type Stage } from '#shared/review'
import type { ExportBatchDetail } from '#shared/review-api'
import { formatDate, formatMalaysiaDateTime } from '#shared/time'

definePageMeta({ roles: ['item_manager'] })

const route = useRoute()
const { data, status, error } = await useFetch<ExportBatchDetail>(() => `/api/review/exports/${route.params.id}/details`)
useHead({ title: () => (data.value ? `SAP batch ${data.value.fileName}` : 'SAP batch') })
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-6">
    <UButton to="/review/exports" color="neutral" variant="link" icon="i-lucide-arrow-left" class="px-0">
      All batches
    </UButton>
    <p v-if="status === 'pending'" class="text-muted" role="status">
      Loading…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="This batch could not be loaded" :description="apiErrorMessage(error)" role="alert" />
    <template v-else-if="data">
      <div>
        <h1 id="page-title" class="text-xl font-semibold">
          SAP batch: {{ data.rowCount }} {{ data.rowCount === 1 ? 'price' : 'prices' }}
        </h1>
        <p class="text-sm text-muted">
          Created {{ formatMalaysiaDateTime(data.createdAt) }} by {{ data.createdByName }} ·
          <span class="break-all font-mono">{{ data.fileName }}</span>
        </p>
        <p class="break-all font-mono text-xs text-muted">
          SHA-256 {{ data.fileSha256 }}
        </p>
      </div>

      <UCard>
        <template #header>
          <h2 class="font-semibold">
            Checklist
          </h2>
        </template>
        <ol class="list-decimal space-y-2 pl-5 text-sm">
          <li>
            Download the file.
            <UButton size="xs" class="ml-2" icon="i-lucide-download" :href="`/api/review/exports/${data.id}`" :download="data.fileName" external>
              Download {{ data.fileName }}
            </UButton>
          </li>
          <li>Enter each line in SAP: <strong>ME11</strong> for a new info record, <strong>ME12</strong> to change one. Condition type PB00, plant 1000, the net price, currency, per and unit as in the file, valid from the date in the file to 31.12.9999.</li>
          <li>Run the import again (<code>npm run import</code>) once the SAP export files are refreshed.</li>
          <li>Each line is then confirmed automatically. A line that SAP shows with a different price, or still does not show 7 days after this batch, appears below and on <NuxtLink to="/review/issues" class="text-primary underline">Import issues</NuxtLink>.</li>
        </ol>
      </UCard>

      <p class="flex flex-wrap gap-1 text-sm" aria-live="polite">
        <UBadge color="primary" variant="subtle">
          {{ data.confirmed }} confirmed in SAP
        </UBadge>
        <UBadge color="neutral" variant="subtle">
          {{ data.waiting }} waiting
        </UBadge>
        <UBadge :color="data.mismatch ? 'error' : 'neutral'" :variant="data.mismatch ? 'solid' : 'subtle'">
          {{ data.mismatch }} not updated in SAP
        </UBadge>
        <span class="text-muted">
          {{ data.latestImportRun ? `Last import #${data.latestImportRun.id}, ${formatMalaysiaDateTime(data.latestImportRun.finishedAt)}` : 'No import has run yet.' }}
        </span>
      </p>

      <div class="overflow-x-auto rounded border border-default">
        <table class="w-full text-left text-sm">
          <caption class="sr-only">
            Lines in this batch and their state in SAP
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
                Price
              </th>
              <th scope="col" class="px-3 py-2">
                Valid from
              </th>
              <th scope="col" class="px-3 py-2">
                State
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="l in data.lines" :key="l.submissionId" class="border-t border-default align-top">
              <td class="px-3 py-2">
                {{ l.supplierName ?? l.supplierLifnr }}
                <span class="block font-mono text-xs text-muted">{{ l.supplierLifnr }}</span>
              </td>
              <td class="px-3 py-2">
                <NuxtLink :to="`/review/${l.submissionId}`" class="font-mono text-primary underline">{{ l.item }}</NuxtLink>
                <span v-if="l.description" class="block text-xs text-muted">{{ l.description }}</span>
              </td>
              <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                {{ l.currency }} {{ formatPrice(l.price) }} / {{ l.priceUnit }}
              </td>
              <td class="whitespace-nowrap px-3 py-2">
                {{ formatDate(l.effectiveDate) }}
              </td>
              <td class="px-3 py-2">
                <UBadge :color="l.issue ? 'error' : STAGE_COLORS[l.stage as Stage]" variant="subtle">
                  {{ l.issue ? 'Not updated in SAP' : STAGE_LABELS[l.stage as Stage] }}
                </UBadge>
                <p v-if="l.issue" class="mt-1 max-w-md break-words text-xs">
                  {{ l.issue }}
                </p>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>
