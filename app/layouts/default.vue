<script setup lang="ts">
import { ROLE_HOME, ROLE_LABELS, type Role } from '#shared/auth'

const { loggedIn, user, fetch: refreshSession } = useUserSession()
const { data: me } = await useFetch('/api/auth/me', { key: 'me', watch: [loggedIn], immediate: loggedIn.value })

const NAV: Record<Role, { label: string, to: string }[]> = {
  supplier: [
    { label: 'My items', to: ROLE_HOME.supplier },
    { label: 'Submit a price', to: '/supplier/submit' },
    { label: 'My submissions', to: '/supplier/submissions' },
  ],
  item_manager: [
    { label: 'Approval queue', to: ROLE_HOME.item_manager },
    { label: 'Decided', to: '/review/history' },
    { label: 'SAP exports', to: '/review/exports' },
    { label: 'Import issues', to: '/review/issues' },
    { label: 'Product costs', to: '/procurement' },
  ],
  procurement: [{ label: 'Product costs', to: ROLE_HOME.procurement }],
  admin: [
    { label: 'Users', to: ROLE_HOME.admin },
    { label: 'Audit log', to: '/admin/audit' },
    { label: 'Product costs', to: '/procurement' },
  ],
}
const links = computed(() => (user.value?.role ? NAV[user.value.role] : []))

const signingOut = ref(false)
async function signOut() {
  signingOut.value = true
  try {
    await $fetch('/api/auth/logout', { method: 'POST' })
  }
  catch {
    // Already signed out (e.g. the session had ended): carry on to the sign-in page.
  }
  await refreshSession()
  clearNuxtData('me')
  signingOut.value = false
  await navigateTo('/login')
}
</script>

<template>
  <div class="min-h-screen bg-default text-default">
    <a href="#main" class="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-primary focus:px-3 focus:py-2 focus:text-inverted">Skip to main content</a>
    <header v-if="loggedIn" class="border-b border-default">
      <div class="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-4 py-3">
        <NuxtLink to="/" class="font-semibold rounded focus-visible:outline-2 focus-visible:outline-primary">Price change explainer</NuxtLink>
        <nav aria-label="Main" class="flex flex-wrap gap-1">
          <NuxtLink
            v-for="l in links"
            :key="l.to"
            :to="l.to"
            class="rounded px-3 py-1.5 text-sm hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
            exact-active-class="bg-elevated font-medium"
          >
            {{ l.label }}
          </NuxtLink>
        </nav>
        <div class="ml-auto flex items-center gap-3 text-sm">
          <NotificationBell />
          <span v-if="me">
            <span class="font-medium">{{ me.displayName }}</span>
            <span class="text-muted"> · {{ ROLE_LABELS[me.role] }}</span>
          </span>
          <UButton color="neutral" variant="outline" size="sm" :loading="signingOut" @click="signOut">
            Sign out
          </UButton>
        </div>
      </div>
    </header>
    <main id="main" class="mx-auto max-w-6xl px-4 py-6">
      <slot />
    </main>
  </div>
</template>
