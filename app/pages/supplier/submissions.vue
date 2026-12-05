<script setup lang="ts">
import { FLAG_LABELS, formatChange, formatPrice } from '#shared/pricing'
import { REASON_MAX } from '#shared/submission'
import { STAGE_COLORS, STAGE_LABELS } from '#shared/review'
import { formatDate, formatMalaysiaDateTime } from '#shared/time'
import type { SubmissionView } from '#shared/supplier-api'

definePageMeta({ roles: ['supplier'] })
useHead({ title: 'My submissions' })

const toast = useToast()
const { data, status, error, refresh } = await useFetch<SubmissionView[]>('/api/supplier/submissions', { default: () => [] })
const rows = computed(() => data.value ?? [])

// ---- withdraw with a confirmation step ---------------------------------------------------------
const pending = ref<SubmissionView | null>(null)
const modalOpen = computed({ get: () => !!pending.value, set: (v) => { if (!v) pending.value = null } })
const reason = ref('')
const acting = ref(false)
const actionError = ref('')

function ask(s: SubmissionView) {
  pending.value = s
  reason.value = ''
  actionError.value = ''
}

async function withdraw() {
  if (!pending.value || acting.value) return
  acting.value = true
  actionError.value = ''
  try {
    await $fetch(`/api/supplier/submissions/${pending.value.id}/withdraw`, { method: 'POST', body: { reason: reason.value || undefined } })
    toast.add({ title: `Price for item ${pending.value.item} withdrawn`, color: 'success' })
    pending.value = null
    await refresh()
  }
  catch (err) {
    actionError.value = apiErrorMessage(err, 'The price could not be withdrawn.')
  }
  finally {
    acting.value = false
  }
}
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-6">
    <div class="flex flex-wrap items-center gap-3">
      <div>
        <h1 id="page-title" class="text-xl font-semibold">
          My submissions
        </h1>
        <p class="text-sm text-muted">
          Every price you submitted, newest first. Times are Malaysia time. An approved price takes effect at 00:00 Malaysia time on its date; a rejected one shows the item manager's reason.
        </p>
      </div>
      <UButton class="ml-auto" to="/supplier/submit" icon="i-lucide-plus">
        Submit a new price
      </UButton>
    </div>

    <p v-if="status === 'pending'" class="text-muted" role="status">
      Loading your submissions…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="Your submissions could not be loaded" :description="apiErrorMessage(error)" role="alert">
      <template #actions>
        <UButton size="sm" color="neutral" variant="outline" @click="() => refresh()">
          Try again
        </UButton>
      </template>
    </UAlert>
    <p v-else-if="rows.length === 0" class="text-muted">
      You have not submitted any prices yet. Use “Submit a new price” to start.
    </p>
    <div v-else class="overflow-x-auto rounded border border-default">
      <table class="w-full text-left text-sm">
        <caption class="sr-only">
          Your price submissions with status, dates, price, reasons and actions
        </caption>
        <thead class="bg-elevated">
          <tr>
            <th scope="col" class="px-3 py-2">
              Status
            </th>
            <th scope="col" class="px-3 py-2">
              Submitted
            </th>
            <th scope="col" class="px-3 py-2">
              Item
            </th>
            <th scope="col" class="px-3 py-2">
              Effective
            </th>
            <th scope="col" class="px-3 py-2 text-right">
              Price
            </th>
            <th scope="col" class="px-3 py-2">
              Reason
            </th>
            <th scope="col" class="px-3 py-2">
              Item manager's reason
            </th>
            <th scope="col" class="px-3 py-2">
              <span class="sr-only">Action</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in rows" :key="s.id" class="border-t border-default align-top">
            <td class="px-3 py-2">
              <UBadge :color="STAGE_COLORS[s.stage]" variant="subtle">
                {{ STAGE_LABELS[s.stage] }}
              </UBadge>
              <span v-if="s.effect" class="mt-1 block text-xs">{{ s.effect }}</span>
            </td>
            <td class="whitespace-nowrap px-3 py-2">
              {{ formatMalaysiaDateTime(s.submittedAt) }}
            </td>
            <td class="px-3 py-2">
              <span class="font-mono">{{ s.item }}</span>
              <span v-if="s.description" class="block text-xs text-muted">{{ s.description }}</span>
            </td>
            <td class="whitespace-nowrap px-3 py-2">
              {{ formatDate(s.effectiveDate) }}
            </td>
            <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">
              {{ s.currency }} {{ formatPrice(s.price) }} <span class="text-muted">/ {{ s.priceUnit }}</span>
              <span class="block text-xs text-muted">change {{ formatChange(s.changePct) }}</span>
              <span v-if="s.flags.length" class="mt-1 flex flex-wrap justify-end gap-1">
                <UBadge v-for="f in s.flags" :key="f" size="sm" color="warning" variant="outline">{{ FLAG_LABELS[f] }}</UBadge>
              </span>
            </td>
            <td class="max-w-xs break-words px-3 py-2">
              {{ s.reason }}
            </td>
            <td class="max-w-xs break-words px-3 py-2">
              {{ s.reviewReason ?? '—' }}
            </td>
            <td class="px-3 py-2 text-right">
              <UButton v-if="s.status === 'pending'" size="xs" color="error" variant="outline" :aria-label="`Withdraw price for item ${s.item} from ${formatDate(s.effectiveDate)}`" @click="ask(s)">
                Withdraw
              </UButton>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <UModal v-model:open="modalOpen" title="Withdraw this price?" :description="pending ? `Item ${pending.item}: ${pending.currency} ${formatPrice(pending.price)} per ${pending.priceUnit} from ${formatDate(pending.effectiveDate)}` : ''">
      <template #body>
        <div class="space-y-4">
          <p class="text-sm">
            The item manager will no longer review it. It stays in your history as Withdrawn. You can submit a new price afterwards.
          </p>
          <UAlert v-if="actionError" color="error" variant="subtle" :description="actionError" role="alert" />
          <UFormField label="Reason (optional)">
            <UInput v-model="reason" :maxlength="REASON_MAX" class="w-full" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="pending = null">
            Keep it
          </UButton>
          <UButton color="error" :loading="acting" :disabled="acting" @click="withdraw">
            Withdraw
          </UButton>
        </div>
      </template>
    </UModal>
  </section>
</template>
