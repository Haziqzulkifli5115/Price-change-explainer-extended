// What nuxt-auth-utils keeps in the sealed session cookie: only these four fields.
declare module '#auth-utils' {
  interface User {
    id: string
    role: 'supplier' | 'item_manager' | 'procurement' | 'admin'
    supplierLifnr: string | null
    sessionVersion: number
  }
}

export {}
