// Delfesta — servidor standalone (Node + Express, sem build step).
// Estado único da festa em memória, persistido em Postgres (DATABASE_URL)
// ou em data/state.json como cache local.
'use strict';
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'state.json');

// ---------- estado ----------
function emptyState() {
  return {
    party: null, // { name, code, phase, pinSalt, pinHash, createdAt }
    people: [], // { id, name, type, teamId, personalCode, preRegistered, present, missionId, missionDone, isImpostor, rosterId, house, note, role }
    // Lista oficial de convidados: a definição (nomes/casas) vive no código
    // (ROSTER); aqui ficam só os ajustes do anfitrião, persistidos, para
    // ele editar sem código: names/types/houses/notes por convidado,
    // added = convidados novos, removed = ids retirados da lista.
    roster: { types: {}, names: {}, houses: {}, notes: {}, added: [], removed: [] },
    teams: [], // { id, name, color, points }
    scoreEntries: [],
    pendingPoints: [], // pontos de jogo sem time: NÃO descartados, aguardam o anfitrião
    missions: [], // { id, text, audience, personId, done }
    polls: [], // { id, question, options:[{id,label}], status, votes:{personId:optionId} }
    rounds: [], // quiz/mímica/karaokê conduzidos pelo anfitrião
    impostor: null, // { word, impostorId, revealed, votes:{personId:targetId} }
    truths: [], // duas verdades e uma mentira
    bugiganga: { gifts: [], order: { adultos: [], criancas: [] }, turn: { adultos: 0, criancas: 0 }, started: false },
    feed: [], // eventos públicos para o telão
    // Push: chaves VAPID + inscrições. PRIVADO — nunca sai em publicState
    // (só a contagem, e só para o anfitrião). Persiste junto do estado
    // (Supabase), então a chave não troca a cada restart/deploy.
    push: { vapid: null, subscriptions: [] }, // subs: { endpoint, keys, personId, role, at }
  };
}
let state = emptyState();
// Sessões: tokens assinados (HMAC) com SESSION_SECRET — sobrevivem a restart
// do servidor e funcionam em qualquer plataforma, sem estado de sessão.
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET não definida: usando segredo temporário (sessões caem a cada restart). Defina no ambiente em produção.');
}
function makeToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 7 * 24 * 3600 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}
function verifyToken(t) {
  if (!t || !t.includes('.')) return null;
  const [body, sig] = t.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    return payload.exp > Date.now() ? payload : null;
  } catch { return null; }
}

// ---------- persistência ----------
let pgPool = null;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL);
  // Supabase: use a connection string do pooler (porta 6543) em produção.
  // SSL: ligado por padrão fora de localhost; DATABASE_SSL=disable desliga,
  // DATABASE_SSL=strict valida o certificado.
  const sslMode = process.env.DATABASE_SSL || (local ? 'disable' : 'require');
  pgPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: sslMode === 'disable' ? false : { rejectUnauthorized: sslMode === 'strict' },
    max: 5,
  });
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      if (pgPool) {
        await pgPool.query(
          `INSERT INTO delfesta_state (id, state) VALUES (1, $1)
           ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state`,
          [JSON.stringify(state)]
        );
      } else {
        fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
        fs.writeFileSync(DATA_FILE, JSON.stringify(state));
      }
    } catch (e) {
      console.error('Erro ao persistir estado:', e.message);
    }
  }, 150);
}
async function load() {
  try {
    if (pgPool) {
      await pgPool.query(
        'CREATE TABLE IF NOT EXISTS delfesta_state (id INT PRIMARY KEY, state JSONB NOT NULL)'
      );
      const r = await pgPool.query('SELECT state FROM delfesta_state WHERE id = 1');
      if (r.rows[0]) state = Object.assign(emptyState(), r.rows[0].state);
      console.log('Estado carregado do Postgres.');
    } else if (fs.existsSync(DATA_FILE)) {
      state = Object.assign(emptyState(), JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')));
      console.log('Estado carregado de', DATA_FILE);
    }
  } catch (e) {
    console.error('Erro ao carregar estado (começando vazio):', e.message);
  }
}

// ---------- utilidades ----------
const id = () => crypto.randomBytes(6).toString('hex');
const token = () => crypto.randomBytes(24).toString('hex');
const digits = (n) => String(crypto.randomInt(0, 10 ** n)).padStart(n, '0');
const shuffle = (a) => {
  a = [...a];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32).toString('hex');
}
// audience 'host' = só o anfitrião vê (ex.: missão secreta). O filtro de
// verdade acontece em publicState, na API — não é só esconder no CSS.
function feed(text, audience = 'public') {
  state.feed.unshift({ id: id(), text, at: Date.now(), audience });
  state.feed = state.feed.slice(0, 30);
}
const SECRET_RE = /miss[aã]o secreta/i;
const personById = (pid) => state.people.find((p) => p.id === pid);
const teamById = (tid) => state.teams.find((t) => t.id === tid);

