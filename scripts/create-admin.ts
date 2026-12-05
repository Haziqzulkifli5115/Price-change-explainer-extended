// Creates the FIRST administrator. There is no default account or password.
//   Local:   npm run create-admin
//   Docker:  docker compose run --rm -it app node .output/server/scripts/create-admin.mjs
// Asks for name, email and password (the password is not shown while typing). Or, if
// NUXT_BOOTSTRAP_ADMIN_EMAIL and NUXT_BOOTSTRAP_ADMIN_PASSWORD are set, uses them (name from
// NUXT_BOOTSTRAP_ADMIN_NAME, default "Administrator"); remove them from the environment afterwards.
// Refuses when an active administrator already exists.
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { BootstrapError, createFirstAdmin } from '../server/auth/bootstrap'
import { openDb } from './cli-db'

async function askHidden(question: string): Promise<string> {
  if (!stdin.isTTY) {
    // Piped input: read one line.
    const rl = createInterface({ input: stdin })
    stdout.write(question)
    const line = await new Promise<string>(resolve => rl.once('line', resolve))
    rl.close()
    return line
  }
  stdout.write(question)
  stdin.setRawMode(true)
  stdin.resume()
  stdin.setEncoding('utf8')
  return new Promise((resolve) => {
    let value = ''
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false)
          stdin.pause()
          stdin.off('data', onData)
          stdout.write('\n')
          resolve(value)
          return
        }
        if (ch === '\u0003') process.exit(130) // Ctrl+C
        if (ch === '\u007F' || ch === '\b') value = value.slice(0, -1)
        else value += ch
      }
    }
    stdin.on('data', onData)
  })
}

async function main(): Promise<number> {
  const { db, close } = await openDb()
  try {
    let displayName: string
    let email: string
    let password: string
    const envEmail = process.env.NUXT_BOOTSTRAP_ADMIN_EMAIL?.trim()
    const envPassword = process.env.NUXT_BOOTSTRAP_ADMIN_PASSWORD
    if (envEmail && envPassword) {
      displayName = process.env.NUXT_BOOTSTRAP_ADMIN_NAME?.trim() || 'Administrator'
      email = envEmail
      password = envPassword
      console.log(`Using NUXT_BOOTSTRAP_ADMIN_EMAIL (${email}). Remove the NUXT_BOOTSTRAP_ADMIN_* settings afterwards.`)
    }
    else {
      const rl = createInterface({ input: stdin, output: stdout })
      displayName = (await rl.question('Name: ')).trim()
      email = (await rl.question('Email: ')).trim()
      rl.close()
      password = await askHidden('Password (at least 12 characters): ')
      const again = await askHidden('Repeat the password: ')
      if (password !== again) throw new BootstrapError('The two passwords are different.')
    }
    const admin = await createFirstAdmin(db, { displayName, email, password })
    console.log(`Administrator created: ${admin.email}. Sign in at /login.`)
    return 0
  }
  finally {
    await close()
  }
}

main().then(code => process.exit(code), (err) => {
  console.error(err instanceof BootstrapError ? `Not created: ${err.message}` : `Failed: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(err instanceof BootstrapError ? 2 : 1)
})
