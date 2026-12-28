# لينا — وكيل محمد الخاص

وكيل ذكاء اصطناعي مبني بـ **Google ADK for TypeScript** (`@google/adk`)، كيخدم على تيليجرام.

## شنو كيدير

- كيجاوب بالدارجة المغربية.
- كيقلب فالويب (Google Search) ملي يحتاج معلومة جديدة.
- كيحل التمارين والدروس خطوة بخطوة.
- كيتفكر: كل حاجة مهمة كيقولها ليه محمد كتتسجل وكتفضل معاه بين المحادثات.

## كيفاش كيخدم

- `bot.mjs` — الحلقة الرئيسية: كتسنا الرسائل من تيليجرام وترد.
- `agent.mjs` — الوكيل: التعليمات، البحث، وأدوات الذاكرة (`remember` / `recall`).
- `store.mjs` — الذاكرة: ملف مشفّر `data/memory.enc`، كيتكوميتا فالريبو باش تبقى من بعد ما تسالي الـrun.
- `telegram.mjs` — عميل بسيط لـTelegram Bot API.

الذاكرة مشفرة بـ AES-256-GCM، والمفتاح كيتولد من توكن البوت، حيت الريبو عام.

## التشغيل

الأسرار ف GitHub → Settings → Secrets and variables → Actions:

- `TELEGRAM_BOT_TOKEN` — توكن البوت من BotFather.
- `GEMINI_API_KEY` — مفتاح Gemini من Google AI Studio.

الـworkflow (`.github/workflows/bot.yml`) كيبدا كل 6 سويعات وكيخدم 5 سويعات ونص، بلا خلاص على GitHub Actions.

## أوامر فتيليجرام

- `/start` — التعريف
- `/reset` — يمسح الهضرة اللي دازت
- `/memory` — شنو مسجل عليه
- `/forget` — يمسح كلشي مسجل