// ---------- lista oficial de convidados (Natal 2026) ----------
// 7 casas, 24 pessoas. Convidado NÃO é participante: só vira participante
// ao tocar no próprio nome na entrada (assim pré-cadastrar não trava jogo
// nenhum). Crianças: Melissa, Mariana e Matheus. Dom é quase um bebê:
// está na lista para o anfitrião e para os pools de criança, mas não entra
// pelo app (Bianca e Max fazem por ele). Daniel/Leticia são anfitrião e
// cohost, e também aparecem na Casa 1 para identificação.
const ROSTER = [
  { id: 'c1-sonia', name: 'Sonia', house: 1 },
  { id: 'c1-alexander', name: 'Alexander', house: 1 },
  { id: 'c1-daniel', name: 'Daniel', house: 1, note: 'anfitrião', role: 'anfitriao' },
  { id: 'c1-leticia', name: 'Leticia', house: 1, note: 'cohost', role: 'cohost' },
  { id: 'c1-ladson', name: 'Ladson', house: 1 },
  { id: 'c2-sandra', name: 'Sandra', house: 2 },
  { id: 'c2-izas', name: 'Izas', house: 2, note: 'marido da Sandra' },
  { id: 'c3-sabrina', name: 'Sabrina', house: 3 },
  { id: 'c3-lucas', name: 'Lucas', house: 3 },
  { id: 'c4-lena', name: 'Lena', house: 4, note: 'Gislene' },
  { id: 'c4-sidney', name: 'Sidney', house: 4, note: 'tio Sid' },
  { id: 'c4-maria-luiza', name: 'Maria Luiza', house: 4 },
  // Nome ainda não informado: provisório, editável pelo anfitrião na lista.
  { id: 'c4-namorado-maria-luiza', name: 'Namorado da Maria Luiza', house: 4, note: 'namorado da Maria Luiza' },
  { id: 'c4-mariana', name: 'Mariana', house: 4, type: 'crianca' },
  { id: 'c4-matheus', name: 'Matheus', house: 4, type: 'crianca' },
  { id: 'c5-bianca', name: 'Bianca', house: 5 },
  { id: 'c5-max', name: 'Max', house: 5 },
  { id: 'c5-dom', name: 'Dom', house: 5, type: 'crianca', noApp: true, note: 'quase um bebê — participa com a Bianca e o Max' },
  { id: 'c6-ester', name: 'Ester', house: 6 },
  { id: 'c6-sidclei', name: 'Sidclei', house: 6, note: 'tio Clei' },
  { id: 'c6-beatriz', name: 'Beatriz', house: 6, note: 'tia Bia' },
  { id: 'c6-melissa', name: 'Melissa', house: 6, type: 'crianca' },
  { id: 'c7-geovana', name: 'Geovana', house: 7 },
  { id: 'c7-natan', name: 'Natan', house: 7, note: 'marido da Geovana' },
];
function ensureRoster() {
  if (!state.roster || typeof state.roster !== 'object') state.roster = {};
  const r = state.roster;
  for (const k of ['types', 'names', 'houses', 'notes']) if (!r[k] || typeof r[k] !== 'object') r[k] = {};
  if (!Array.isArray(r.added)) r.added = [];
  if (!Array.isArray(r.removed)) r.removed = [];
  return r;
}
// Lista efetiva = ROSTER + ajustes do anfitrião, com quem já entrou.
function rosterGuests() {
  const r = ensureRoster();
  const base = [...ROSTER, ...r.added].filter((g) => !r.removed.includes(g.id));
  return base.map((g) => {
    const person = state.people.find((p) => p.rosterId === g.id);
    const claimed = !!(person && person.rosterClaimed);
    return {
      id: g.id,
      name: r.names[g.id] || g.name,
      house: r.houses[g.id] || g.house || 1,
      type: r.types[g.id] || g.type || 'adulto',
      note: r.notes[g.id] !== undefined ? r.notes[g.id] : (g.note || ''),
      role: g.role || null,
      noApp: !!g.noApp,
      claimed,
      ...(claimed ? { personId: person.id } : {}),
    };
  }).sort((a, b) => a.house - b.house);
}
const guestById = (gid) => rosterGuests().find((g) => g.id === gid);

const rosterEntry = (rid) => guestById(rid) || null;
const guestName = (g) => g.name; // já vem com ajuste do anfitrião (rosterGuests)
const guestType = (g) => (g.type === 'crianca' ? 'crianca' : 'adulto');
const personByRoster = (rid) => state.people.find((p) => p.rosterId === rid) || null;
// Visão da lista: quem já entrou, quem falta, agrupado por casa.
function rosterView() {
  return rosterGuests().map((g) => {
    const person = personByRoster(g.id);
    return {
      ...g,
      note: g.note || null,
      type: person ? person.type : g.type,
      present: !!(person && person.present),
      inGames: !!(person && person.inGames),
      claimed: !!person,
      personId: person ? person.id : null,
    };
  });
}
function housesView() {
  const houses = [];
  const maxHouse = Math.max(7, ...rosterGuests().map((g) => g.house || 1));
  for (let h = 1; h <= maxHouse; h++) {
    const guests = rosterView().filter((g) => g.house === h);
    houses.push({ house: h, total: guests.length, present: guests.filter((g) => g.present).length });
  }
  return houses;
}

const MISSION_POOL = [
  { text: 'Faça alguém dizer a palavra "abacaxi" sem você dizer antes.', audience: 'todos' },
  { text: 'Troque dois objetos de lugar na mesa sem ninguém perceber.', audience: 'todos' },
  { text: 'Consiga que alguém elogie sua roupa espontaneamente.', audience: 'todos' },
  { text: 'Faça alguém contar uma história da infância.', audience: 'adulto' },
  { text: 'Convença alguém a trocar de cadeira com você sem explicar o motivo.', audience: 'todos' },
  { text: 'Faça três pessoas rirem ao mesmo tempo com uma frase só.', audience: 'todos' },
  { text: 'Descubra o filme favorito de alguém e faça a pessoa imitar uma cena.', audience: 'todos' },
  { text: 'Faça alguém dizer "na minha época" sem você puxar o assunto.', audience: 'adulto' },
  { text: 'Entregue um copo de água para alguém sem a pessoa pedir.', audience: 'crianca' },
  { text: 'Faça um adulto imitar um animal.', audience: 'crianca' },
  { text: 'Consiga um abraço de alguém que você não abraçou hoje.', audience: 'todos' },
  { text: 'Faça alguém cantarolar um trecho de música sem perceber.', audience: 'todos' },
  { text: 'Troque de gorro/chapéu com alguém por pelo menos 5 minutos.', audience: 'todos' },
  { text: 'Faça alguém mostrar uma foto antiga no celular.', audience: 'adulto' },
  { text: 'Convença alguém a fazer um brinde improvisado.', audience: 'adulto' },
  { text: 'Esconda um guardanapo dobrado no bolso de alguém sem ser pego.', audience: 'todos' },
];

const GAME_CAPS = {
  quem_sou_eu: 20, tabu: 20, mais_provavel: 5, duas_verdades: 10,
  emoji_filme: 20, bingo: 30, reacao: 10, caca_foto: 30,
};
const GAME_NAMES = {
  quem_sou_eu: 'Quem sou eu?', tabu: 'Tabu da Família', mais_provavel: 'Quem é mais provável?',
  duas_verdades: 'Duas verdades e uma mentira', emoji_filme: 'Emoji Filme',
  bingo: 'Bingo da Família', reacao: 'Reação Relâmpago', caca_foto: 'Caça-Foto',
};

