// Where the explain workflow keeps its records: the answer cache, the rate limit, the cost cap and
// the log. One interface, two implementations: the database (ai_calls + logs/ai-calls.jsonl) and
// an in-memory one for the tests.
//
// Everything is derived from the ai_calls log itself:
//  - cache:      the latest row with status ok for the same evidence_hash + warnings_hash + prompt
//                version + model holds a verified answer.
//  - rate limit: the user's rows in the last hour that reached the AI (ok, verify_failed, timeout, error).
//  - cost cap:   the sum of cost_usd of the rows of today's Malaysia date.
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm'
import { aiCalls, notifications } from '../db/schema'
import type { Db } from '../db/types'
import { Dec, ZERO, sum } from '../costing/decimal'
import type { AiCallStatus } from '../../shared/ai'
import { logger } from '../utils/logger'

/** Statuses of requests that actually called the AI: they count for the per-user rate limit. */
export const CALLED_AI: AiCallStatus[] = ['ok', 'verify_failed', 'timeout', 'error']

export interface CacheKey {
  evidenceHash: string
  warningsHash: string
  promptVersion: string
  model: string
}

export interface AttemptLog {
  output: unknown
  problems: string[]
  input_tokens: number
  output_tokens: number
  latency_ms: number
  error: string | null
}

export interface AiCallRecord {
  at: Date
  day: string // Malaysia date
  requestId: string
  userId: string | null // database only (rate limit); never written to the JSON-lines file
  userRole: string
  product: string
  comparison: string
  promptVersion: string
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  costUsd: string
  latencyMs: number
  status: AiCallStatus
  problems: string[]
  evidenceHash: string
  warningsHash: string
  input: unknown
  output: unknown
  attempts: AttemptLog[]
}

export interface AiStore {
  /** The latest verified answer for this key, or null. */
  findVerified(key: CacheKey): Promise<unknown | null>
  /** The user's requests since `since` that reached the AI. */
  countUserCalls(userId: string, since: Date): Promise<number>
  /** USD spent on the Malaysia date `day`. */
  spentOn(day: string): Promise<Dec>
  /** Tells the administrators that the daily cap is reached (at most once per day). */
  notifyCostCap(day: string, capUsd: string, spentUsd: string, dayStart: Date): Promise<void>
  record(r: AiCallRecord): Promise<void>
}

// ---- JSON-lines run log -----------------------------------------------------------------------

/**
 * The line written to logs/ai-calls.jsonl. Chosen field by field (no spreading of objects), so
 * nothing else can slip in: no user id, no email, no key. The input is the AI's input (evidence
 * without sources or approver names, see input.ts).
 */
export function jsonlLine(r: AiCallRecord): string {
  return JSON.stringify({
    time: r.at.toISOString(),
    request_id: r.requestId,
    user_role: r.userRole,
    product: r.product,
    comparison: r.comparison,
    prompt_version: r.promptVersion,
    provider: r.provider,
    model: r.model,
    input_tokens: r.inputTokens,
    output_tokens: r.outputTokens,
    cost_usd: r.costUsd,
    latency_ms: r.latencyMs,
    status: r.status,
    problems: r.problems,
    evidence_hash: r.evidenceHash,
    warnings_hash: r.warningsHash,
    input: r.input,
    output: r.output,
    attempts: r.attempts,
  })
}

export async function appendJsonl(file: string, r: AiCallRecord): Promise<void> {
  const path = resolve(process.cwd(), file)
  await mkdir(dirname(path), { recursive: true })
  await appendFile(path, jsonlLine(r) + '\n', 'utf8')
}

// ---- database ---------------------------------------------------------------------------------

export const COST_CAP_SUBJECT = 'Daily AI budget reached'

export function createDbAiStore(db: Db, logFile: string | null): AiStore {
  return {
    async findVerified(k) {
      const [row] = await db.select({ output: aiCalls.output }).from(aiCalls)
        .where(and(eq(aiCalls.evidenceHash, k.evidenceHash), eq(aiCalls.warningsHash, k.warningsHash), eq(aiCalls.promptVersion, k.promptVersion), eq(aiCalls.model, k.model), eq(aiCalls.status, 'ok'), isNotNull(aiCalls.output)))
        .orderBy(desc(aiCalls.at), desc(aiCalls.id))
        .limit(1)
      return row?.output ?? null
    },
    async countUserCalls(userId, since) {
      const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(aiCalls)
        .where(and(eq(aiCalls.userId, userId), gte(aiCalls.at, since), inArray(aiCalls.status, CALLED_AI)))
      return Number(r?.n ?? 0)
    },
    async spentOn(day) {
      const [r] = await db.select({ total: sql<string | null>`sum(${aiCalls.costUsd})` }).from(aiCalls).where(eq(aiCalls.day, day))
      return new Dec(r?.total ?? 0)
    },
    async notifyCostCap(day, capUsd, spentUsd, dayStart) {
      const [already] = await db.select({ id: notifications.id }).from(notifications)
        .where(and(eq(notifications.toRole, 'admin'), eq(notifications.subject, COST_CAP_SUBJECT), gte(notifications.createdAt, dayStart)))
        .limit(1)
      if (already) return
      await db.insert(notifications).values({
        toRole: 'admin',
        subject: COST_CAP_SUBJECT,
        body: `AI explanations are paused for the rest of ${day} (Malaysia time): today's AI spend is USD ${spentUsd}, the cap (NUXT_AI_DAILY_COST_CAP_USD) is USD ${capUsd}. Procurement pages show the facts without AI until tomorrow, or until the cap is raised.`,
      })
    },
    async record(r) {
      await db.insert(aiCalls).values({
        at: r.at,
        day: r.day,
        requestId: r.requestId,
        userId: r.userId,
        userRole: r.userRole,
        product: r.product,
        comparison: r.comparison,
        promptVersion: r.promptVersion,
        provider: r.provider,
        model: r.model,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        costUsd: r.costUsd,
        latencyMs: r.latencyMs,
        status: r.status,
        problems: r.problems,
        evidenceHash: r.evidenceHash,
        warningsHash: r.warningsHash,
        input: r.input,
        output: r.output ?? null,
        attempts: r.attempts,
      })
      if (logFile) {
        // The database row is the record; a failing log file must not lose the answer.
        await appendJsonl(logFile, r).catch(err => logger.error('could not write the AI run log', { err: (err as Error).message }))
      }
    },
  }
}

// ---- memory (tests) ------------------------------------------------------------------------

export interface MemoryAiStore extends AiStore {
  records: AiCallRecord[]
  notices: { day: string, capUsd: string, spentUsd: string }[]
}

export function createMemoryAiStore(seed: AiCallRecord[] = []): MemoryAiStore {
  const records = [...seed]
  const notices: MemoryAiStore['notices'] = []
  return {
    records,
    notices,
    async findVerified(k) {
      const hit = records.filter(r => r.status === 'ok' && r.evidenceHash === k.evidenceHash && r.warningsHash === k.warningsHash && r.promptVersion === k.promptVersion && r.model === k.model).at(-1)
      return hit?.output ?? null
    },
    async countUserCalls(userId, since) {
      return records.filter(r => r.userId === userId && r.at >= since && CALLED_AI.includes(r.status)).length
    },
    async spentOn(day) {
      const today = records.filter(r => r.day === day)
      return today.length ? sum(today.map(r => new Dec(r.costUsd))) : ZERO
    },
    async notifyCostCap(day, capUsd, spentUsd) {
      if (!notices.some(n => n.day === day)) notices.push({ day, capUsd, spentUsd })
    },
    async record(r) {
      records.push(r)
    },
  }
}
