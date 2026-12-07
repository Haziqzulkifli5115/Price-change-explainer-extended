<script setup lang="ts">
import type { ExportsResponse } from '#shared/review-api'
import { formatMalaysiaDateTime } from '#shared/time'

definePageMeta({ roles: ['item_manager'] })
useHead({ title: 'SAP exports' })

const toast = useToast()
const { data, status, error, refresh } = await useFetch<ExportsResponse>('/api/review/exports')
const confirmOpen = ref(false)
const creating = ref(false)
const createError = ref('')

async function create() {
  if (creating.value) return
  creating.value = true
  createError.value = ''
  try {
    const b = await $fetch<{ id: string, fileName: string, rowCount: number }>('/api/review/exports', { method: 'POST', body: {} })
    toast.add({ title: `Batch created: ${b.rowCount} ${b.rowCount === 1 ? 'price' : 'prices'}`, description: b.fileName, color: 'success' })
    confirmOpen.value = false
    await navigateTo(`/review/exports/${b.id}`)
  }
  catch (err) {
    createError.value = apiErrorMessage(err, 'The batch could not be created.')
    await refresh()
  }
  finally {
    creating.value = false
  }
}
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-6">
    <div class="flex flex-wrap items-start gap-3">
      <div>
        <h1 id="page-title" class="text-xl font-semibold">
          SAP exports
        </h1>
        <p class="max-w-2xl text-sm text-muted">
          This system cannot write to SAP. A batch is a file of approved prices to enter in SAP (ME11/ME12). After the next import, each line is checked against SAP automatically.
        </p>
      </div>
      <UButton class="ml-auto" icon="i-lucide-file-plus" :disabled="!data?.readyToExport" @click="confirmOpen = true">
        Create batch ({{ data?.readyToExport ?? 0 }} ready)
      </UButton>
    </div>

    <p v-if="status === 'pending'" class="text-muted" role="status">
      Loading…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="The batches could not be loaded" :description="apiErrorMessage(error)" role="alert" />
    <p v-else-if="!data?.batches.length" class="text-muted">
      No batches yet.
    </p>
    <div v-else class="overflow-x-auto rounded border border-default">
      <table class="w-full text-left text-sm">
        <caption class="sr-only">
          SAP export batches with how many lines are confirmed in SAP, waiting, or different in SAP
        </caption>
        <thead class="bg-elevated">
          <tr>
            <th scope="col" class="px-3 py-2">
              Created
            </th>
            <th scope="col" class="px-3 py-2">
              File
            </th>
            <th scope="col" class="px-3 py-2 text-right">
              Lines
            </th>
            <th scope="col" class="px-3 py-2">
              In SAP
            </th>
            <th scope="col" class="px-3 py-2">
              <span class="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="b in data.batches" :key="b.id" class="border-t border-default align-top">
            <td class="whitespace-nowrap px-3 py-2">
              {{ formatMalaysiaDateTime(b.createdAt) }}
              <span class="block text-xs text-muted">{{ b.createdByName }}</span>
            </td>
            <td class="px-3 py-2">
              <span class="break-all font-mono text-xs">{{ b.fileName }}</span>
              <span class="block break-all font-mono text-xs text-muted" :title="b.fileSha256">SHA-256 {{ b.fileSha256.slice(0, 16) }}…</span>
            </td>
            <td class="px-3 py-2 text-right tabular-nums">
              {{ b.rowCount }}
            </td>
            <td class="px-3 py-2">
              <span class="flex flex-wrap gap-1">
                <UBadge color="primary" variant="subtle">{{ b.confirmed }} confirmed</UBadge>
                <UBadge color="neutral" variant="subtle">{{ b.waiting }} waiting</UBadge>
                <UBadge :color="b.mismatch ? 'error' : 'neutral'" :variant="b.mismatch ? 'solid' : 'subtle'">{{ b.mismatch }} not updated</UBadge>
              </span>
            </td>
            <td class="whitespace-nowrap px-3 py-2 text-right">
              <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-download" :href="`/api/review/exports/${b.id}`" :download="b.fileName" external :aria-label="`Download ${b.fileName}`">
                Download
              </UButton>
              <UButton size="xs" class="ml-2" :to="`/review/exports/${b.id}`" :aria-label="`Checklist for ${b.fileName}`">
                Checklist
              </UButton>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <UModal v-model:open="confirmOpen" title="Create an SAP export batch?" :description="`${data?.readyToExport ?? 0} approved prices not yet exported will go into one file.`">
      <template #body>
        <div class="space-y-3 text-sm">
          <p>Each price is put in exactly one batch. You can download the file again at any time; it stays the same.</p>
          <UAlert v-if="createError" color="error" variant="subtle" :description="createError" role="alert" />
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="creating" @click="confirmOpen = false">
            Cancel
          </UButton>
          <UButton :loading="creating" :disabled="creating" @click="create">
            Create batch
          </UButton>
        </div>
      </template>
    </UModal>
  </section>
</template>