function awardPoints(person, points, reason, origin, opts = {}) {
  // Correção da armadilha nº 2: sem time, o ponto NÃO some em silêncio.
  if (!person.teamId || !teamById(person.teamId)) {
    const pending = { id: id(), personId: person.id, personName: person.name, points, reason, origin, at: Date.now() };
    state.pendingPoints.push(pending);
    return { pending: true, warning: `Sem times sorteados: ${points} ponto(s) de ${person.name} ficaram PENDENTES para o anfitrião aplicar depois. Nada foi descartado.` };
  }
  const team = teamById(person.teamId);
  team.points += points;
  state.scoreEntries.unshift({ id: id(), teamId: team.id, personId: person.id, value: points, reason, origin, at: Date.now() });
  if (opts.secret) {
    // Missão secreta: motivo completo só para o anfitrião; no telão e para
    // participantes entra só a contagem, com texto neutro.
    feed(`${person.name} fez ${points} ponto(s) para ${team.name} — ${reason}`, 'host');
    feed(`${person.name} fez ${points} ponto(s) para ${team.name} — conquista da festa 🎉`);
  } else {
    feed(`${person.name} fez ${points} ponto(s) para ${team.name} — ${reason}`);
  }
  return { pending: false, team: team.name };
}

// ---------- visibilidade por papel ----------
function publicState(role, personId) {
  const s = state;
  const me = personId ? personById(personId) : null;
  const out = {
    party: s.party ? { name: s.party.name, phase: s.party.phase, code: role === 'host' ? s.party.code : undefined } : null,
    people: s.people.map((p) => ({
      id: p.id, name: p.name, type: p.type, teamId: p.teamId, present: p.present,
      rosterId: p.rosterId || null, house: p.house || null, note: p.note || null, role: p.role || null,
      ...(role === 'host' ? { personalCode: p.personalCode, preRegistered: p.preRegistered, missionDone: p.missionDone } : {}),
    })),
    // Telão/participante: só a contagem de presentes por casa (sem lista
    // de quem falta, sem nada privado). Anfitrião recebe a lista inteira.
    houses: housesView(),
    ...(role === 'host' ? { roster: rosterView() } : {}),
    teams: s.teams,
    // Motivo de missão secreta nunca sai para telão/participante (inclusive
    // registros antigos já persistidos): vira texto neutro, contagem intacta.
    scoreEntries: s.scoreEntries.slice(0, 30).map((e) =>
      role === 'host' || !SECRET_RE.test(e.reason || '') ? e : { ...e, reason: 'Conquista da festa' }),
    // Feed: evento 'host' e qualquer texto legado de missão secreta só
    // aparecem para o anfitrião autenticado.
    feed: s.feed.filter((f) => role === 'host' || (f.audience !== 'host' && !SECRET_RE.test(f.text || ''))),
    polls: s.polls.map((poll) => ({
      id: poll.id, question: poll.question, options: poll.options, status: poll.status,
      counts: poll.options.map((o) => Object.values(poll.votes).filter((v) => v === o.id).length),
      totalVotes: Object.keys(poll.votes).length,
      myVote: me ? poll.votes[me.id] || null : null,
      ...(role === 'host' ? { votes: poll.votes } : {}),
    })),
    rounds: s.rounds.map((r) => ({
      id: r.id, type: r.type, title: r.title, question: r.question, options: r.options,
      status: r.status, totalAnswers: Object.keys(r.answers).length,
      myAnswer: me ? r.answers[me.id] || null : null,
      correctOption: r.status === 'closed' || role === 'host' ? r.correctOption : undefined,
      counts: r.options.map((o) => Object.values(r.answers).filter((v) => v === o.id).length),
    })),
    bugiganga: {
      started: s.bugiganga.started,
      gifts: s.bugiganga.gifts.map((g) => ({
        id: g.id, pool: g.pool, broughtBy: g.broughtBy, ownerId: g.ownerId,
        description: g.opened ? g.description : null, opened: g.opened, steals: g.steals,
      })),
      order: s.bugiganga.order, turn: s.bugiganga.turn,
    },
    impostor: s.impostor
      ? {
          active: true, revealed: s.impostor.revealed,
          impostorId: s.impostor.revealed || role === 'host' ? s.impostor.impostorId : undefined,
          // palavra secreta: todos veem, menos o impostor; telão nunca vê antes da revelação
          word: role === 'host' || s.impostor.revealed || (me && me.id !== s.impostor.impostorId) ? s.impostor.word : undefined,
          iAmImpostor: me ? me.id === s.impostor.impostorId && !s.impostor.revealed : undefined,
          totalVotes: Object.keys(s.impostor.votes).length,
          myVote: me ? s.impostor.votes[me.id] || null : null,
        }
      : null,
    truths: s.truths.map((t) => ({
      id: t.id, personId: t.personId, personName: t.personName, statements: t.statements,
      revealed: t.revealed, lieIndex: t.revealed || role === 'host' || (me && me.id === t.personId) ? t.lieIndex : undefined,
      totalVotes: Object.keys(t.votes).length, myVote: me ? t.votes[me.id] || null : null,
    })),
  };
  if (role === 'host') {
    out.missions = s.missions.map((m) => ({ ...m, personName: personById(m.personId)?.name }));
    out.pendingPoints = s.pendingPoints;
    out.pushSubscribers = (s.push?.subscriptions || []).length; // só a contagem
  }
  if (me) {
    const mission = s.missions.find((m) => m.personId === me.id);
    out.me = {
      id: me.id, name: me.name, type: me.type, teamId: me.teamId,
      rosterId: me.rosterId || null, house: me.house || null, note: me.note || null, role: me.role || null,
      mission: mission ? { text: mission.text, done: mission.done } : null,
    };
  }
  return out;
}

// ---------- app ----------
const app = express();
app.use(express.json({ limit: '256kb' }));
// Ícones PNG embutidos (ver icons.js): servidos antes do estático para a
// produção funcionar mesmo sem os arquivos .png no repositório.
const ICONS = require('./icons');
app.get(Object.keys(ICONS), (req, res) => {
  res.type('image/png').set('Cache-Control', 'public, max-age=86400')
    .send(Buffer.from(ICONS[req.path], 'base64'));
});
app.use(express.static(path.join(__dirname, 'public')));

app.get('/healthz', (req, res) => res.json({ ok: true }));
app.get('/api/status', (req, res) => res.json({ partyExists: !!state.party }));

function auth(req) {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  return verifyToken(t);
}
function requireHost(req, res) {
  const a = auth(req);
  if (!a || a.role !== 'host') { res.status(401).json({ error: 'Sessão de anfitrião inválida. Entre com o PIN.' }); return null; }
  return a;
}
function requireParticipant(req, res) {
  const a = auth(req);
  if (!a || a.role !== 'participant' || !personById(a.personId)) {
    res.status(401).json({ error: 'Sessão de participante inválida. Entre de novo com o código da festa.' });
    return null;
  }
  return a;
}

