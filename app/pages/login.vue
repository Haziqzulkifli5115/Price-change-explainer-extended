<script setup lang="ts">
import { loginSchema } from '#shared/auth'

definePageMeta({ public: true, layout: false })
useHead({ title: 'Sign in' })

const route = useRoute()
const { fetch: refreshSession } = useUserSession()
const state = reactive({ email: '', password: '' })
const error = ref('')
const loading = ref(false)

async function onSubmit() {
  error.value = ''
  loading.value = true
  try {
    const res = await $fetch('/api/auth/login', { method: 'POST', body: state })
    await refreshSession()
    const next = typeof route.query.next === 'string' && route.query.next.startsWith('/') && !route.query.next.startsWith('//') ? route.query.next : res.home
    await navigateTo(next)
  }
  catch (err) {
    error.value = apiErrorMessage(err, 'Signing in did not work. Please try again.')
    state.password = ''
  }
  finally {
    loading.value = false
  }
}
</script>

<template>
  <main class="flex min-h-screen items-center justify-center bg-muted px-4">
    <UCard class="w-full max-w-sm">
      <template #header>
        <h1 class="text-lg font-semibold">
          Sign in
        </h1>
        <p class="text-sm text-muted">
          Price change explainer
        </p>
      </template>
      <UForm :schema="loginSchema" :state="state" class="space-y-4" @submit="onSubmit">
        <UAlert v-if="error" color="error" variant="subtle" :description="error" role="alert" />
        <UFormField label="Email" name="email" required>
          <UInput v-model="state.email" type="email" autocomplete="username" class="w-full" autofocus />
        </UFormField>
        <UFormField label="Password" name="password" required>
          <UInput v-model="state.password" type="password" autocomplete="current-password" class="w-full" />
        </UFormField>
        <UButton type="submit" block :loading="loading">
          Sign in
        </UButton>
      </UForm>
      <template #footer>
        <p class="text-xs text-muted">
          Forgot your password or locked out? Ask an administrator to reset or unlock your account.
        </p>
      </template>
    </UCard>
  </main>
</template>
