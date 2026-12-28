// Memory store: keeps facts and the last turns of every chat in one encrypted
// file, plus the poll offset and the owner chat id in a plain file.
// Both files are committed back to the repo so state survives between runs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

const DATA_DIR = path.resolve('data');
const DATA_FILE = path.join(DATA_DIR, 'memory.enc');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const MAX_FACTS = 200;
const MAX_TURNS = 24;
const COMMIT_DEBOUNCE_MS = 60_000;

// The key lives only in GitHub Actions secrets, never in the repo.
const secret = process.env.MEMORY_SECRET || process.env.TELEGRAM_BOT_TOKEN || 'local-dev';
const KEY = crypto.scryptSync(secret, 'lina-store-v2', 32);

function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

function decrypt(b64) {
  const raw = Buffer.from(b64, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const body = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'));
}

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 120_000 }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: `${stdout || ''}${stderr || ''}`.trim() })
    );
  });
}

export class Store {
  constructor() {
    this.data = { chats: {} };
    this.state = { offset: 0, owner: null };
    this.dirty = false;
    this.commitTimer = null;
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(STATE_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object') this.state = { ...this.state, ...parsed };
      }
    } catch (err) {
      console.error('[store] could not read state file:', err.message);
    }
    try {
      if (fs.existsSync(DATA_FILE)) {
        const parsed = decrypt(fs.readFileSync(DATA_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object') this.data = { chats: {}, ...parsed };
      }
    } catch (err) {
      console.error('[store] could not read memory file, starting empty:', err.message);
    }
  }

  get offset() {
    return this.state.offset || 0;
  }

  setOffset(id) {
    if (typeof id === 'number' && id > (this.state.offset || 0)) {
      this.state.offset = id;
      this.touch();
    }
  }

  get owner() {
    return this.state.owner ? String(this.state.owner) : null;
  }

  setOwner(chatId) {
    this.state.owner = String(chatId);
    this.touch();
  }

  chat(chatId) {
    const key = String(chatId);
    if (!this.data.chats[key]) this.data.chats[key] = { facts: [], turns: [] };
    const chat = this.data.chats[key];
    if (!Array.isArray(chat.facts)) chat.facts = [];
    if (!Array.isArray(chat.turns)) chat.turns = [];
    return chat;
  }

  addFact(chatId, fact) {
    const text = String(fact || '').trim();
    if (!text) return false;
    const chat = this.chat(chatId);
    const exists = chat.facts.some((f) => f.text.toLowerCase() === text.toLowerCase());
    if (!exists) {
      chat.facts.push({ text, t: new Date().toISOString() });
      if (chat.facts.length > MAX_FACTS) chat.facts = chat.facts.slice(-MAX_FACTS);
      this.touch();
    }
    return true;
  }

  listFacts(chatId) {
    return this.chat(chatId).facts;
  }

  searchFacts(chatId, query) {
    const q = String(query || '').toLowerCase().trim();
    const facts = this.chat(chatId).facts;
    if (!q) return facts;
    return facts.filter((f) => f.text.toLowerCase().includes(q));
  }

  addTurn(chatId, role, text) {
    const chat = this.chat(chatId);
    chat.turns.push({ role, text: String(text || ''), t: new Date().toISOString() });
    if (chat.turns.length > MAX_TURNS) chat.turns = chat.turns.slice(-MAX_TURNS);
    this.touch();
  }

  recentTurns(chatId, count = 8) {
    return this.chat(chatId).turns.slice(-count);
  }

  resetChat(chatId) {
    const chat = this.chat(chatId);
    chat.turns = [];
    this.touch();
  }

  clearFacts(chatId) {
    this.chat(chatId).facts = [];
    this.touch();
  }

  touch() {
    this.dirty = true;
    if (this.commitTimer) return;
    this.commitTimer = setTimeout(() => {
      this.commitTimer = null;
      this.save();
      this.commit();
    }, COMMIT_DEBOUNCE_MS);
    if (this.commitTimer.unref) this.commitTimer.unref();
  }

  save() {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(DATA_FILE, encrypt(this.data), 'utf8');
      fs.writeFileSync(STATE_FILE, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
      this.dirty = false;
      return true;
    } catch (err) {
      console.error('[store] save failed:', err.message);
      return false;
    }
  }

  // Commits state so the next Actions run starts where this one stopped.
  async commit() {
    if (process.env.GITHUB_ACTIONS !== 'true') return;
    if (!fs.existsSync(DATA_FILE) && !fs.existsSync(STATE_FILE)) return;
    const add = await run('git', ['add', 'data']);
    if (!add.ok) return console.error('[git] add failed:', add.out);
    const commit = await run('git', [
      '-c', 'user.name=lina-bot',
      '-c', 'user.email=lina-bot@users.noreply.github.com',
      'commit', '-m', `state ${new Date().toISOString()}`,
    ]);
    if (!commit.ok) {
      if (!/nothing to commit|no changes added/i.test(commit.out)) console.error('[git] commit:', commit.out);
      return;
    }
    const branch = process.env.GIT_BRANCH || 'main';
    let push = await run('git', ['push', 'origin', `HEAD:${branch}`]);
    if (!push.ok) {
      await run('git', ['pull', '--rebase', 'origin', branch]);
      push = await run('git', ['push', 'origin', `HEAD:${branch}`]);
      if (!push.ok) console.error('[git] push failed:', push.out);
    }
  }
}
