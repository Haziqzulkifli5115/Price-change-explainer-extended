<script setup lang="ts">
import { CURRENCIES, evaluateSubmission, FLAG_LABELS, formatChange, formatPrice, PRICE_UNITS, type Currency, type PriceUnit } from '#shared/pricing'
import { makeSubmissionSchema, MAX_MONTHS_AHEAD, normaliseReason, REASON_HINT, REASON_MAX, STATUS_LABELS } from '#shared/submission'
import { addMonths, formatDate } from '#shared/time'
import { classifyRemark } from '#shared/remarks'
import type { SubmissionView, SupplierItemsResponse } from '#shared/supplier-api'

definePageMeta({ roles: ['supplier'] })
useHead({ title: 'Submit a new price' })

const route = useRoute()
const { data, status, error, refresh } = await useFetch<SupplierItemsResponse>('/api/supplier/items')

// "Today" is the server's date in Malaysia time; the browser's clock is never used for the rules.
const today = computed(() => data.value?.today ?? '')
const lastDate = computed(() => (today.value ? addMonths(today.value, MAX_MONTHS_AHEAD) : ''))
const schema = computed(() => makeSubmissionSchema(today.value || '1970-01-01'))
const items = computed(() => data.value?.items ?? [])
const itemOptions = computed(() => items.value.map(i => ({ label: `${i.item} — ${i.description ?? 'no description'}`, value: i.item })))
const currencyOptions = CURRENCIES.map(c => ({ label: c, value: c }))
const unitOptions = PRICE_UNITS.map(u => ({ label: `per ${u}`, value: u }))

/** A new random id for each opened form: the server stores a submission only once per id. */
function newKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 0x0F) | 0x40
  b[8] = (b[8]! & 0x3F) | 0x80
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const emptyState = () => ({
  item: undefined as string | undefined,
  price: '',
  currency: 'MYR' as Currency,
  priceUnit: 1 as PriceUnit,
  effectiveDate: '',
  reason: '',
  idempotencyKey: newKey(),
})
const state = reactive(emptyState())
const selected = computed(() => items.value.find(i => i.item === state.item) ?? null)

// Prefill currency from my latest price and the price unit from SAP when the item changes.
watch(() => state.item, () => {
  const i = selected.value
  if (!i) return
  if (i.latest && (CURRENCIES as readonly string[]).includes(i.latest.currency)) state.currency = i.latest.currency as Currency
  state.priceUnit = (i.sapPriceUnit ?? i.latest?.priceUnit ?? 1) as PriceUnit
})
watch(data, () => {
  const q = typeof route.query.item === 'string' ? route.query.item : undefined
  if (q && !state.item && items.value.some(i => i.item === q)) state.item = q
}, { immediate: true })

// ---- live preview (the server repeats this and its result is the one stored) ------------------
const PRICE_TEXT = /^\d{1,12}(\.\d{1,6})?$/
const preview = computed(() => {
  const i = selected.value
  if (!i || !data.value) return null
  const priceOk = PRICE_TEXT.test(state.price.trim()) && Number(state.price) > 0
  let evaluation = null
  if (priceOk) {
    try {
      evaluation = evaluateSubmission(
        { price: state.price.trim(), currency: state.currency, priceUnit: state.priceUnit, reason: normaliseReason(state.reason) },
        i.latest, { rates: data.value.fxRates, date: data.value.today }, data.value.limitPct, i.sapPriceUnit,
      )
    }
    catch {
      evaluation = null
    }
  }
  return { latest: i.latest, evaluation }
})
const reasonLength = computed(() => normaliseReason(state.reason).length)
const reasonVague = computed(() => ['vague', 'doubtful'].includes(classifyRemark(normaliseReason(state.reason))))

// ---- steps: form -> confirm -> done ------------------------------------------------------------
const step = ref<'form' | 'confirm' | 'done'>('form')
const submitting = ref(false)
const submitError = ref('')
const result = ref<SubmissionView | null>(null)
const form = useTemplateRef('form')

function review() {
  submitError.value = ''
  step.value = 'confirm'
}

