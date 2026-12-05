<script setup lang="ts">
// Read-only view of the audit log for administrators. Values are shown as plain text (JSON).
import { formatMalaysiaDateTime } from '#shared/time'

definePageMeta({ roles: ['admin'] })
useHead({ title: 'Audit log' })

interface AuditRowView {
  id: number
  at: string
  actorEmail: string | null
  actorRole: string | null
  action: string
  entityType: string | null
  entityId: string | null
  oldValue: unknown
  newValue: unknown
  reason: string | null
  requestId: string | null
}
interface AuditResponse { page: number, pageSize: number, total: number, actions: string[], rows: AuditRowView[] }

const filter = reactive({ action: '', actorRole: '', entityType: '', entityId: '', from: '', to: '' })
const applied = ref<Record<string, string | number>>({ page: 1 })
const { data, status, error, refresh } = await useFetch<AuditResponse>('/api/admin/audit', { query: applied })
const actionItems = computed(() => [{ label: 'All actions', value: '' }, ...(data.value?.actions ?? []).map(a => ({ label: a, value: a }))])
const roleItems = [
  { label: 'All roles', value: '' },
  ...['supplier', 'item_manager', 'procurement', 'admin', 'system'].map(r => ({ label: r, value: r })),
]
const pages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / (data.value?.pageSize ?? 50))))
const apply = (page = 1) => {
  applied.value = { ...filter, page }
}
const clear = () => {
  Object.assign(filter, { action: '', actorRole: '', entityType: '', entityId: '', from: '', to: '' })
  apply()
}
const json = (v: unknown) => (v === null || v === undefined ? '' : JSON.stringify(v, null, 2))
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-6">
    <div>
      <h1 id="page-title" class="text-xl font-semibold">
        Audit log
      </h1>
      <p class="text-sm text-muted">
        Every security-relevant action, newest first. Read-only: the database refuses changes and deletions. Times are Malaysia time.
      </p>
    </div>

    <form class="grid gap-3 rounded border border-default p-3 sm:grid-cols-3 lg:grid-cols-7" aria-label="Filter the audit log" @submit.prevent="apply()">
      <UFormField label="Action" name="action">
        <USelect v-model="filter.action" :items="actionItems" class="w-full" />
      </UFormField>
      <UFormField label="Role" name="actorRole">
        <USelect v-model="filter.actorRole" :items="roleItems" class="w-full" />
      </UFormField>
      <UFormField label="Entity type" name="entityType">
        <UInput v-model="filter.entityType" placeholder="submission" class="w-full" />
      </UFormField>
      <UFormField label="Entity id" name="entityId">
        <UInput v-model="filter.entityId" class="w-full" />
      </UFormField>
      <UFormField label="From" name="from">
        <UInput v-model="filter.from" type="date" class="w-full" />
      </UFormField>
      <UFormField label="To" name="to">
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
    <UAlert v-else-if="error" color="error" variant="subtle" title="The audit log could not be loaded" :description="apiErrorMessage(error)" role="alert">
      <template #actions>
        <UButton size="sm" color="neutral" variant="outline" @click="() => refresh()">
          Try again
        </UButton>
      </template>
    </UAlert>
    <template v-else-if="data">
      <p class="text-sm" aria-live="polite">
        {{ data.total }} entries · page {{ data.page }} of {{ pages }}
      </p>
      <div class="overflow-x-auto rounded border border-default">
        <table class="w-full text-left text-sm">
          <caption class="sr-only">
            Audit log entries
          </caption>
          <thead class="bg-elevated">
            <tr>
              <th scope="col" class="px-3 py-2">
                When
              </th>
              <th scope="col" class="px-3 py-2">
                Who
              </th>
              <th scope="col" class="px-3 py-2">
                Action
              </th>
              <th scope="col" class="px-3 py-2">
                Entity
              </th>
              <th scope="col" class="px-3 py-2">
                Reason
              </th>
              <th scope="col" class="px-3 py-2">
                Values
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in data.rows" :key="r.id" class="border-t border-default align-top">
              <td class="whitespace-nowrap px-3 py-2">
                {{ formatMalaysiaDateTime(r.at) }}
                <span class="block text-xs text-muted">#{{ r.id }}</span>
              </td>
              <td class="px-3 py-2 break-all">
                {{ r.actorEmail ?? '—' }}
                <span class="block text-xs text-muted">{{ r.actorRole ?? '—' }}</span>
              </td>
              <td class="px-3 py-2 font-mono text-xs">
                {{ r.action }}
              </td>
              <td class="px-3 py-2 text-xs break-all">
                {{ r.entityType ?? '—' }}<span v-if="r.entityId" class="block font-mono">{{ r.entityId }}</span>
              </td>
              <td class="max-w-xs break-words px-3 py-2">
                {{ r.reason ?? '—' }}
              </td>
              <td class="px-3 py-2">
                <details v-if="r.oldValue || r.newValue">
                  <summary class="cursor-pointer text-xs text-primary">
                    Show
                  </summary>
                  <div class="mt-1 grid gap-2 md:grid-cols-2">
                    <div v-if="r.oldValue">
                      <p class="text-xs text-muted">
                        Before
                      </p>
                      <pre class="max-h-64 max-w-md overflow-auto rounded bg-elevated p-2 text-xs">{{ json(r.oldValue) }}</pre>
                    </div>
                    <div v-if="r.newValue">
                      <p class="text-xs text-muted">
                        After
                      </p>
                      <pre class="max-h-64 max-w-md overflow-auto rounded bg-elevated p-2 text-xs">{{ json(r.newValue) }}</pre>
                    </div>
                  </div>
                </details>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <nav class="flex items-center gap-2" aria-label="Audit log pages">
        <UButton size="sm" color="neutral" variant="outline" :disabled="data.page <= 1" @click="apply(data.page - 1)">
          Previous
        </UButton>
        <UButton size="sm" color="neutral" variant="outline" :disabled="data.page >= pages" @click="apply(data.page + 1)">
          Next
        </UButton>
      </nav>
    </template>
  </section>
</template>
