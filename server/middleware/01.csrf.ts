import { defineEventHandler } from 'h3'
import { checkOrigin } from '../utils/csrf'

// Runs before every request: refuses state-changing requests from other sites (see utils/csrf.ts).
export default defineEventHandler((event) => {
  checkOrigin(event)
})
