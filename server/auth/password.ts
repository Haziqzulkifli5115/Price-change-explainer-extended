// Password hashing with argon2id (@node-rs/argon2: prebuilt binaries, no compiler needed).
// Only the hash is ever stored; it embeds its own salt and parameters.
import { hash, verify } from '@node-rs/argon2'

// OWASP's recommended minimum for argon2id: 19 MiB memory, 2 iterations, 1 lane.
// argon2id is the library's default algorithm; the hash starts with "$argon2id$".
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS)
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password)
  }
  catch {
    return false // malformed hash: treat as a wrong password, never as a crash
  }
}

// A real hash of a random string, used when the email is unknown so that a sign-in takes the same
// time whether or not the account exists (otherwise timing would reveal which emails are registered).
let dummy: Promise<string> | undefined
export async function verifyAgainstDummy(password: string): Promise<false> {
  dummy ??= hashPassword(crypto.randomUUID())
  await verifyPassword(await dummy, password)
  return false
}
