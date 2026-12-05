<script setup lang="ts">
import type { ImportIssuesResponse } from '#shared/review-api'
import { formatDate, formatMalaysiaDateTime } from '#shared/time'

definePageMeta({ roles: ['item_manager'] })
useHead({ title: 'Import issues' })

const TYPE_LABELS: Record<string, string> = {
  sap_not_updated: 'SAP not updated',
  unknown_supplier: 'Unknown supplier',
  unknown_item: 'Unknown item',
  excel_sap_price_mismatch: 'Excel and SAP prices differ',
  excel_change_not_in_sap: 'Excel change not in SAP',
  pending_reply: 'No reply from supplier yet',
  unparseable_value: 'Unreadable value',
  remark_contradicts_change: 'Remark contradicts the change',
}
const SEVERITY_COLOR: Record<string, 'error' | 'warning' | 'neutral'> = { error: 'error', warning: 'warning', info: 'neutral' }

const type = ref('')
const { data, status, error, refresh } = await useFetch<ImportIssuesResponse>('/api/review/import-issues', { query: { type } })
const typeItems = computed(() => [
  { label: `All types (${Object.values(data.value?.counts ?? {}).reduce((a, b) => a + b, 0)})`, value: '' },
  ...Object.entries(data.value?.counts ?? {}).sort().map(([t, n]) => ({ label: `${TYPE_LABELS[t] ?? t} (${n})`, value: t })),
])
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-6">
    <div>
      <h1 id="page-title" class="text-xl font-semibold">
        Import issues
      </h1>
      <p class="max-w-3xl text-sm text-muted">
        What the latest import of the SAP exports and Excel price lists found: suppliers and items SAP does not know, Excel prices that disagree with SAP (SAP wins), and approved prices not yet updated in SAP.
      </p>
    </div>

    <p v-if="status === 'pending'" class="text-muted" role="status">
      Loading…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="The issues could not be loaded" :description="apiErrorMessage(error)" role="alert">
      <template #actions>
        <UButton size="sm" color="neutral" variant="outline" @click="() => refresh()">
          Try again
        </UButton>
      </template>
    </UAlert>
    <p v-else-if="!data?.run" class="text-muted">
      No import has run yet.
    </p>
    <template v-else>
      <div class="flex flex-wrap items-end gap-3">
        <p class="text-sm">
          Import #{{ data.run.id }}, {{ formatMalaysiaDateTime(data.run.finishedAt ?? data.run.startedAt) }} · SAP costing date {{ formatDate(data.run.costingDate) }}
        </p>
        <UFormField label="Type" name="type" class="ml-auto w-72">
          <USelect v-model="type" :items="typeItems" class="w-full" />
        </UFormField>
      </div>
      <p v-if="data.issues.length === 0" class="text-muted">
        No issues of this type.
      </p>
      <div v-else class="overflow-x-auto rounded border border-default">
        <table class="w-full text-left text-sm">
          <caption class="sr-only">
            Import issues with their source file, sheet and row
          </caption>
          <thead class="bg-elevated">
            <tr>
              <th scope="col" class="px-3 py-2">
                Type
              </th>
              <th scope="col" class="px-3 py-2">
                Item
              </th>
              <th scope="col" class="px-3 py-2">
                Supplier
              </th>
              <th scope="col" class="px-3 py-2">
                What was found
              </th>
              <th scope="col" class="px-3 py-2">
                Source
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="i in data.issues" :key="i.id" class="border-t border-default align-top">
              <td class="px-3 py-2">
                <UBadge :color="SEVERITY_COLOR[i.severity] ?? 'neutral'" variant="subtle">
                  {{ TYPE_LABELS[i.type] ?? i.type }}
                </UBadge>
              </td>
              <td class="px-3 py-2 font-mono">
                {{ i.item ?? '—' }}
              </td>
              <td class="px-3 py-2 break-words">
                {{ i.vendor ?? '—' }}
              </td>
              <td class="max-w-xl break-words px-3 py-2">
                {{ i.message }}
                <NuxtLink v-if="i.submissionId" :to="`/review/${i.submissionId}`" class="block text-primary underline">
                  Open the submission
                </NuxtLink>
              </td>
              <td class="px-3 py-2 text-xs text-muted break-all">
                <template v-if="i.sourceFile">
                  {{ i.sourceFile }}<template v-if="i.sourceSheet">
                    · sheet “{{ i.sourceSheet }}”
                  </template><template v-if="i.sourceRow">
                    · row {{ i.sourceRow }}
                  </template>
                </template>
                <template v-else>
                  —
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>
