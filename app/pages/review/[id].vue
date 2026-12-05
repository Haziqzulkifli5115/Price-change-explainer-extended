<script setup lang="ts">
// The decision page. Supplier text (reason, Excel remarks) is shown as plain text only.
import { FLAG_LABELS, formatChange, formatPrice, type Flag } from '#shared/pricing'
import { NOTE_REQUIRED_MESSAGE, STAGE_COLORS, STAGE_LABELS, CHECKED_REASON_MESSAGE } from '#shared/review'
import type { Difference, ReviewDetail } from '#shared/review-api'
import { REASON_MAX, REASON_MIN, normaliseReason } from '#shared/submission'
import { formatDate, formatMalaysiaDateTime } from '#shared/time'

definePageMeta({ roles: ['item_manager'] })

const route = useRoute()
const id = computed(() => String(route.params.id))
const toast = useToast()
const { data, status, error, refresh } = await useFetch<ReviewDetail>(() => `/api/review/submissions/${id.value}`)
const s = computed(() => data.value?.submission)
useHead({ title: () => (s.value ? `Review item ${s.value.item}` : 'Review a price') })

const QUALITY: Record<string, { label: string, color: 'success' | 'warning' | 'error' }> = {
  ok: { label: 'Specific reason', color: 'success' },
  vague: { label: 'Vague reason', color: 'warning' },
  doubtful: { label: 'Doubtful reason', color: 'warning' },
  blank: { label: 'No reason', color: 'error' },
}
const sourceLabel = (src: string | undefined, ref: string | undefined) => (src === 'submission' ? `approved submission ${ref?.slice(0, 8)}` : `SAP condition ${ref}`)
const flags = computed<Flag[]>(() => [...new Set([...(s.value?.flags ?? []), ...(data.value?.recheck?.flags ?? [])])])
const differences = computed<Difference[]>(() => data.value?.recheck?.differences ?? [])

// ---- approve ----------------------------------------------------------------------------------
const approve = reactive({ checkedReason: false, note: '', confirmDifferences: false })
const reject = reactive({ reason: '' })
const approveErrors = ref<Record<string, string>>({})
const rejectError = ref('')
const pendingAction = ref<'approve' | 'reject' | null>(null)
const modalOpen = computed({ get: () => !!pendingAction.value, set: (v) => { if (!v) pendingAction.value = null } })
const acting = ref(false)
const actionError = ref('')
const noteLength = computed(() => normaliseReason(approve.note).length)
const reasonLength = computed(() => normaliseReason(reject.reason).length)

function askApprove() {
  const errors: Record<string, string> = {}
  if (!approve.checkedReason) errors.checkedReason = CHECKED_REASON_MESSAGE
  if (data.value?.noteRequired && noteLength.value < REASON_MIN) errors.note = NOTE_REQUIRED_MESSAGE
  if (differences.value.length && !approve.confirmDifferences) errors.confirmDifferences = 'Confirm that you have seen the differences above.'
  approveErrors.value = errors
  if (Object.keys(errors).length) return
  actionError.value = ''
  pendingAction.value = 'approve'
}

function askReject() {
  rejectError.value = reasonLength.value < REASON_MIN ? `Write the reason for rejecting (at least ${REASON_MIN} characters); the supplier will see it.` : ''
  if (rejectError.value) return
  actionError.value = ''
  pendingAction.value = 'reject'
}