// ---------- notificações push (Web Push / VAPID) ----------
// Chaves: variáveis de ambiente têm prioridade; senão, geradas uma única
// vez e guardadas no estado privado persistido (Supabase). Se a chave
// trocasse, todas as inscrições antigas morreriam — por isso persistência.
const webpush = require('web-push');
function ensurePush() {
  if (!state.push || typeof state.push !== 'object') state.push = { vapid: null, subscriptions: [] };
  if (!Array.isArray(state.push.subscriptions)) state.push.subscriptions = [];
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    state.push.vapid = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else if (!state.push.vapid) {
    state.push.vapid = webpush.generateVAPIDKeys();
    save();
    console.log('Chaves VAPID geradas e persistidas no estado privado.');
  }
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'https://delfesta.onrender.com/',
    state.push.vapid.publicKey,
    state.push.vapid.privateKey
  );
}
// Envio isolado para teste: com PUSH_MOCK_FILE definido, grava o que
// enviaria num arquivo em vez de falar com o serviço de push real.
// Endpoint contendo "gone" simula inscrição morta (410) no mock.
const pushMockSeen = new Map();
async function sendPush(sub, payload) {
  if (process.env.PUSH_MOCK_FILE) {
    // "gone" no endpoint: primeira entrega ok, depois 410 (inscrição morta).
    const seen = (pushMockSeen.get(sub.endpoint) || 0) + 1;
    pushMockSeen.set(sub.endpoint, seen);
    if (String(sub.endpoint).includes('gone') && seen > 1) {
      const err = new Error('Gone'); err.statusCode = 410; throw err;
    }
    fs.appendFileSync(process.env.PUSH_MOCK_FILE,
      JSON.stringify({ endpoint: sub.endpoint, payload }) + '\n');
    return { statusCode: 201 };
  }
  return webpush.sendNotification(
    { endpoint: sub.endpoint, keys: sub.keys },
    JSON.stringify(payload),
    { TTL: 3600, urgency: 'high' }
  );
}
async function pushToAll(payload) {
  ensurePush();
  let sent = 0, failed = 0;
  const dead = [];
  for (const sub of state.push.subscriptions) {
    try { await sendPush(sub, payload); sent += 1; }
    catch (e) {
      failed += 1;
      if (e.statusCode === 404 || e.statusCode === 410) dead.push(sub.endpoint);
    }
  }
  if (dead.length) {
    state.push.subscriptions = state.push.subscriptions.filter((s) => !dead.includes(s.endpoint));
    save();
  }
  return { sent, failed, removed: dead.length, total: state.push.subscriptions.length };
}

app.get('/api/push/public-key', (req, res) => {
  ensurePush();
  res.json({ publicKey: state.push.vapid.publicKey });
});

app.post('/api/push/subscribe', async (req, res) => {
  ensurePush();
  const sub = (req.body || {}).subscription || {};
  const endpoint = String(sub.endpoint || '');
  const keys = sub.keys || {};
  let url;
  try { url = new URL(endpoint); } catch { url = null; }
  if (!url || url.protocol !== 'https:' || endpoint.length > 1024 ||
      typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string' ||
      keys.p256dh.length > 256 || keys.auth.length > 128) {
    return res.status(400).json({ error: 'Inscrição de notificação inválida.' });
  }
  const a = auth(req);
  const personId = a && a.role === 'participant' ? a.personId : null;
  const existing = state.push.subscriptions.find((s) => s.endpoint === endpoint);
  if (existing) {
    if (personId) existing.personId = personId;
    save();
    return res.json({ ok: true, already: true });
  }
  const record = {
    endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth },
    personId, role: a ? a.role : 'guest', at: Date.now(),
  };
  state.push.subscriptions.push(record);
  save();
  // Boas-vindas na hora: a prova de que funcionou, logo após instalar/ativar.
  let welcomeSent = false;
  try {
    await sendPush(record, {
      title: 'Você entrou pro Delfesta 🎉',
      body: 'Pronto! Os avisos da festa chegam por aqui. Até o dia 25!',
      url: '/',
    });
    welcomeSent = true;
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) {
      state.push.subscriptions = state.push.subscriptions.filter((s) => s.endpoint !== endpoint);
      save();
    }
    console.error('Push de boas-vindas falhou:', e.statusCode || e.message);
  }
  res.json({ ok: true, welcomeSent });
});

app.post('/api/push/unsubscribe', (req, res) => {
  ensurePush();
  const endpoint = String((req.body || {}).endpoint || '');
  state.push.subscriptions = state.push.subscriptions.filter((s) => s.endpoint !== endpoint);
  save();
  res.json({ ok: true });
});

// Broadcast: só o anfitrião dispara aviso para todos os inscritos.
app.post('/api/host/push-broadcast', async (req, res) => {
  if (!requireHost(req, res)) return;
  const title = String((req.body || {}).title || 'Delfesta 🎉').slice(0, 80);
  const body = String((req.body || {}).body || '').trim().slice(0, 240);
  if (!body) return res.status(400).json({ error: 'Escreva o texto do aviso.' });
  const result = await pushToAll({ title, body, url: '/' });
  res.json({ ok: true, ...result });
});

// rate limit simples de login do anfitrião (por IP + trava global)
const loginAttempts = new Map();
let hostLockUntil = 0;
let hostFailures = 0;

app.post('/api/host/setup', (req, res) => {
  if (state.party) return res.status(409).json({ error: 'A festa já existe. Entre com o PIN.' });
  const { pin, pinConfirm, partyName } = req.body || {};
  if (!/^\d{4,8}$/.test(String(pin || ''))) return res.status(400).json({ error: 'PIN deve ter de 4 a 8 dígitos.' });
  // Correção da armadilha nº 1: confirmação dupla do PIN na criação.
  if (String(pin) !== String(pinConfirm)) return res.status(400).json({ error: 'PIN e confirmação não batem. Digite de novo.' });
  const salt = crypto.randomBytes(16).toString('hex');
  state.party = {
    name: String(partyName || 'Festa da família').slice(0, 80),
    code: digits(6), phase: 'preparacao',
    pinSalt: salt, pinHash: hashPin(pin, salt), createdAt: Date.now(),
  };
  feed(`Festa "${state.party.name}" criada!`);
  save();
  res.json({ token: makeToken({ role: 'host' }), partyCode: state.party.code });
});