async function send() {
  if (submitting.value) return // no double submit (the idempotency key also protects the server)
  submitting.value = true
  submitError.value = ''
  try {
    result.value = await $fetch<SubmissionView>('/api/supplier/submissions', { method: 'POST', body: { ...state } })
    step.value = 'done'
  }
  catch (err) {
    submitError.value = apiErrorMessage(err, 'The price could not be submitted.')
    step.value = 'form'
    await nextTick()
    const fields = apiFieldErrors(err)
    form.value?.setErrors(Object.entries(fields).map(([name, message]) => ({ name, message })))
  }
  finally {
    submitting.value = false
  }
}

function startAgain() {
  Object.assign(state, emptyState())
  result.value = null
  step.value = 'form'
  refresh()
}
</script>

<template>
  <section aria-labelledby="page-title" class="mx-auto max-w-3xl space-y-6">
    <div>
      <h1 id="page-title" class="text-xl font-semibold">
        Submit a new price
      </h1>
      <p class="text-sm text-muted">
        Your new price is reviewed by the item manager before it is used.
        <span v-if="today">Dates are in Malaysia time; today is {{ formatDate(today) }}.</span>
      </p>
    </div>

    <p v-if="status === 'pending'" class="text-muted" role="status">
      Loading your items…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="The form could not be loaded" :description="apiErrorMessage(error)" role="alert">
      <template #actions>
        <UButton size="sm" color="neutral" variant="outline" @click="() => refresh()">
          Try again
        </UButton>
      </template>
    </UAlert>
    <p v-else-if="items.length === 0" class="text-muted">
      No items are linked to your supplier number, so there is nothing to submit a price for.
    </p>

    <!-- Done -->
    <UCard v-else-if="step === 'done' && result">
      <div class="space-y-4" role="status" aria-live="polite">
        <div class="flex flex-wrap items-center gap-2">
          <UIcon name="i-lucide-circle-check" class="size-6 text-success" aria-hidden="true" />
          <h2 class="text-lg font-semibold">
            Price submitted
          </h2>
          <UBadge color="warning" variant="subtle">
            {{ STATUS_LABELS[result.status] }}
          </UBadge>
        </div>
        <p>
          Item {{ result.item }}: {{ result.currency }} {{ formatPrice(result.price) }} per {{ result.priceUnit }} from {{ formatDate(result.effectiveDate) }}.
          The item manager has been told and will approve or reject it.
        </p>
        <p v-if="result.flags.length" class="text-sm">
          Marked for attention:
          <UBadge v-for="f in result.flags" :key="f" color="warning" variant="outline" class="mr-1">
            {{ FLAG_LABELS[f] }}
          </UBadge>
        </p>
        <div class="flex flex-wrap gap-2">
          <UButton to="/supplier/submissions">
            See my submissions
          </UButton>
          <UButton color="neutral" variant="outline" @click="startAgain">
            Submit another price
          </UButton>
        </div>
      </div>
    </UCard>

    <!-- Confirm -->
    <UCard v-else-if="step === 'confirm' && selected">
      <template #header>
        <h2 class="font-semibold">
          Check and confirm
        </h2>
      </template>
      <dl class="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
        <dt class="text-muted">
          Item
        </dt>
        <dd>{{ selected.item }} — {{ selected.description }}</dd>
        <dt class="text-muted">
          New price
        </dt>
        <dd class="font-medium">
          {{ state.currency }} {{ formatPrice(state.price) }} per {{ state.priceUnit }}
        </dd>
        <dt class="text-muted">
          Starts on
        </dt>
        <dd>{{ formatDate(state.effectiveDate) }} (00:00 Malaysia time)</dd>
        <dt class="text-muted">
          Reason
        </dt>
        <dd class="whitespace-pre-wrap break-words">
          {{ normaliseReason(state.reason) }}
        </dd>
        <dt class="text-muted">
          Compared with
        </dt>
        <dd>
          <template v-if="preview?.latest">
            {{ preview.latest.currency }} {{ formatPrice(preview.latest.price) }} per {{ preview.latest.priceUnit }} since {{ formatDate(preview.latest.validSince) }};
            change {{ formatChange(preview.evaluation?.changePct) }}
          </template>
          <template v-else>
            No current price
          </template>
        </dd>
      </dl>
      <UAlert v-if="preview?.evaluation?.flags.length" class="mt-4" color="warning" variant="subtle" title="This price will be marked for the item manager's attention" :description="preview.evaluation.flags.map(f => FLAG_LABELS[f]).join(', ')" />
      <template #footer>
        <div class="flex flex-wrap justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="submitting" @click="step = 'form'">
            Back to edit
          </UButton>
          <UButton :loading="submitting" :disabled="submitting" @click="send">
            Confirm and submit
          </UButton>
        </div>
      </template>
    </UCard>

    <!-- Form -->
    <UCard v-else>
      <UForm ref="form" :schema="schema" :state="state" class="grid gap-4 sm:grid-cols-2" @submit="review">
        <UAlert v-if="submitError" class="sm:col-span-2" color="error" variant="subtle" :description="submitError" role="alert" />

        <UFormField label="Item" name="item" required class="sm:col-span-2" help="Only the items you supply are listed.">
          <USelectMenu v-model="state.item" :items="itemOptions" value-key="value" placeholder="Choose an item" class="w-full" :search-input="{ placeholder: 'Search by code or description' }" />
        </UFormField>

        <UFormField label="New price" name="price" required help="Use a dot for decimals, at most 6 decimal places.">
          <UInput v-model="state.price" inputmode="decimal" autocomplete="off" placeholder="0.00" class="w-full" />
        </UFormField>
        <UFormField label="Currency" name="currency" required>
          <USelect v-model="state.currency" :items="currencyOptions" class="w-full" />
        </UFormField>

        <UFormField label="Price per" name="priceUnit" required :help="selected?.sapPriceUnit ? `SAP uses per ${selected.sapPriceUnit} for this item.` : undefined">
          <USelect v-model="state.priceUnit" :items="unitOptions" class="w-full" />
        </UFormField>
        <UFormField label="Effective date" name="effectiveDate" required :help="today ? `From today (${formatDate(today)}) to ${formatDate(lastDate)}. Starts 00:00 Malaysia time.` : undefined">
          <UInput v-model="state.effectiveDate" type="date" :min="today" :max="lastDate" class="w-full" />
        </UFormField>

        <UFormField label="Reason for the change" name="reason" required class="sm:col-span-2" :hint="`${reasonLength} / ${REASON_MAX}`" :help="REASON_HINT">
          <UTextarea v-model="state.reason" :maxlength="REASON_MAX" :rows="3" autoresize class="w-full" />
        </UFormField>

        <!-- Live preview -->
        <div v-if="preview" class="space-y-2 sm:col-span-2" aria-live="polite">
          <p class="rounded bg-elevated px-3 py-2 text-sm">
            <template v-if="preview.latest">
              Latest: {{ preview.latest.currency }} {{ formatPrice(preview.latest.price) }} per {{ preview.latest.priceUnit }} since {{ formatDate(preview.latest.validSince) }}<template v-if="preview.evaluation">; change {{ formatChange(preview.evaluation.changePct) }}</template>
            </template>
            <template v-else>
              There is no current price for this item, so there is nothing to compare with.
            </template>
          </p>
          <template v-if="preview.evaluation">
            <UAlert v-if="preview.evaluation.flags.includes('large_change')" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="`The change is more than ${data?.limitPct}%`" description="Please check the price and price unit. If it is right, explain the cause clearly in the reason." />
            <UAlert v-if="preview.evaluation.flags.includes('currency_changed')" color="warning" variant="subtle" icon="i-lucide-triangle-alert" title="The currency differs from your current price" description="The change is compared in MYR at the latest exchange rates." />
            <UAlert v-if="preview.evaluation.flags.includes('price_unit_changed')" color="warning" variant="subtle" icon="i-lucide-triangle-alert" title="The price unit differs from SAP's" :description="`SAP prices this item per ${selected?.sapPriceUnit}. Check that the price matches the unit you chose.`" />
          </template>
          <UAlert v-if="reasonVague" color="warning" variant="subtle" icon="i-lucide-message-circle-warning" title="The reason looks vague" :description="`It does not say what changed. ${REASON_HINT}.`" />
        </div>

        <div class="flex gap-2 sm:col-span-2">
          <UButton type="submit">
            Review before submitting
          </UButton>
          <UButton to="/supplier" color="neutral" variant="ghost">
            Cancel
          </UButton>
        </div>
      </UForm>
    </UCard>
  </section>
</template>