async function decide() {
  if (!pendingAction.value || acting.value) return
  acting.value = true
  actionError.value = ''
  const action = pendingAction.value
  try {
    if (action === 'approve') {
      await $fetch(`/api/review/submissions/${id.value}/approve`, {
        method: 'POST',
        body: { checkedReason: approve.checkedReason, note: approve.note, confirmedRecheck: approve.confirmDifferences ? data.value?.recheck?.fingerprint : undefined },
      })
    }
    else {
      await $fetch(`/api/review/submissions/${id.value}/reject`, { method: 'POST', body: { reason: reject.reason } })
    }
    toast.add({ title: action === 'approve' ? `Price for item ${s.value?.item} approved` : `Price for item ${s.value?.item} rejected`, color: 'success' })
    pendingAction.value = null
    await refresh()
    await refreshNuxtData('notifications')
  }
  catch (err) {
    const e = err as { data?: { data?: { code?: string } } }
    actionError.value = apiErrorMessage(err, 'The decision could not be saved.')
    if (e?.data?.data?.code === 'RECHECK_REQUIRED') {
      // Something changed since the page was loaded: show the new differences.
      approve.confirmDifferences = false
      await refresh()
    }
  }
  finally {
    acting.value = false
  }
}
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-6">
    <UButton to="/review" color="neutral" variant="link" icon="i-lucide-arrow-left" class="px-0">
      Back to the queue
    </UButton>

    <p v-if="status === 'pending'" class="text-muted" role="status">
      Loading…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="This price could not be loaded" :description="apiErrorMessage(error)" role="alert" />

    <template v-else-if="data && s">
      <header class="flex flex-wrap items-start gap-3">
        <div>
          <h1 id="page-title" class="text-xl font-semibold">
            Item <span class="font-mono">{{ s.item }}</span><span v-if="s.description"> — {{ s.description }}</span>
          </h1>
          <p class="text-sm text-muted">
            {{ s.supplierName ?? s.supplierLifnr }} ({{ s.supplierLifnr }}) · submitted {{ formatMalaysiaDateTime(s.submittedAt) }} (Malaysia time)
          </p>
        </div>
        <div class="ml-auto flex flex-wrap items-center gap-2">
          <UBadge :color="STAGE_COLORS[s.stage]" variant="subtle" size="lg">
            {{ STAGE_LABELS[s.stage] }}
          </UBadge>
          <span v-if="s.effect" class="text-sm font-medium">{{ s.effect }}</span>
        </div>
      </header>

      <!-- Prices -->
      <UCard>
        <template #header>
          <h2 class="font-semibold">
            Price
          </h2>
        </template>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <caption class="sr-only">
              The price it replaces and the new price, in the supplier's currency and in MYR per 1 unit
            </caption>
            <thead>
              <tr class="text-muted">
                <th scope="col" class="py-1 pr-4" />
                <th scope="col" class="py-1 pr-4">
                  Supplier's currency
                </th>
                <th scope="col" class="py-1 pr-4">
                  MYR per 1 unit
                </th>
                <th scope="col" class="py-1">
                  Source
                </th>
              </tr>
            </thead>
            <tbody>
              <tr class="border-t border-default">
                <th scope="row" class="py-2 pr-4 font-medium">
                  Price it replaces
                </th>
                <td class="py-2 pr-4 tabular-nums">
                  <template v-if="data.recheck?.previous">
                    {{ data.recheck.previous.currency }} {{ formatPrice(data.recheck.previous.price) }} per {{ data.recheck.previous.priceUnit }}
                  </template>
                  <template v-else-if="!data.recheck && (s.approvedPrevious || s.previous)">
                    {{ (s.approvedPrevious ?? s.previous)!.currency }} {{ formatPrice((s.approvedPrevious ?? s.previous)!.price) }} per {{ (s.approvedPrevious ?? s.previous)!.priceUnit }}
                  </template>
                  <template v-else>
                    none
                  </template>
                </td>
                <td class="py-2 pr-4 tabular-nums">
                  {{ data.myr.previous ?? '—' }}
                </td>
                <td class="py-2 text-muted">
                  <template v-if="data.recheck?.previous">
                    {{ sourceLabel(data.recheck.previous.source, data.recheck.previous.ref) }}, since {{ formatDate(data.recheck.previous.validSince) }}
                  </template>
                  <template v-else-if="s.approvedPrevious">
                    {{ sourceLabel(s.approvedPrevious.source, s.approvedPrevious.ref) }} (at approval)
                  </template>
                </td>
              </tr>
              <tr class="border-t border-default">
                <th scope="row" class="py-2 pr-4 font-medium">
                  New price
                </th>
                <td class="py-2 pr-4 font-semibold tabular-nums">
                  {{ s.currency }} {{ formatPrice(s.price) }} per {{ s.priceUnit }}
                </td>
                <td class="py-2 pr-4 font-semibold tabular-nums">
                  {{ data.myr.new }}
                </td>
                <td class="py-2 text-muted">
                  from {{ formatDate(s.effectiveDate) }}, 00:00 Malaysia time
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="mt-3 text-sm">
          Change (MYR per 1 unit, latest exchange rates):
          <span class="font-semibold tabular-nums">{{ formatChange(data.recheck ? data.recheck.changePct : (s.approvedChangePct ?? s.changePct)) }}</span>
          <span v-if="data.myr.rates.length" class="text-muted"> · rates {{ data.myr.rates.map(r => `${r.currency} ${r.rate} (${formatDate(r.validFrom)})`).join(', ') }}</span>
        </p>
        <p v-if="flags.length" class="mt-2 flex flex-wrap items-center gap-1 text-sm">
          Flags:
          <UBadge v-for="f in flags" :key="f" color="warning" variant="subtle">
            {{ FLAG_LABELS[f] }}
          </UBadge>
        </p>
        <UAlert v-if="differences.length" class="mt-4" color="warning" variant="subtle" icon="i-lucide-refresh-cw" title="Changed since the supplier submitted" role="status">
          <template #description>
            <p>Another price was approved or the data changed since this price was submitted. Compare before deciding:</p>
            <ul class="mt-1 list-disc pl-5">
              <li v-for="d in differences" :key="d.what">
                <strong>{{ d.label }}:</strong> at submission {{ d.atSubmission }}; now {{ d.now }}
              </li>
            </ul>
          </template>
        </UAlert>
      </UCard>

      <!-- Reason -->
      <UCard>
        <template #header>
          <div class="flex items-center gap-2">
            <h2 class="font-semibold">
              Supplier's reason
            </h2>
            <UBadge :color="QUALITY[s.reasonQuality]?.color ?? 'neutral'" variant="subtle">
              {{ QUALITY[s.reasonQuality]?.label ?? s.reasonQuality }}
            </UBadge>
          </div>
        </template>
        <p class="whitespace-pre-wrap break-words">
          {{ s.reason }}
        </p>
      </UCard>

      <!-- Decision -->
      <div v-if="s.status === 'pending'" class="grid gap-4 md:grid-cols-2">
        <UCard>
          <template #header>
            <h2 class="font-semibold">
              Approve
            </h2>
          </template>
          <form class="space-y-4" novalidate @submit.prevent="askApprove">
            <UFormField v-if="differences.length" name="confirmDifferences" :error="approveErrors.confirmDifferences">
              <UCheckbox v-model="approve.confirmDifferences" label="I have seen the differences shown above" />
            </UFormField>
            <UFormField name="checkedReason" :error="approveErrors.checkedReason">
              <UCheckbox v-model="approve.checkedReason" label="I have checked the supplier's reason" required />
            </UFormField>
            <UFormField
              label="Note"
              name="note"
              :required="data.noteRequired"
              :error="approveErrors.note"
              :hint="`${noteLength} / ${REASON_MAX}`"
              :help="data.noteRequired ? 'Required: this price is flagged. Say why you approve it.' : 'Optional. Not shown to the supplier.'"
            >
              <UTextarea v-model="approve.note" :maxlength="REASON_MAX" :rows="3" autoresize class="w-full" />
            </UFormField>
            <UButton type="submit" color="success" icon="i-lucide-check">
              Approve…
            </UButton>
          </form>
        </UCard>
        <UCard>
          <template #header>
            <h2 class="font-semibold">
              Reject
            </h2>
          </template>
          <form class="space-y-4" novalidate @submit.prevent="askReject">
            <UFormField label="Reason for rejecting" name="reason" required :error="rejectError || undefined" :hint="`${reasonLength} / ${REASON_MAX}`" help="The supplier will see this. Say what is missing or wrong.">
              <UTextarea v-model="reject.reason" :maxlength="REASON_MAX" :rows="3" autoresize class="w-full" />
            </UFormField>
            <UButton type="submit" color="error" variant="outline" icon="i-lucide-x">
              Reject…
            </UButton>
          </form>
        </UCard>
      </div>
      <UCard v-else>
        <template #header>
          <h2 class="font-semibold">
            Decision
          </h2>
        </template>
        <dl class="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
          <dt class="text-muted">
            Decision
          </dt>
          <dd>{{ STAGE_LABELS[s.stage] }}<span v-if="s.effect"> · {{ s.effect }}</span></dd>
          <template v-if="s.reviewedAt">
            <dt class="text-muted">
              By
            </dt>
            <dd>{{ s.reviewedByName ?? '—' }}, {{ formatMalaysiaDateTime(s.reviewedAt) }}</dd>
          </template>
          <template v-if="s.decisionNote">
            <dt class="text-muted">
              Note
            </dt>
            <dd class="whitespace-pre-wrap break-words">
              {{ s.decisionNote }}
            </dd>
          </template>
          <template v-if="s.reviewReason">
            <dt class="text-muted">
              Reason given to the supplier
            </dt>
            <dd class="whitespace-pre-wrap break-words">
              {{ s.reviewReason }}
            </dd>
          </template>
          <template v-if="s.sapConfirmedAt">
            <dt class="text-muted">
              Confirmed in SAP
            </dt>
            <dd>{{ formatMalaysiaDateTime(s.sapConfirmedAt) }}</dd>
          </template>
          <template v-if="s.exportedBatchId">
            <dt class="text-muted">
              SAP export
            </dt>
            <dd>
              <NuxtLink :to="`/review/exports/${s.exportedBatchId}`" class="text-primary underline">
                Batch {{ s.exportedBatchId.slice(0, 8) }}
              </NuxtLink>
            </dd>
          </template>
        </dl>
      </UCard>

      <!-- Products -->
      <UCard>
        <template #header>
          <h2 class="font-semibold">
            Products that use this item
          </h2>
          <p class="text-sm text-muted">
            Material cost on {{ formatDate(s.effectiveDate) }} (SAP's costing rule), without and with this price. Other approved prices in force that day are included on both sides.
          </p>
        </template>
        <p v-if="data.products.length === 0" class="text-sm text-muted">
          No product BOM uses this item.
        </p>
        <div v-else class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <caption class="sr-only">
              Material cost per product before and after this price
            </caption>
            <thead>
              <tr class="text-muted">
                <th scope="col" class="py-1 pr-4">
                  Product
                </th>
                <th scope="col" class="py-1 pr-4 text-right">
                  Qty
                </th>
                <th scope="col" class="py-1 pr-4 text-right">
                  Before (MYR)
                </th>
                <th scope="col" class="py-1 pr-4 text-right">
                  After (MYR)
                </th>
                <th scope="col" class="py-1 text-right">
                  Change
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in data.products" :key="p.product" class="border-t border-default">
                <td class="py-2 pr-4">
                  <span class="font-mono">{{ p.product }}</span> {{ p.description }}
                </td>
                <td class="py-2 pr-4 text-right tabular-nums">
                  {{ Number(p.qty) }} {{ p.uom }}
                </td>
                <template v-if="p.error">
                  <td colspan="3" class="py-2 text-error">
                    Could not be costed: {{ p.error }}
                  </td>
                </template>
                <template v-else>
                  <td class="py-2 pr-4 text-right tabular-nums">
                    {{ p.before }}
                  </td>
                  <td class="py-2 pr-4 text-right tabular-nums">
                    {{ p.after }}
                  </td>
                  <td class="py-2 text-right tabular-nums">
                    {{ Number(p.change) > 0 ? '+' : '' }}{{ p.change }} ({{ formatChange(p.changePct) }})
                  </td>
                </template>
              </tr>
            </tbody>
          </table>
        </div>
      </UCard>

      <!-- History for this item -->
      <div class="grid gap-4 lg:grid-cols-2">
        <UCard>
          <template #header>
            <h2 class="font-semibold">
              This supplier's earlier submissions for this item
            </h2>
          </template>
          <p v-if="data.earlier.length === 0" class="text-sm text-muted">
            None.
          </p>
          <ul v-else class="divide-y divide-default text-sm">
            <li v-for="e in data.earlier" :key="e.id" class="py-2">
              <div class="flex flex-wrap items-center gap-2">
                <UBadge :color="STAGE_COLORS[e.stage]" variant="subtle" size="sm">
                  {{ STAGE_LABELS[e.stage] }}
                </UBadge>
                <span class="tabular-nums">{{ e.currency }} {{ formatPrice(e.price) }} per {{ e.priceUnit }}</span>
                <span class="text-muted">from {{ formatDate(e.effectiveDate) }} · submitted {{ formatMalaysiaDateTime(e.submittedAt) }}</span>
              </div>
              <p class="mt-1 break-words">
                {{ e.reason }}
              </p>
              <p v-if="e.reviewReason" class="mt-1 break-words text-muted">
                Rejected: {{ e.reviewReason }}
              </p>
            </li>
          </ul>
        </UCard>
        <UCard>
          <template #header>
            <h2 class="font-semibold">
              Excel price list remarks (this supplier, this item)
            </h2>
          </template>
          <p v-if="data.excelRows.length === 0" class="text-sm text-muted">
            None in the imported price lists.
          </p>
          <ul v-else class="divide-y divide-default text-sm">
            <li v-for="r in data.excelRows" :key="`${r.file}-${r.row}`" class="py-2">
              <div class="flex flex-wrap items-center gap-2">
                <span>{{ formatDate(r.effectiveDate) }}</span>
                <span class="tabular-nums">{{ r.price ? `${r.currency} ${formatPrice(r.price)}${r.priceUnit ? ` per ${r.priceUnit}` : ''}` : 'no price' }}</span>
                <UBadge v-if="r.pendingReply" size="sm" color="warning" variant="outline">
                  No reply yet
                </UBadge>
                <UBadge v-if="r.quality !== 'ok'" size="sm" :color="QUALITY[r.quality]?.color ?? 'neutral'" variant="outline">
                  {{ QUALITY[r.quality]?.label ?? r.quality }}
                </UBadge>
              </div>
              <p class="mt-1 break-words">
                {{ r.remark || '(no remark)' }}
              </p>
              <p class="text-xs text-muted break-all">
                {{ r.file }} · sheet “{{ r.sheet }}” · row {{ r.row }}
              </p>
            </li>
          </ul>
        </UCard>
      </div>

      <!-- Confirmation step -->
      <UModal
        v-model:open="modalOpen"
        :title="pendingAction === 'approve' ? 'Approve this price?' : 'Reject this price?'"
        :description="`Item ${s.item}: ${s.currency} ${formatPrice(s.price)} per ${s.priceUnit} from ${formatDate(s.effectiveDate)}`"
      >
        <template #body>
          <div class="space-y-3 text-sm">
            <p v-if="pendingAction === 'approve'">
              It becomes the price in force from {{ formatDate(s.effectiveDate) }}, 00:00 Malaysia time, and goes into the next SAP export. The supplier is told.
            </p>
            <template v-else>
              <p>The supplier is told, with this reason:</p>
              <p class="rounded bg-elevated px-3 py-2 whitespace-pre-wrap break-words">
                {{ normaliseReason(reject.reason) }}
              </p>
            </template>
            <p v-if="pendingAction === 'approve' && approve.note" class="rounded bg-elevated px-3 py-2 whitespace-pre-wrap break-words">
              Note: {{ normaliseReason(approve.note) }}
            </p>
            <UAlert v-if="actionError" color="error" variant="subtle" :description="actionError" role="alert" />
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton color="neutral" variant="ghost" :disabled="acting" @click="pendingAction = null">
              Back
            </UButton>
            <UButton :color="pendingAction === 'approve' ? 'success' : 'error'" :loading="acting" :disabled="acting" @click="decide">
              {{ pendingAction === 'approve' ? 'Confirm approval' : 'Confirm rejection' }}
            </UButton>
          </div>
        </template>
      </UModal>
    </template>
  </section>
</template>
