// Sends the SOS text. The number comes from .env and the words from this file, never from
// the request. Otherwise whoever reaches the server could text or call anyone on your bill.
const MESSAGE = 'SpaceMed SOS: I need help. Please call me now.';
const QUIET_MS = 30_000;

function createSos({ client, from, to }) {
  let last = -Infinity;
  let sending = null;

  async function send() {
    await client.messages.create({ to, from, body: MESSAGE });
    last = Date.now();
    return 'sent';
  }

  return {
    ready: Boolean(client && from && to),
    // Pressing twice in a panic sends one text. A failed one can be retried at once.
    press() {
      if (Date.now() - last < QUIET_MS) return Promise.resolve('already sent');
      sending ??= send().finally(() => { sending = null; });
      return sending;
    },
  };
}

module.exports = { createSos, MESSAGE };
