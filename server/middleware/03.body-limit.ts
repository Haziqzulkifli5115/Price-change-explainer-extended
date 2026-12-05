// Request bodies to the supplier API are at most 16 KB (a submission is well under 1 KB).
// A larger body is refused with 413 before any route reads it:
//  - a declared Content-Length above the limit is refused without reading anything;
//  - otherwise the body is read, and reading STOPS as soon as it passes the limit (a body sent
//    without a length cannot make the server buffer more than 16 KB).
// The bytes read are handed to h3 as the request body, so the route's readBody() still works.
import { createError, defineEventHandler, getRequestHeader, type H3Event } from 'h3'

export const SUPPLIER_BODY_LIMIT = 16 * 1024
const WITH_BODY = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

const tooLarge = () => createError({ statusCode: 413, statusMessage: 'Payload Too Large', message: 'The request is too large (at most 16 KB).' })

async function readLimited(event: H3Event, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  const add = (chunk: Uint8Array) => {
    size += chunk.byteLength
    if (size > limit) throw tooLarge()
    chunks.push(Buffer.from(chunk))
  }
  const source: unknown = event._requestBody ?? event.web?.request?.body ?? event.node.req
  if (source && typeof (source as ReadableStream).getReader === 'function') {
    const reader = (source as ReadableStream<Uint8Array>).getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        add(value)
      }
    }
    catch (err) {
      await reader.cancel().catch(() => {})
      throw err
    }
  }
  else if (source && Symbol.asyncIterator in (source as object)) {
    for await (const chunk of source as AsyncIterable<Uint8Array | string>) add(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  else if (Buffer.isBuffer(source) || typeof source === 'string') {
    add(Buffer.from(source))
  }
  return Buffer.concat(chunks)
}

export default defineEventHandler(async (event) => {
  if (!event.path.startsWith('/api/supplier/') || !WITH_BODY.has(event.method)) return
  const declared = Number(getRequestHeader(event, 'content-length') ?? 0)
  if (declared > SUPPLIER_BODY_LIMIT) throw tooLarge()
  // h3 reads the body from _requestBody first; the stream itself can only be read once.
  event._requestBody = new Uint8Array(await readLimited(event, SUPPLIER_BODY_LIMIT))
})
