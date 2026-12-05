<script setup lang="ts">
import { createUserSchema, PASSWORD_MIN, ROLE_LABELS, ROLES, type Role } from '#shared/auth'

definePageMeta({ roles: ['admin'] })
useHead({ title: 'Users' })

interface UserRow {
  id: string
  email: string
  displayName: string
  role: Role
  supplierLifnr: string | null
  supplierName: string | null
  status: 'active' | 'disabled' | 'locked'
  lockedUntil: string | null
  lastLoginAt: string | null
}

const toast = useToast()
const { user: me } = useUserSession()
const { data: users, status, error, refresh } = await useFetch<UserRow[]>('/api/admin/users', { default: () => [] })
const { data: vendors } = await useFetch<{ lifnr: string, name: string }[]>('/api/admin/vendors', { default: () => [] })

const vendorItems = computed(() => vendors.value.map(v => ({ label: `${v.name} (${v.lifnr})`, value: v.lifnr })))
const roleItems = ROLES.map(r => ({ label: ROLE_LABELS[r], value: r }))
const STATUS = {
  active: { label: 'Active', color: 'success' },
  disabled: { label: 'Disabled', color: 'neutral' },
  locked: { label: 'Locked', color: 'warning' },
} as const
const dateTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—')

// ---- Create user ----------------------------------------------------------
const showCreate = ref(false)
const emptyForm = () => ({ displayName: '', email: '', role: 'supplier' as Role, supplierLifnr: undefined as string | undefined, password: '' })
const form = reactive(emptyForm())
const creating = ref(false)
const createError = ref('')
const createForm = useTemplateRef('createForm')

async function createUser() {
  createError.value = ''
  creating.value = true
  try {
    const body = { ...form, supplierLifnr: form.role === 'supplier' ? form.supplierLifnr : null }
    await $fetch('/api/admin/users', { method: 'POST', body })
    toast.add({ title: `Account created for ${form.email}`, color: 'success' })
    Object.assign(form, emptyForm())
    showCreate.value = false
    await refresh()
  }
  catch (err) {
    createError.value = apiErrorMessage(err, 'The account could not be created.')
    const fields = apiFieldErrors(err)
    createForm.value?.setErrors(Object.entries(fields).map(([name, message]) => ({ name, message })))
  }
  finally {
    creating.value = false
  }
}

// ---- Actions with a confirmation step -------------------------------------
type Action = 'disable' | 'enable' | 'unlock' | 'reset-password'
const ACTION_TEXT: Record<Action, { title: string, button: string, color: 'error' | 'primary' | 'warning', explain: string, done: string }> = {
  'disable': { title: 'Disable account', button: 'Disable', color: 'error', explain: 'The person is signed out at once and cannot sign in until the account is enabled again.', done: 'Account disabled' },
  'enable': { title: 'Enable account', button: 'Enable', color: 'primary', explain: 'The person can sign in again with their current password.', done: 'Account enabled' },
  'unlock': { title: 'Unlock account', button: 'Unlock', color: 'warning', explain: 'Removes the 15-minute lock caused by failed sign-ins.', done: 'Account unlocked' },
  'reset-password': { title: 'Reset password', button: 'Set new password', color: 'warning', explain: 'Sets a new password and signs the person out everywhere. Give them the new password in person or by phone, never in the same email as their address.', done: 'Password reset' },
}
const pending = ref<{ action: Action, user: UserRow } | null>(null)
const modalOpen = computed({ get: () => !!pending.value, set: (v) => { if (!v) pending.value = null } })
const reason = ref('')
const newPassword = ref('')
const acting = ref(false)
const actionError = ref('')

function ask(action: Action, user: UserRow) {
  pending.value = { action, user }
  reason.value = ''
  newPassword.value = ''
  actionError.value = ''
}