app.post('/api/host/login', (req, res) => {
  if (!state.party) return res.status(404).json({ error: 'Nenhuma festa criada ainda. Crie a festa primeiro.' });
  const now = Date.now();
  const ip = req.ip || 'local';
  const attempts = (loginAttempts.get(ip) || []).filter((ts) => now - ts < 60_000);
  if (attempts.length >= 10 || now < hostLockUntil) {
    return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto e tente de novo.' });
  }
  const { pin } = req.body || {};
  const ok = crypto.timingSafeEqual(
    Buffer.from(hashPin(pin || '', state.party.pinSalt)),
    Buffer.from(state.party.pinHash)
  );
  if (!ok) {
    attempts.push(now);
    loginAttempts.set(ip, attempts);
    hostFailures += 1;
    if (hostFailures >= 5) { hostLockUntil = now + 60_000; hostFailures = 0; }
    return res.status(401).json({ error: 'PIN incorreto.' });
  }
  hostFailures = 0;
  loginAttempts.delete(ip);
  res.json({ token: makeToken({ role: 'host' }), partyCode: state.party.code });
});

// Lista oficial para a tela de entrada: exige o código da festa (a lista
// de nomes da família não fica pública para a internet inteira). Devolve
// nome/casa/apelido e quem já entrou — nunca código pessoal de ninguém.
app.post('/api/roster', (req, res) => {
  if (!state.party) return res.status(404).json({ error: 'A festa ainda não foi criada pelo anfitrião.' });
  const { partyCode } = req.body || {};
  if (String(partyCode || '').trim() !== state.party.code) {
    return res.status(401).json({ error: 'Código da festa incorreto.' });
  }
  res.json({ guests: rosterView(), houses: housesView() });
});

app.post('/api/join', (req, res) => {
  if (!state.party) return res.status(404).json({ error: 'A festa ainda não foi criada pelo anfitrião.' });
  const { partyCode, name, type, personalCode, rosterId } = req.body || {};
  if (String(partyCode || '').trim() !== state.party.code) {
    return res.status(401).json({ error: 'Código da festa incorreto.' });
  }
  // Caminho principal: escolher o próprio nome na lista oficial. Nome
  // digitado que bate com um convidado da lista cai no mesmo caminho,
  // para não duplicar a pessoa fora da lista.
  let guest = rosterId ? rosterEntry(String(rosterId)) : null;
  if (rosterId && !guest) return res.status(400).json({ error: 'Convidado não encontrado na lista.' });
  const cleanName = String(name || '').trim().slice(0, 40);
  if (!guest && cleanName) {
    guest = rosterGuests().find((g) => g.name.toLowerCase() === cleanName.toLowerCase()) || null;
  }
  if (!guest && !cleanName) return res.status(400).json({ error: 'Escolha seu nome na lista (ou informe seu nome).' });
  if (guest && guest.noApp) {
    return res.status(400).json({ error: `${guest.name} participa com a Bianca e o Max — não precisa entrar pelo app. 👶` });
  }

  let person = guest
    ? personByRoster(guest.id)
    : state.people.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());
  if (person) {
    // Nome já entrou: aviso + código pessoal. Ninguém pega o nome de
    // outro sem o código (missão secreta é privada); se a pessoa errou
    // de nome, volta e escolhe o dela; se travou, o anfitrião libera.
    if (person.personalCode && String(personalCode || '') !== person.personalCode) {
      return res.status(401).json({
        error: `"${person.name}" já entrou na festa. Se é você voltando, informe seu código pessoal de 4 dígitos. Se não é você, volte e escolha o seu nome. Travou? O anfitrião libera o nome no painel.`,
        needsPersonalCode: true, taken: true,
      });
    }
  } else if (guest) {
    person = {
      id: id(), name: guestName(guest), type: guestType(guest),
      teamId: null, personalCode: digits(4), preRegistered: true, present: true,
      missionId: null, missionDone: false, isImpostor: false,
      rosterId: guest.id, house: guest.house, note: guest.note || null, role: guest.role || null, rosterClaimed: true,
    };
    state.people.push(person);
    feed(`${person.name} (Casa ${guest.house}) entrou na festa 🎉`);
  } else {
    person = {
      id: id(), name: cleanName, type: type === 'crianca' ? 'crianca' : 'adulto',
      teamId: null, personalCode: digits(4), preRegistered: false, present: true,
      missionId: null, missionDone: false, isImpostor: false,
      rosterId: null, house: null, note: null, role: null,
    };
    state.people.push(person);
    feed(`${person.name} entrou na festa 🎉`);
  }
  person.present = true;
  save();
  res.json({ token: makeToken({ role: 'participant', personId: person.id }), personId: person.id, personalCode: person.personalCode });
});

app.get('/api/state', (req, res) => {
  const a = auth(req);
  const role = a ? a.role : 'telao';
  res.json(publicState(role, a && a.personId));
});

