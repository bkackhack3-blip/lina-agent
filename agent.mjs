// The agent itself, built with Google's Agent Development Kit for TypeScript.
import {
  LlmAgent,
  FunctionTool,
  GoogleSearchTool,
  Runner,
  InMemorySessionService,
  isFinalResponse,
} from '@google/adk';

const sessionService = new InMemorySessionService();

// Gemini before 3.0 cannot mix the built-in search tool with function calls,
// so the search tool is wrapped (bypassMultiToolsLimit) and works with any model.
const searchTool = new GoogleSearchTool({ bypassMultiToolsLimit: true });

const today = () =>
  new Intl.DateTimeFormat('ar-MA', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'Africa/Casablanca',
  }).format(new Date());

function memoryBlock(store, chatId) {
  const facts = store.listFacts(chatId);
  if (!facts.length) return 'ما كاين حتى شي حاجة مسجلة عليها.';
  return facts.map((f, i) => `${i + 1}. ${f.text}`).join('\n');
}

function historyBlock(store, chatId) {
  const turns = store.recentTurns(chatId, 8);
  if (!turns.length) return 'هادي أول رسالة.';
  return turns.map((t) => `${t.role === 'user' ? 'محمد' : 'لينا'}: ${t.text}`).join('\n');
}

function instruction(store, chatId) {
  return `انتِ لينا، المساعدة الشخصية ديال محمد (Simo Black)، كتخدمي على تيليجرام.

# كيفاش كتهضري
- بالدارجة المغربية بالحروف العربية، قصيرة ومباشرة، بلا مقدمات وبلا مبالغة.
- إلا كتب ليك بالفرنسية ولا بالإنجليزية، جاوبي بذلك اللغة.
- ما تعاوديش السؤال، جاوبي ديريكت.
- إلا ما عرفتيش حاجة، قوليها بصراحة وما تخترعيش.

# الأدوات
- عندك بحث جوجل: استعمليه ملي يكون السؤال على حاجة جديدة، أخبار، ولا معلومة كتتبدل.
- فالتمارين والدروس: حلي خطوة بخطوة، القاعدة من بعد التطبيق، والجواب فالأخير.
- remember: سجلي فيها أي حاجة مهمة على محمد (سميتو، قرايتو، مشاريعه، ذوقو، المواعيد ديالو). ما تسجليش الكلام العابر.
- recall: قلبي فالمسجل ملي تحتاجي حاجة قديمة.

# اللي مسجل عليها
${memoryBlock(store, chatId)}

# آخر الهضرة
${historyBlock(store, chatId)}

# اليوم
${today()}`;
}

function generationConfig(model) {
  const config = { maxOutputTokens: 4096 };
  // Gemini 2.5 Flash thinks by default, and on short limits that can eat the
  // whole answer and leave nothing visible. Turn it off so a reply always comes.
  if (/2\.5/.test(String(model))) config.thinkingConfig = { thinkingBudget: 0 };
  return config;
}

export function buildAgent(store, chatId, model) {
  const remember = new FunctionTool({
    name: 'remember',
    description: 'سجل حقيقة دائمة على محمد باش تتفكرها من بعد فمحادثات أخرى.',
    parameters: {
      type: 'OBJECT',
      properties: {
        fact: { type: 'STRING', description: 'الحقيقة، جملة قصيرة واضحة.' },
      },
      required: ['fact'],
    },
    execute: async ({ fact }) => {
      store.addFact(chatId, fact);
      return { saved: true };
    },
  });

  const recall = new FunctionTool({
    name: 'recall',
    description: 'قلب على الحقائق المسجلة على محمد بكلمة مفتاحية.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'كلمة مفتاحية للبحث.' },
      },
      required: ['query'],
    },
    execute: async ({ query }) => {
      const found = store.searchFacts(chatId, query);
      return { count: found.length, facts: found.map((f) => f.text) };
    },
  });

  return new LlmAgent({
    name: 'lina',
    description: 'المساعدة الشخصية ديال محمد: كتبحث فالويب، كتحل التمارين، وكتفكر.',
    model,
    generateContentConfig: generationConfig(model),
    instruction: instruction(store, chatId),
    tools: [searchTool, remember, recall],
  });
}

function textOf(event) {
  const parts = (event && event.content && event.content.parts) || [];
  return parts
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();
}

// Runs one message through the agent and returns the reply text.
export async function answer({ store, chatId, text, userId, model }) {
  const agent = buildAgent(store, chatId, model);
  const runner = new Runner({ appName: 'lina', agent, sessionService });

  let out = '';
  const shapes = [];
  const events = runner.runEphemeral({
    userId: String(userId || chatId),
    newMessage: { parts: [{ text }] },
  });
  for await (const event of events) {
    if (event && event.errorCode) {
      throw new Error(`model error ${event.errorCode}: ${event.errorMessage || ''}`);
    }
    const parts = (event && event.content && event.content.parts) || [];
    if (parts.length) shapes.push(JSON.stringify(parts).slice(0, 200));
    const chunk = textOf(event);
    if (chunk) out = chunk;
  }
  if (!out.trim()) {
    console.error('[agent] no text in the response. events:', shapes.join(' | ').slice(0, 1200));
  }
  return out.trim();
}
