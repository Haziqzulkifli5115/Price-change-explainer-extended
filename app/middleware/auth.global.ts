// Page access by role. Each page declares who may open it with definePageMeta({ roles: [...] }).
// Signed-out visitors go to /login; a signed-in user opening another role's page goes to their own
// start page. This is for a clear interface only: every API route checks the role again on the server.
import { ROLE_HOME, type Role } from '#shared/auth'

declare module '#app' {
  interface PageMeta {
    roles?: Role[]
    public?: boolean
  }
}

export default defineNuxtRouteMiddleware((to) => {
  const { loggedIn, user } = useUserSession()
  const role = user.value?.role

  if (to.meta.public) {
    // Already signed in: the sign-in page is not needed.
    if (loggedIn.value && role && to.path === '/login') return navigateTo(ROLE_HOME[role])
    return
  }
  if (!loggedIn.value || !role) return navigateTo({ path: '/login', query: to.fullPath !== '/' ? { next: to.fullPath } : {} })
  if (to.path === '/') return navigateTo(ROLE_HOME[role])
  if (to.meta.roles && !to.meta.roles.includes(role)) return navigateTo(ROLE_HOME[role])
})