// ---------- ações do anfitrião ----------
app.post('/api/host/action', (req, res) => {
  if (!requireHost(req, res)) return;
  const { action, ...p } = req.body || {};
  const done = (extra = {}) => { save(); res.json({ ok: true, ...extra }); };
  const fail = (msg) => res.status(400).json({ error: msg });

  switch (action) {
    case 'setPhase': {
      if (!['preparacao', 'em_andamento', 'premiacao', 'encerrada'].includes(p.phase)) return fail('Fase inválida.');
      state.party.phase = p.phase;
      if (p.phase === 'premiacao') feed('🏆 Hora da premiação!');
      return done();
    }
    case 'addPerson': {
      const name = String(p.name || '').trim().slice(0, 40);
      if (!name) return fail('Informe o nome.');
      if (state.people.some((x) => x.name.toLowerCase() === name.toLowerCase())) return fail('Já existe alguém com esse nome.');
      // Nome que é da lista oficial entra vinculado à casa dela.
      const guest = rosterGuests().find((g) => g.name.toLowerCase() === name.toLowerCase()) || null;
      const person = {
        id: id(), name: guest ? guestName(guest) : name,
        type: guest ? guestType(guest) : (p.type === 'crianca' ? 'crianca' : 'adulto'), teamId: null,
        personalCode: digits(4), preRegistered: true, present: false,
        missionId: null, missionDone: false, isImpostor: false,
        rosterId: guest ? guest.id : null, house: guest ? guest.house : null,
        note: guest ? (guest.note || null) : null, role: guest ? (guest.role || null) : null, rosterClaimed: false,
      };
      state.people.push(person);
      return done({ person: { id: person.id, personalCode: person.personalCode } });
    }
    case 'setGuestType': {
      // Adulto/criança editável pelo anfitrião (Daniel ainda vai dizer
      // quem são as crianças). Vale antes ou depois de a pessoa entrar e
      // alimenta pool da bugiganga, missões e sorteio de times.
      const guest = rosterEntry(String(p.rosterId || ''));
      const person = p.personId ? personById(p.personId) : (guest ? personByRoster(guest.id) : null);
      if (!guest && !person) return fail('Convidado não encontrado.');
      const type = p.type === 'crianca' ? 'crianca' : 'adulto';
      if (guest) ensureRoster().types[guest.id] = type;
      if (person) {
        person.type = type;
        // Presente já cadastrado muda de pool junto.
        for (const gift of state.bugiganga.gifts) {
          if (gift.broughtBy === person.id) gift.pool = type === 'crianca' ? 'criancas' : 'adultos';
        }
      }
      return done({ type });
    }
    case 'setGuestName': {
      // Corrige o nome de exibição de um convidado da lista (ex.: quando
      // souberem o nome do namorado da Maria Luiza), sem novo deploy.
      const guest = rosterEntry(String(p.rosterId || ''));
      if (!guest) return fail('Convidado não encontrado.');
      const name = String(p.name || '').trim().slice(0, 40);
      if (!name) return fail('Informe o nome.');
      ensureRoster().names[guest.id] = name;
      const person = personByRoster(guest.id);
      if (person) person.name = name;
      return done({ name });
    }
    case 'addGuest': {
      // Daniel ainda vai conferir se falta alguém: anfitrião adiciona
      // convidado à lista oficial sem precisar de código/deploy.
      const name = String(p.name || '').trim().slice(0, 40);
      if (!name) return fail('Informe o nome do convidado.');
      if (rosterGuests().some((g) => g.name.toLowerCase() === name.toLowerCase())) {
        return fail('Já existe um convidado com esse nome na lista.');
      }
      const house = Math.min(99, Math.max(1, Math.trunc(Number(p.house) || 1)));
      const guest = {
        id: 'extra-' + id(), name, house,
        type: p.type === 'crianca' ? 'crianca' : 'adulto',
        note: String(p.note || '').trim().slice(0, 60),
        noApp: !!p.noApp,
      };
      ensureRoster().added.push(guest);
      return done({ guest });
    }
    case 'removeGuest': {
      const guest = rosterEntry(String(p.rosterId || ''));
      if (!guest) return fail('Convidado não encontrado.');
      const r = ensureRoster();
      r.added = r.added.filter((g) => g.id !== guest.id);
      if (!r.removed.includes(guest.id)) r.removed.push(guest.id);
      // Quem já tinha entrado continua na festa como participante comum.
      const person = personByRoster(guest.id);
      if (person) { person.rosterId = null; person.rosterClaimed = false; }
      return done({ removed: guest.name });
    }
    case 'includeGuestInGames': {
      // Dom (bebê sem app) só entra nas brincadeiras se o anfitrião
      // incluir manualmente: vira pessoa do pool de criança da
      // bugiganga, sem present (não conta como "entrou", sem missão).
      const guest = rosterEntry(String(p.rosterId || ''));
      if (!guest) return fail('Convidado não encontrado.');
      let person = personByRoster(guest.id);
      if (!person) {
        person = {
          id: id(), name: guest.name, type: guest.type, teamId: null,
          personalCode: digits(4), preRegistered: true, present: false,
          missionId: null, missionDone: false, isImpostor: false,
          rosterId: guest.id, house: guest.house, note: guest.note || null,
          role: guest.role || null, rosterClaimed: false, inGames: true,
        };
        state.people.push(person);
      } else {
        person.inGames = p.include !== false;
      }
      return done({ inGames: !!person.inGames, personId: person.id });
    }
    case 'releaseGuest': {
      // Libera um nome da lista: apaga a entrada atual (pessoa + missão)
      // para o convidado certo entrar de novo com código pessoal novo.
      const guest = rosterEntry(String(p.rosterId || ''));
      const person = p.personId ? personById(p.personId) : (guest ? personByRoster(guest.id) : null);
      if (!person) return fail('Esse nome ainda não entrou — nada para liberar.');
      state.people = state.people.filter((x) => x.id !== person.id);
      state.missions = state.missions.filter((m) => m.personId !== person.id);
      if (state.push) {
        for (const sub of state.push.subscriptions || []) {
          if (sub.personId === person.id) sub.personId = null;
        }
      }
      feed(`${person.name} saiu da lista de presentes (nome liberado pelo anfitrião).`, 'host');
      return done({ released: person.name });
    }
    case 'removePerson': {
      state.people = state.people.filter((x) => x.id !== p.personId);
      state.missions = state.missions.filter((m) => m.personId !== p.personId);
      return done();
    }
    case 'createTeams': {
      const names = (Array.isArray(p.names) && p.names.length ? p.names : ['Time Vermelho', 'Time Azul'])
        .map((n) => String(n).slice(0, 30)).slice(0, 8);
      const colors = ['#e63946', '#457b9d', '#2a9d8f', '#e9c46a', '#9b5de5', '#f15bb5', '#00bbf9', '#fb8500'];
      state.teams = names.map((name, i) => ({ id: id(), name, color: colors[i % colors.length], points: 0 }));
      return done();
    }
    case 'drawTeams': {
      if (!state.teams.length) return fail('Crie os times primeiro.');
      // Mistura adultos e crianças: embaralha cada grupo e distribui em rodízio.
      // Só quem entrou de verdade: convidado da lista que ainda não
      // tocou no nome não é participante e não entra no sorteio.
      const adults = shuffle(state.people.filter((x) => x.present && x.type === 'adulto'));
      const kids = shuffle(state.people.filter((x) => x.present && x.type === 'crianca'));
      if (!adults.length && !kids.length) return fail('Ninguém entrou ainda. Convidados precisam tocar no nome na entrada primeiro.');
      [...adults, ...kids].forEach((person, i) => { person.teamId = state.teams[i % state.teams.length].id; });
      feed('Times sorteados! 🎲');
      return done();
    }
    case 'assignTeam': {
      const person = personById(p.personId);
      if (!person) return fail('Pessoa não encontrada.');
      person.teamId = p.teamId && teamById(p.teamId) ? p.teamId : null;
      return done();
    }
    case 'addPoints': {
      const team = teamById(p.teamId);
      const value = Math.trunc(Number(p.value) || 0);
      if (!team || !value) return fail('Informe time e valor (pode ser negativo).');
      team.points += value;
      state.scoreEntries.unshift({ id: id(), teamId: team.id, personId: p.personId || null, value, reason: String(p.reason || 'Lançamento do anfitrião').slice(0, 80), origin: 'anfitriao', at: Date.now() });
      feed(`${team.name} ${value > 0 ? '+' : ''}${value} ponto(s) — ${p.reason || 'anfitrião'}`);
      return done();
    }
    case 'applyPendingPoints': {
      const pending = state.pendingPoints.find((x) => x.id === p.pendingId);
      if (!pending) return fail('Ponto pendente não encontrado.');
      const person = personById(pending.personId);
      if (!person || !person.teamId) return fail('A pessoa ainda não tem time. Sorteie/atribua os times antes de aplicar.');
      state.pendingPoints = state.pendingPoints.filter((x) => x.id !== pending.id);
      const r = awardPoints(person, pending.points, pending.reason, pending.origin, { secret: SECRET_RE.test(pending.reason || '') });
      return done(r);
    }
    case 'discardPendingPoints': {
      state.pendingPoints = state.pendingPoints.filter((x) => x.id !== p.pendingId);
      return done();
    }
    case 'distributeMissions': {
      const targets = state.people.filter((x) => x.present && !state.missions.some((m) => m.personId === x.id));
      if (!targets.length) return fail('Ninguém presente sem missão. Convidados precisam entrar no app primeiro.');
      const used = new Set(state.missions.map((m) => m.text));
      let count = 0;
      for (const person of targets) {
        const pool = shuffle(MISSION_POOL.filter((m) =>
          (m.audience === 'todos' || m.audience === person.type) && !used.has(m.text)));
        const chosen = pool[0] || shuffle(MISSION_POOL.filter((m) => m.audience === 'todos' || m.audience === person.type))[0];
        if (!chosen) continue;
        used.add(chosen.text);
        const mission = { id: id(), text: chosen.text, audience: chosen.audience, personId: person.id, done: false };
        state.missions.push(mission);
        person.missionId = mission.id;
        count += 1;
      }
      // Silêncio: nada no feed/telão — ninguém sabe que todo mundo tem uma.
      return done({ distributed: count });
    }
    case 'markMissionDone': {
      const mission = state.missions.find((m) => m.id === p.missionId);
      if (!mission) return fail('Missão não encontrada.');
      mission.done = true;
      const person = personById(mission.personId);
      if (person) {
        person.missionDone = true;
        const points = Math.trunc(Number(p.points ?? 10));
        if (points) return done(awardPoints(person, points, 'Missão secreta cumprida', 'anfitriao', { secret: true }));
      }
      return done();
    }
    case 'createPoll': {
      const options = (Array.isArray(p.options) ? p.options : []).map((o) => String(o).slice(0, 60)).filter(Boolean);
      if (!p.question || options.length < 2) return fail('Votação precisa de pergunta e pelo menos 2 opções.');
      const poll = { id: id(), question: String(p.question).slice(0, 120), options: options.map((label) => ({ id: id(), label })), status: 'open', votes: {} };
      state.polls.unshift(poll);
      feed(`🗳️ Votação aberta: ${poll.question}`);
      return done({ pollId: poll.id });
    }
    case 'closePoll': {
      const poll = state.polls.find((x) => x.id === p.pollId);
      if (!poll) return fail('Votação não encontrada.');
      poll.status = p.reveal ? 'revealed' : 'closed';
      if (p.reveal) feed(`🗳️ Resultado revelado: ${poll.question}`);
      return done();
    }
    case 'createRound': {
      if (!['quiz', 'mimica', 'karaoke'].includes(p.type)) return fail('Tipo de rodada inválido.');
      const options = (Array.isArray(p.options) ? p.options : []).map((o) => String(o).slice(0, 60)).filter(Boolean);
      const round = {
        id: id(), type: p.type, title: String(p.title || p.type).slice(0, 80),
        question: String(p.question || '').slice(0, 200),
        options: options.map((label) => ({ id: id(), label })),
        correctOption: null, status: 'open', answers: {}, points: Math.trunc(Number(p.points ?? 10)),
      };
      if (p.type === 'quiz' && p.correctIndex != null && round.options[p.correctIndex]) {
        round.correctOption = round.options[p.correctIndex].id;
      }
      state.rounds.unshift(round);
      feed(`🎤 Rodada aberta: ${round.title}`);
      return done({ roundId: round.id });
    }
    case 'closeRound': {
      const round = state.rounds.find((x) => x.id === p.roundId);
      if (!round) return fail('Rodada não encontrada.');
      round.status = 'closed';
      const results = [];
      if (round.type === 'quiz' && round.correctOption) {
        for (const [personId, optionId] of Object.entries(round.answers)) {
          if (optionId === round.correctOption) {
            const person = personById(personId);
            if (person) results.push({ person: person.name, ...awardPoints(person, round.points, `Quiz — ${round.title}`, 'anfitriao') });
          }
        }
      }
      feed(`🎤 Rodada encerrada: ${round.title}`);
      return done({ results });
    }
    case 'startImpostor': {
      const word = String(p.word || '').trim().slice(0, 60);
      if (!word) return fail('Informe a palavra secreta.');
      const candidates = state.people.filter((x) => x.present && x.type === 'adulto');
      const impostorPerson = p.impostorId ? personById(p.impostorId) : shuffle(candidates)[0];
      if (!impostorPerson) return fail('Nenhum adulto presente para ser o impostor.');
      state.people.forEach((x) => { x.isImpostor = x.id === impostorPerson.id; });
      state.impostor = { word, impostorId: impostorPerson.id, revealed: false, votes: {} };
      feed('🕵️ O impostor está entre nós... votem pelo celular!');
      return done({ impostorName: impostorPerson.name });
    }
    case 'revealImpostor': {
      if (!state.impostor) return fail('Nenhum impostor ativo.');
      state.impostor.revealed = true;
      const imp = personById(state.impostor.impostorId);
      feed(`🕵️ O impostor era ${imp ? imp.name : '?'}! A palavra era "${state.impostor.word}".`);
      return done();
    }
    case 'revealTruth': {
      const truth = state.truths.find((t) => t.id === p.truthId);
      if (!truth) return fail('Não encontrado.');
      truth.revealed = true;
      const results = [];
      for (const [personId, choice] of Object.entries(truth.votes)) {
        if (Number(choice) === truth.lieIndex) {
          const person = personById(personId);
          if (person) results.push(awardPoints(person, 5, 'Acertou a mentira', 'jogo_celular'));
        }
      }
      return done({ results });
    }
    case 'bugigangaAddGift': {
      const broughtBy = personById(p.broughtBy);
      if (!broughtBy) return fail('Informe quem trouxe o presente.');
      state.bugiganga.gifts.push({
        id: id(), pool: broughtBy.type === 'crianca' ? 'criancas' : 'adultos',
        broughtBy: broughtBy.id, description: String(p.description || 'Bugiganga misteriosa').slice(0, 80),
        opened: false, ownerId: null, steals: 0,
      });
      return done();
    }
    case 'bugigangaStart': {
      const b = state.bugiganga;
      for (const pool of ['adultos', 'criancas']) {
        const type = pool === 'adultos' ? 'adulto' : 'crianca';
        b.order[pool] = shuffle(state.people.filter((x) => (x.present || x.inGames) && x.type === type).map((x) => x.id));
        b.turn[pool] = 0;
      }
      b.started = true;
      feed('🎁 Amigo da Bugiganga começou! Teto de R$ 20, máximo de 2 roubos por presente.');
      return done();
    }
    case 'bugigangaPick': {
      const gift = state.bugiganga.gifts.find((g) => g.id === p.giftId);
      const person = personById(p.personId);
      if (!gift || !person) return fail('Presente ou pessoa não encontrado.');
      if (gift.opened) return fail('Esse presente já foi aberto — use roubar.');
      gift.opened = true;
      gift.ownerId = person.id;
      feed(`🎁 ${person.name} abriu: ${gift.description}`);
      return done();
    }
    case 'bugigangaSteal': {
      const gift = state.bugiganga.gifts.find((g) => g.id === p.giftId);
      const person = personById(p.personId);
      if (!gift || !person) return fail('Presente ou pessoa não encontrado.');
      if (!gift.opened) return fail('Presente fechado não se rouba — se escolhe.');
      if (gift.ownerId === person.id) return fail('Não dá para roubar o próprio presente.');
      if (gift.steals >= 2) return fail('Esse presente já foi roubado 2 vezes: fica com o dono atual.');
      const previous = personById(gift.ownerId);
      gift.ownerId = person.id;
      gift.steals += 1;
      feed(`🎁 ${person.name} ROUBOU "${gift.description}" de ${previous ? previous.name : '?'} (${gift.steals}/2 roubos)`);
      return done();
    }
    case 'bugigangaNextTurn': {
      const pool = p.pool === 'criancas' ? 'criancas' : 'adultos';
      state.bugiganga.turn[pool] = Math.min(state.bugiganga.turn[pool] + 1, state.bugiganga.order[pool].length);
      return done();
    }
    case 'resetParty': {
      const party = state.party;
      const push = state.push; // inscrições e chaves VAPID sobrevivem à nova festa
      const roster = ensureRoster(); // marcações adulto/criança e nomes corrigidos também
      state = emptyState();
      state.push = push;
      state.roster = roster;
      state.party = { ...party, code: digits(6), phase: 'preparacao' };
      feed('Nova festa, novo código. Bora! 🎉');
      return done({ partyCode: state.party.code });
    }
    default:
      return fail('Ação desconhecida.');
  }
});

