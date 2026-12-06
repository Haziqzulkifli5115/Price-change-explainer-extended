// Reading server-sent events ("event: x\ndata: {...}\n\n"). Used by the page (the explain stream is
// a POST, which EventSource cannot send) and by the tests.

export interface SseEvent {
  event: string
  data: string
}

/** Parses complete event blocks; returns the events and the unfinished rest of the text. */
export function parseSse(text: string): { events: SseEvent[], rest: string } {
  const events: SseEvent[] = []
  const blocks = text.split(/\r?\n\r?\n/)
  const rest = blocks.pop() ?? ''
  for (const block of blocks) {
    let event = 'message'
    const data: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(':')) continue // comment / keep-alive
      const i = line.indexOf(':')
      const field = i === -1 ? line : line.slice(0, i)
      const value = i === -1 ? '' : line.slice(i + 1).replace(/^ /, '')
      if (field === 'event') event = value
      else if (field === 'data') data.push(value)
    }
    if (data.length > 0) events.push({ event, data: data.join('\n') })
  }
  return { events, rest }
}

/** Reads a streaming response, calling `onEvent` for each event as it arrives. */
export async function readSse(res: Response, onEvent: (e: SseEvent) => void): Promise<void> {
  if (!res.body) return
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const parsed = parseSse(buffer + value)
    buffer = parsed.rest
    parsed.events.forEach(onEvent)
  }
  parseSse(`${buffer}\n\n`).events.forEach(onEvent)
}
