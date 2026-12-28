// Entry point: Telegram long polling -> ADK agent -> reply.
import { Store } from './store.mjs';
import { answer } from './agent.mjs';
import { getMe, poll, sendMessage, typing } from './telegram.mjs';

const PRIMARY_MODEL = process.env.MODEL_NAME || 'gemini-3.5-flash-lite';
const FALLBACK_MODEL = process.env.FALLBACK_MODEL_NAME || 'gemini-flash-latest';
const MAX_RUN_MINUTES = Number(process.env.MAX_RUN_MINUTES || 330);

const store = new Store();
let stopping = false;

const HELP = `أنا لينا، المساعدة ديالك.

كتب ليا بالدارجة ونجاوبك. نقدر نقلب ليك فالويب، نحل ليك تمارين، ونعقل على اللي كتقول ليا.

/start هاد الرسالة
/reset نمسح الهضرة اللي دازت
/memory شنو مسجل عليك
/forget نمسح كلشي مسجل`;

function isModelProblem(message) {
  return /model|not found|404|not supported|unsupported|invalid argument/i.test(String(message || ''));
}

async function handleUpdate(update) {
  const message = update.message;
  if (!message) return;
  const chatId = message.chat && message.chat.id;
  if (!chatId) return;

  store.setOffset(update.update_id);

  // Only the owner gets answers. The first chat that ever writes claims the
  // bot unless OWNER_ID is set, so nobody else can spend the key or write memory.
  const ownerId = process.env.OWNER_ID ? String(process.env.OWNER_ID) : store.owner;
  if (!ownerId) {
    store.setOwner(chatId);
    console.log('[bot] first chat claimed as owner:', chatId);
  } else if (String(chatId) !== ownerId) {
    console.log('[bot] ignored a message from a non-owner chat', chatId);
    return;
  }

  const text = (message.text || '').trim();
  console.log('[bot] message from', chatId, JSON.stringify(text.slice(0, 60)));
  if (!text) {
    if (message.photo || message.document) {
      await sendMessage(chatId, 'دابا كنقرا غير الكتابة. الصور غادي نجيبها من بعد.');
    }
    return;
  }

  if (/^\/start\b|^\/help\b/.test(text)) {
    await sendMessage(chatId, HELP);
    return;
  }
  if (/^\/reset\b/.test(text)) {
    store.resetChat(chatId);
    await sendMessage(chatId, 'صافي، مسحت الهضرة اللي دازت.');
    return;
  }
  if (/^\/memory\b/.test(text)) {
    const facts = store.listFacts(chatId);
    await sendMessage(chatId, facts.length
      ? `هادا اللي مسجل عليك:\n${facts.map((f, i) => `${i + 1}. ${f.text}`).join('\n')}`
      : 'ما زال ما مسجل عليك حتى شي حاجة.');
    return;
  }
  if (/^\/forget\b/.test(text)) {
    store.clearFacts(chatId);
    await sendMessage(chatId, 'صافي، مسحت كلشي اللي كان مسجل عليك.');
    return;
  }

  typing(chatId);
  store.addTurn(chatId, 'user', text);

  let reply;
  try {
    reply = await answer({
      store,
      chatId,
      text,
      userId: message.from && message.from.id,
      model: PRIMARY_MODEL,
    });
  } catch (err) {
    console.error('[agent] first attempt failed:', err && err.message);
    if (!isModelProblem(err && err.message)) {
      await sendMessage(chatId, 'وقع مشكل فالجواب. عاود جرب من بعد شوية.');
      return;
    }
    try {
      reply = await answer({
        store,
        chatId,
        text,
        userId: message.from && message.from.id,
        model: FALLBACK_MODEL,
      });
    } catch (err2) {
      console.error('[agent] fallback failed:', err2 && err2.message);
      await sendMessage(chatId, 'وقع مشكل فالجواب. عاود جرب من بعد شوية.');
      return;
    }
  }

  if (!reply) {
    await sendMessage(chatId, 'ما لقيتش شنو نقول. عاود سول بطريقة أخرى.');
    return;
  }

  store.addTurn(chatId, 'assistant', reply);
  await sendMessage(chatId, reply);
  console.log('[bot] replied to', chatId, 'chars', reply.length);
}

async function shutdown(reason) {
  if (stopping) return;
  stopping = true;
  console.log('[bot] stopping:', reason);
  store.save();
  await store.commit();
  process.exit(0);
}

async function main() {
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    console.error('[bot] TELEGRAM_BOT_TOKEN is missing');
    process.exit(1);
  }
  if (!process.env.GOOGLE_GENAI_API_KEY && process.env.GEMINI_API_KEY) {
    process.env.GOOGLE_GENAI_API_KEY = process.env.GEMINI_API_KEY;
  }
  if (!process.env.GOOGLE_GENAI_API_KEY) {
    console.error('[bot] GOOGLE_GENAI_API_KEY / GEMINI_API_KEY is missing');
    process.exit(1);
  }

  try {
    const me = await getMe();
    console.log(`[bot] connected as @${me.username} (${me.first_name})`);
  } catch (err) {
    console.error('[bot] token check failed:', err.message);
    process.exit(1);
  }

  setTimeout(() => shutdown('run time is up'), MAX_RUN_MINUTES * 60 * 1000);
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  console.log(`[bot] polling, model ${PRIMARY_MODEL}, offset ${store.offset}`);
  await poll({
    offset: store.offset,
    onUpdate: handleUpdate,
    shouldStop: () => stopping,
  });
  await shutdown('poll ended');
}

main().catch(async (err) => {
  console.error('[bot] fatal:', err && err.stack ? err.stack : err);
  await shutdown('fatal');
});
