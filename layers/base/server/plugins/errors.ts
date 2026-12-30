import { definePlugin, HTTPError } from 'nitro'
import type { RequestEvent } from 'nuxt/server'

// Saves the errors behind the 5xx responses and the ones nobody caught
export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('error', async (error, { event }) => {
    if (HTTPError.isError(error) && !error.unhandled && error.status < 500) return

    // The message of a failed query holds its parameters, its cause only says what went wrong
    let cause = error
    while (cause.cause instanceof Error) cause = cause.cause

    // The user left while sending the request
    if (cause.message === 'aborted' && event?.req.signal.aborted) return

    await log(cause.message, {
      data: { stack: cause.stack },
      type: 'error',
      event: event as RequestEvent | undefined,
    }).catch((logError) => console.error('Error not logged', logError))
  })
})