// ---------- ações do participante ----------
app.post('/api/participant/action', (req, res) => {
  const a = requireParticipant(req, res);
  if (!a) return;
  const me = personById(a.personId);
  const { action, ...p } = req.body || {};
  const done = (extra = {}) => { save(); res.json({ ok: true, ...extra }); };
  const fail = (msg) => res.status(400).json({ error: msg });

  switch (action) {
    case 'vote': {
      const poll = state.polls.find((x) => x.id === p.pollId);
      if (!poll || poll.status !== 'open') return fail('Votação fechada ou inexistente.');
      if (!poll.options.some((o) => o.id === p.optionId)) return fail('Opção inválida.');
      poll.votes[me.id] = p.optionId;
      return done();
    }
    case 'answerRound': {
      const round = state.rounds.find((x) => x.id === p.roundId);
      if (!round || round.status !== 'open') return fail('Rodada fechada ou inexistente.');
      if (!round.options.some((o) => o.id === p.optionId)) return fail('Opção inválida.');
      round.answers[me.id] = p.optionId;
      return done();
    }
    case 'voteImpostor': {
      if (!state.impostor || state.impostor.revealed) return fail('Sem votação de impostor aberta.');
      if (!personById(p.targetId)) return fail('Pessoa inválida.');
      state.impostor.votes[me.id] = p.targetId;
      return done();
    }
    case 'createTruth': {
      const statements = (Array.isArray(p.statements) ? p.statements : []).map((s) => String(s).slice(0, 120)).filter(Boolean);
      if (statements.length !== 3 || ![0, 1, 2].includes(Number(p.lieIndex))) {
        return fail('Informe 3 fatos e marque qual é a mentira.');
      }
      const truth = { id: id(), personId: me.id, personName: me.name, statements, lieIndex: Number(p.lieIndex), revealed: false, votes: {} };
      state.truths.unshift(truth);
      feed(`🤥 ${me.name} lançou duas verdades e uma mentira. Votem!`);
      return done({ truthId: truth.id });
    }
    case 'voteTruth': {
      const truth = state.truths.find((t) => t.id === p.truthId);
      if (!truth || truth.revealed) return fail('Já revelado ou inexistente.');
      if (truth.personId === me.id) return fail('Você não vota na sua própria mentira.');
      truth.votes[me.id] = Number(p.choice);
      return done();
    }
    case 'gameResult': {
      const game = String(p.game || '');
      if (!(game in GAME_CAPS)) return fail('Jogo desconhecido.');
      const points = Math.max(0, Math.min(GAME_CAPS[game], Math.trunc(Number(p.points) || 0)));
      if (!points) return done({ points: 0, message: 'Sem pontos dessa vez — joga de novo!' });
      const detail = String(p.detail || '').slice(0, 80);
      const r = awardPoints(me, points, `${GAME_NAMES[game]}${detail ? ' — ' + detail : ''}`, 'jogo_celular');
      return done({ points, ...r });
    }
    case 'missionDone': {
      const mission = state.missions.find((m) => m.personId === me.id);
      if (!mission) return fail('Você não tem missão (ainda).');
      // Só o anfitrião vê: ninguém mais pode saber que missão secreta existe.
      feed(`🕶️ ${me.name} diz que cumpriu a missão secreta. Anfitrião, confirma aí!`, 'host');
      return done({ message: 'Avisado! O anfitrião confirma e lança os pontos.' });
    }
    default:
      return fail('Ação desconhecida.');
  }
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Rota não encontrada.' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

load().then(() => {
  ensurePush();
  app.listen(PORT, '0.0.0.0', () => console.log(`Delfesta rodando em http://0.0.0.0:${PORT}`));
});
