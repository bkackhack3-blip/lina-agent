// Minimal Telegram Bot API client (long polling, no extra dependencies).
const token = process.env.TELEGRAM_BOT_TOKEN || '';
const base = `https://api.telegram.org/bot${token}`;

export async function call(method, body = {}) {
  const res = await fetch(`${base}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!json || !json.ok) {
    const why = json ? json.description : `HTTP ${res.status}`;
    throw new Error(`${method}: ${why}`);
  }
  return json.result;
}

export function splitText(text, limit = 3800) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  if (clean.length <= limit) return [clean];
  const chunks = [];
  let rest = clean;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(' ', limit);
    if (cut < limit * 0.5) cut = limit;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export async function sendMessage(chatId, text) {
  const chunks = splitText(text);
  if (!chunks.length) return;
  for (const chunk of chunks) {
    await call('sendMessage', {
      chat_id: chatId,
      text: chunk,
      disable_web_page_preview: true,
    });
  }
}

export function typing(chatId) {
  call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
}

export async function getMe() {
  return call('getMe', {});
}

// Long polling loop. Returns when stop() is called.
export async function poll({ offset, onUpdate, shouldStop }) {
  let current = offset || 0;
  while (!shouldStop()) {
    let updates;
    try {
      updates = await call('getUpdates', {
        offset: current,
        timeout: 45,
        allowed_updates: ['message'],
      });
    } catch (err) {
      console.error('[telegram] getUpdates failed:', err.message);
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    for (const update of updates) {
      current = update.update_id + 1;
      try {
        await onUpdate(update, current);
      } catch (err) {
        console.error('[telegram] handler failed:', err.message);
      }
    }
  }
}