async function confirmAction() {
  if (!pending.value) return
  const { action, user } = pending.value
  actionError.value = ''
  acting.value = true
  try {
    const body = action === 'reset-password' ? { password: newPassword.value } : { reason: reason.value || undefined }
    await $fetch(`/api/admin/users/${user.id}/${action}`, { method: 'POST', body })
    toast.add({ title: `${ACTION_TEXT[action].done}: ${user.email}`, color: 'success' })
    pending.value = null
    await refresh()
  }
  catch (err) {
    actionError.value = apiErrorMessage(err, 'That did not work.')
  }
  finally {
    acting.value = false
  }
}
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-6">
    <div class="flex flex-wrap items-center gap-3">
      <h1 id="page-title" class="text-xl font-semibold">
        Users
      </h1>
      <UButton class="ml-auto" :aria-expanded="showCreate" aria-controls="create-user" @click="showCreate = !showCreate">
        {{ showCreate ? 'Close form' : 'Create user' }}
      </UButton>
    </div>

    <!-- Create user -->
    <UCard v-if="showCreate" id="create-user">
      <template #header>
        <h2 class="font-semibold">
          New account
        </h2>
      </template>
      <UForm ref="createForm" :schema="createUserSchema" :state="form" class="grid gap-4 sm:grid-cols-2" @submit="createUser">
        <UAlert v-if="createError" class="sm:col-span-2" color="error" variant="subtle" :description="createError" role="alert" />
        <UFormField label="Name" name="displayName" required>
          <UInput v-model="form.displayName" autocomplete="off" class="w-full" />
        </UFormField>
        <UFormField label="Email" name="email" required>
          <UInput v-model="form.email" type="email" autocomplete="off" class="w-full" />
        </UFormField>
        <UFormField label="Role" name="role" required>
          <USelect v-model="form.role" :items="roleItems" class="w-full" />
        </UFormField>
        <UFormField v-if="form.role === 'supplier'" label="Supplier (known in SAP)" name="supplierLifnr" required :help="vendorItems.length ? undefined : 'No suppliers yet: run the legacy import first.'">
          <USelect v-model="form.supplierLifnr" :items="vendorItems" placeholder="Choose a supplier" class="w-full" />
        </UFormField>
        <UFormField label="Initial password" name="password" required :help="`At least ${PASSWORD_MIN} characters, not the email address.`" class="sm:col-span-2">
          <UInput v-model="form.password" type="password" autocomplete="new-password" class="w-full" />
        </UFormField>
        <div class="flex gap-2 sm:col-span-2">
          <UButton type="submit" :loading="creating">
            Create account
          </UButton>
          <UButton color="neutral" variant="ghost" @click="showCreate = false">
            Cancel
          </UButton>
        </div>
      </UForm>
    </UCard>

    <!-- User table: loading / error / empty / rows -->
    <p v-if="status === 'pending'" class="text-muted" role="status">
      Loading users…
    </p>
    <UAlert v-else-if="error" color="error" variant="subtle" title="The users could not be loaded" :description="apiErrorMessage(error)" role="alert">
      <template #actions>
        <UButton size="sm" color="neutral" variant="outline" @click="() => refresh()">
          Try again
        </UButton>
      </template>
    </UAlert>
    <p v-else-if="users.length === 0" class="text-muted">
      No accounts yet. Use “Create user” to add one.
    </p>
    <div v-else class="overflow-x-auto rounded border border-default">
      <table class="w-full text-left text-sm">
        <caption class="sr-only">
          All accounts with their role, supplier, status and actions
        </caption>
        <thead class="bg-elevated">
          <tr>
            <th scope="col" class="px-3 py-2">
              Name
            </th>
            <th scope="col" class="px-3 py-2">
              Email
            </th>
            <th scope="col" class="px-3 py-2">
              Role
            </th>
            <th scope="col" class="px-3 py-2">
              Supplier
            </th>
            <th scope="col" class="px-3 py-2">
              Status
            </th>
            <th scope="col" class="px-3 py-2">
              Last sign-in
            </th>
            <th scope="col" class="px-3 py-2">
              Actions
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="u in users" :key="u.id" class="border-t border-default align-top">
            <td class="px-3 py-2 font-medium">
              {{ u.displayName }}<span v-if="u.id === me?.id" class="text-muted"> (you)</span>
            </td>
            <td class="px-3 py-2">
              {{ u.email }}
            </td>
            <td class="px-3 py-2">
              {{ ROLE_LABELS[u.role] }}
            </td>
            <td class="px-3 py-2">
              {{ u.supplierName ? `${u.supplierName} (${u.supplierLifnr})` : '—' }}
            </td>
            <td class="px-3 py-2">
              <UBadge :color="STATUS[u.status].color" variant="subtle">
                {{ STATUS[u.status].label }}
              </UBadge>
              <div v-if="u.status === 'locked'" class="text-xs text-muted">
                until {{ dateTime(u.lockedUntil) }}
              </div>
            </td>
            <td class="px-3 py-2">
              {{ dateTime(u.lastLoginAt) }}
            </td>
            <td class="px-3 py-2">
              <div class="flex flex-wrap gap-1">
                <UButton v-if="u.status !== 'disabled' && u.id !== me?.id" size="xs" color="error" variant="outline" :aria-label="`Disable ${u.email}`" @click="ask('disable', u)">
                  Disable
                </UButton>
                <UButton v-if="u.status === 'disabled'" size="xs" variant="outline" :aria-label="`Enable ${u.email}`" @click="ask('enable', u)">
                  Enable
                </UButton>
                <UButton v-if="u.status === 'locked'" size="xs" color="warning" variant="outline" :aria-label="`Unlock ${u.email}`" @click="ask('unlock', u)">
                  Unlock
                </UButton>
                <UButton size="xs" color="neutral" variant="outline" :aria-label="`Reset password of ${u.email}`" @click="ask('reset-password', u)">
                  Reset password
                </UButton>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Confirmation step for every action -->
    <UModal v-model:open="modalOpen" :title="pending ? ACTION_TEXT[pending.action].title : ''" :description="pending ? `${pending.user.displayName} (${pending.user.email})` : ''">
      <template #body>
        <div v-if="pending" class="space-y-4">
          <p class="text-sm">
            {{ ACTION_TEXT[pending.action].explain }}
          </p>
          <UAlert v-if="actionError" color="error" variant="subtle" :description="actionError" role="alert" />
          <UFormField v-if="pending.action === 'reset-password'" label="New password" :help="`At least ${PASSWORD_MIN} characters, not the email address.`" required>
            <UInput v-model="newPassword" type="password" autocomplete="new-password" class="w-full" />
          </UFormField>
          <UFormField v-else label="Reason (optional, kept in the audit log)">
            <UInput v-model="reason" maxlength="500" class="w-full" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <div v-if="pending" class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="pending = null">
            Cancel
          </UButton>
          <UButton :color="ACTION_TEXT[pending.action].color" :loading="acting" @click="confirmAction">
            {{ ACTION_TEXT[pending.action].button }}
          </UButton>
        </div>
      </template>
    </UModal>
  </section>
</template>
