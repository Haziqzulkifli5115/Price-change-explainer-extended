<script setup lang="ts">
// The bell in the top bar, for every role: unread notifications (supplier: decisions on its prices;
// item manager: new submissions). Text is shown as plain text only.
import type { NotificationsResponse } from '#shared/review-api'
import { formatMalaysiaDateTime } from '#shared/time'

const route = useRoute()
const { data, refresh } = await useFetch<NotificationsResponse>('/api/notifications', {
  key: 'notifications',
  default: () => ({ unread: 0, items: [] }),
  watch: [() => route.path],
})
const open = ref(false)
const label = computed(() => `Notifications${data.value.unread ? `, ${data.value.unread} unread` : ''}`)

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(() => refresh(), 60_000)
})
onBeforeUnmount(() => clearInterval(timer))

async function markRead(body: { ids?: string[], all?: true }) {
  try {
    await $fetch('/api/notifications/read', { method: 'POST', body })
  }
  finally {
    await refresh()
  }
}
</script>

<template>
  <UPopover v-model:open="open" :content="{ align: 'end' }">
    <UButton color="neutral" variant="ghost" size="sm" icon="i-lucide-bell" :aria-label="label" class="relative">
      <span v-if="data.unread" class="absolute -right-1 -top-1 min-w-5 rounded-full bg-error px-1 text-center text-xs font-semibold text-inverted" aria-hidden="true">{{ data.unread > 99 ? '99+' : data.unread }}</span>
    </UButton>
    <template #content>
      <section class="w-96 max-w-[90vw]" aria-labelledby="notifications-title">
        <div class="flex items-center gap-2 border-b border-default px-3 py-2">
          <h2 id="notifications-title" class="text-sm font-semibold">
            Notifications
          </h2>
          <UButton v-if="data.unread" class="ml-auto" size="xs" color="neutral" variant="ghost" @click="markRead({ all: true })">
            Mark all as read
          </UButton>
        </div>
        <p v-if="data.items.length === 0" class="px-3 py-4 text-sm text-muted">
          No notifications yet.
        </p>
        <ul v-else class="max-h-96 divide-y divide-default overflow-y-auto">
          <li v-for="n in data.items" :key="n.id" class="px-3 py-2 text-sm" :class="n.read ? 'text-muted' : ''">
            <div class="flex items-start gap-2">
              <span v-if="!n.read" class="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
              <div class="min-w-0 flex-1">
                <p class="font-medium break-words">
                  <span v-if="!n.read" class="sr-only">Unread: </span>{{ n.subject }}
                </p>
                <p class="whitespace-pre-line break-words text-xs">
                  {{ n.body }}
                </p>
                <p class="mt-1 text-xs text-muted">
                  {{ formatMalaysiaDateTime(n.createdAt) }}
                </p>
              </div>
              <UButton v-if="!n.read" size="xs" color="neutral" variant="link" :aria-label="`Mark “${n.subject}” as read`" @click="markRead({ ids: [n.id] })">
                Read
              </UButton>
            </div>
          </li>
        </ul>
      </section>
    </template>
  </UPopover>
</template>
