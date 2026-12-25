// Teste de fumaça do Delfesta: sobe o servidor de verdade (porta 3999,
// estado temporário) e exercita os fluxos principais via HTTP.
// Uso: npm test
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const dataFile = path.join(os.tmpdir(), `delfesta-test-${Date.now()}.json`);
const pushMockFile = path.join(os.tmpdir(), `delfesta-push-${Date.now()}.jsonl`);
let passed = 0, failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log('  ✅', name); }
  else { failed++; console.log('  ❌', name, extra); }
}
async function req(method, p, body, token) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  let server;
  async function startServer() {
    server = spawn('node', ['server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, PORT: String(PORT), DATA_FILE: dataFile, SESSION_SECRET: 'test-secret', DATABASE_URL: '', PUSH_MOCK_FILE: pushMockFile },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(BASE + '/healthz'); if (r.ok) return; } catch {}
      await sleep(200);
    }
    throw new Error('servidor de teste não subiu');
  }
  try {
    // Estado antigo (pré 23/12/2026): ceia velha com prato já confirmado
    // pela Tia Sandra (+10 já ganho) — a migração troca a lista sem
    // apagar confirmação nem recompensa.
    fs.writeFileSync(dataFile, JSON.stringify({
      dishes: [
        { id: 'old1', who: 'Tia Sandra', dish: 'Farofa', arrived: false, rosterIds: ['c2-sandra'], confirmedBy: 'p-sandra', confirmedAt: 123 },
        { id: 'old2', who: 'Tia Sandra', dish: 'Pudim', arrived: false, rosterIds: ['c2-sandra'], confirmedBy: 'p-sandra', confirmedAt: 123 },
        { id: 'old3', who: 'Geovanna', dish: 'Batata gratinada', arrived: false, rosterIds: ['c7-geovana'] },
        { id: 'old4', who: 'Bianca', dish: 'Tutu de feijão', arrived: false, rosterIds: ['c5-bianca'] },
        { id: 'old5', who: 'Geovana', dish: 'Salada e mousse de maracujá', arrived: false, addedBy: 'p-geovana', rosterIds: ['c7-geovana'], confirmedBy: 'p-geovana', confirmedAt: 124 },
      ],
      onboardingRewards: { 'c2-sandra': { dishAt: 123, dishMode: 'confirm' } },
    }));
    await startServer();
    const migrated = (await req('GET', '/api/state')).data;
    check('migração ceia 23/12: lista nova exata (12 itens), antigos fora',
      migrated.dishes.length === 12 &&
      migrated.dishes.map((d) => d.who + '|' + d.dish).join(';') ===
        'Tia Sandra|Salpicão;Tia Bia|Tutu;Tia Bia|Bolo;Tia Sônia|Arroz;Tia Sônia|Chester;' +
        'Bianca|Farofa;Bianca|Sobremesa;Sabrina e Lucas|Lombo ou Tender;Daniel e Letícia|Sobremesa;' +
        'Tia Simone|Bebidas;Geovana|Salada;Geovana|Mousse',
      JSON.stringify(migrated.dishes));
    check('migração ceia: confirmação antiga transferida pro prato novo',
      migrated.dishes.find((d) => d.dish === 'Salpicão').confirmed === true &&
      migrated.dishes.filter((d) => d.who === 'Geovana').every((d) => d.confirmed === true));
    check('músicas: playlist de pagode semeada no estado antigo (10, grátis)',
      migrated.music.queue.length === 10 && migrated.music.current === null &&
      migrated.music.queue[0].title === 'Cheia de Manias' &&
      migrated.music.queue.every((q) => q.seed && q.personId === null) &&
      migrated.music.playlist.length === 10 && migrated.music.limitPerPerson === 3,
      JSON.stringify(migrated.music && migrated.music.queue.map((q) => q.title)));
    console.log('Delfesta — smoke test');

    let r = await req('GET', '/healthz');
    check('health check', r.status === 200 && r.data.ok);

    r = await req('POST', '/api/host/setup', { partyName: 'Teste', pin: '1234', pinConfirm: '9999' });
    check('PIN sem confirmação igual é recusado (armadilha 1)', r.status === 400);

    r = await req('POST', '/api/host/setup', { partyName: 'Natal Teste', pin: '1234', pinConfirm: '1234' });
    check('criar festa + PIN (código padrão natal)', r.status === 200 && r.data.token && r.data.partyCode === 'natal', JSON.stringify(r.data));
    let host = r.data.token; const code = r.data.partyCode;

    r = await req('POST', '/api/host/login', { pin: '0000' });
    check('login com PIN errado recusado', r.status === 401);
    r = await req('POST', '/api/host/login', { pin: '1234' });
    check('login do anfitrião', r.status === 200 && r.data.token);

    // código próprio do anfitrião: separado do código da festa
    r = await req('POST', '/api/host/login', { code: 'natal' });
    check('código da festa (natal) NÃO entra no anfitrião', r.status === 401);
    r = await req('POST', '/api/host/login', { code: '1234' });
    check('código próprio do anfitrião entra', r.status === 200 && r.data.token);
    const hostOldSession = r.data.token;
    r = await req('POST', '/api/host/change-code', { currentCode: '0000', newCode: '5678', newCodeConfirm: '5678' }, host);
    check('trocar código com atual errado é recusado', r.status === 401);
    r = await req('POST', '/api/host/change-code', { currentCode: '1234', newCode: '5678', newCodeConfirm: '9999' }, host);
    check('trocar código sem confirmação igual é recusado', r.status === 400);
    r = await req('POST', '/api/host/change-code', { currentCode: '1234', newCode: '5678', newCodeConfirm: '5678' });
    check('trocar código sem sessão de anfitrião é recusado', r.status === 401);
    r = await req('POST', '/api/host/change-code', { currentCode: '1234', newCode: '5678', newCodeConfirm: '5678' }, host);
    check('trocar código do anfitrião funciona e devolve sessão nova', r.status === 200 && r.data.token);
    const hostNewSession = r.data.token;
    r = await req('GET', '/api/state', null, hostOldSession);
    check('sessão antiga de anfitrião cai após a troca', !(r.data.party && r.data.party.code));
    r = await req('GET', '/api/state', null, hostNewSession);
    check('sessão de quem trocou continua logada', r.data.party && r.data.party.code === 'natal');
    r = await req('POST', '/api/host/login', { code: '1234' });
    check('código antigo não entra mais', r.status === 401);
    r = await req('POST', '/api/host/login', { code: '5678' });
    check('código novo entra', r.status === 200 && r.data.token);
    // volta pro código de teste usado no resto da suíte
    r = await req('POST', '/api/host/change-code', { currentCode: '5678', newCode: '1234', newCodeConfirm: '1234' }, hostNewSession);
    check('trocar de volta funciona (suíte segue com 1234)', r.status === 200 && r.data.token);
    host = r.data.token; // sessão vigente após as trocas
    r = await req('GET', '/api/state');
    check('estado público/telão sem código nem hash do anfitrião',
      !JSON.stringify(r.data).includes('pinHash') && !JSON.stringify(r.data).includes('pinSalt'));

    // pré-lançamento: convidado não digita código nenhum; app nasce
    // bloqueado e só o anfitrião libera (24/12 às 22h, sem relógio).
    r = await req('POST', '/api/roster', {});
    check('pré-lançamento: lista de nomes abre sem código', r.status === 200 && r.data.guests.length === 25 && r.data.appLocked === true);
    r = await req('POST', '/api/join', { name: 'Ana', type: 'adulto' });
    check('participante se identifica sem código', r.status === 200 && r.data.token && r.data.appLocked === true && !('personalCode' in r.data));
    const ana = r.data.token;
    const anaId0 = (await req('GET', '/api/state', null, ana)).data.me.id;
    r = await req('POST', '/api/participant/action', { action: 'transfer', toPersonId: anaId0, amount: 1 }, ana);
    check('bloqueado: função da festa negada no servidor', r.status === 423, JSON.stringify(r.data));
    r = await req('POST', '/api/participant/action', { action: 'completeTour' }, ana);
    check('bloqueado: tour só depois da liberação', r.status === 423);
    // liberação individual (24/12/2026): anfitrião abre o app só para uma
    // pessoa específica, sem liberar para todo mundo. Alexander é o exemplo.
    r = await req('POST', '/api/participant/action',
      { action: 'setPersonAppUnlocked', rosterId: 'c1-alexander', unlocked: true }, ana);
    check('liberação individual: participante não se libera', r.status === 423);
    r = await req('POST', '/api/host/action',
      { action: 'setPersonAppUnlocked', rosterId: 'c1-alexander', unlocked: true }, ana);
    check('liberação individual: token de participante não é anfitrião', r.status === 401);
    r = await req('POST', '/api/host/action',
      { action: 'setPersonAppUnlocked', rosterId: 'c5-dom', unlocked: true }, host);
    check('liberação individual: Dom (sem app) não tem o que liberar', r.status === 400);
    r = await req('POST', '/api/host/action',
      { action: 'setPersonAppUnlocked', rosterId: 'c1-alexander', unlocked: true }, host);
    check('liberação individual: anfitrião libera só o Alexander (antes de ele entrar)',
      r.status === 200 && r.data.appUnlocked === true && /só para Alexander/.test(r.data.message || ''),
      JSON.stringify(r.data));
    const hostUnlockState = (await req('GET', '/api/state', null, host)).data;
    check('liberação individual: selo visível só para o anfitrião na lista',
      hostUnlockState.roster.find((g) => g.id === 'c1-alexander').appUnlocked === true &&
      hostUnlockState.roster.find((g) => g.id === 'c7-natan').appUnlocked === false &&
      hostUnlockState.appLocked === true);
    const publicRoster = (await req('POST', '/api/roster', {})).data;
    const anaLockedState = (await req('GET', '/api/state', null, ana)).data;
    const telaoLockedState = (await req('GET', '/api/state')).data;
    check('liberação individual: não vaza para lista pública, participante nem telão',
      !JSON.stringify(publicRoster).includes('appUnlocked') &&
      anaLockedState.me.appUnlocked === false && anaLockedState.me.appLockedForMe === true &&
      !JSON.stringify(anaLockedState).includes('liberado só para Alexander') &&
      !JSON.stringify(telaoLockedState).includes('appUnlocked') &&
      !JSON.stringify(telaoLockedState).includes('liberado só para Alexander'));
    r = await req('POST', '/api/participant/action', { action: 'transfer', toPersonId: anaId0, amount: 1 }, ana);
    check('liberação individual: quem não foi liberado continua bloqueado no servidor', r.status === 423);
    r = await req('POST', '/api/join', { rosterId: 'c1-alexander' });
    check('liberação individual: liberado antes do cadastro já entra no app aberto',
      r.status === 200 && r.data.token && r.data.appLocked === false && r.data.appUnlocked === true,
      JSON.stringify(r.data));
    const alexanderUnlock = r.data.token;
    const alexUnlockState = (await req('GET', '/api/state', null, alexanderUnlock)).data;
    check('liberação individual: global segue bloqueado, só ele está dentro',
      alexUnlockState.appLocked === true && alexUnlockState.me.appUnlocked === true &&
      alexUnlockState.me.appLockedForMe === false);
    r = await req('POST', '/api/participant/action', { action: 'completeTour' }, alexanderUnlock);
    check('liberação individual: função da festa aberta só para ele (tour)', r.status === 200);
    r = await req('POST', '/api/participant/karaoke-search', { query: 'x' }, alexanderUnlock);
    check('liberação individual: busca de karaokê passa do bloqueio (400, não 423)', r.status === 400);
    r = await req('POST', '/api/participant/karaoke-search', { query: 'evidencias' }, ana);
    check('liberação individual: busca de karaokê segue 423 para quem está na espera', r.status === 423);
    r = await req('POST', '/api/host/action',
      { action: 'setPersonAppUnlocked', rosterId: 'c1-alexander', unlocked: false }, host);
    check('liberação individual: anfitrião revoga', r.status === 200 && r.data.appUnlocked === false);
    r = await req('POST', '/api/participant/action', { action: 'transfer', toPersonId: anaId0, amount: 1 }, alexanderUnlock);
    check('liberação individual: revogado volta a bloquear no servidor', r.status === 423);
    check('liberação individual: revogado volta para a espera no estado',
      (await req('GET', '/api/state', null, alexanderUnlock)).data.me.appLockedForMe === true);
    // sobrevive a liberar nome / sair e voltar (chave é o rosterId)
    await req('POST', '/api/host/action',
      { action: 'setPersonAppUnlocked', rosterId: 'c1-alexander', unlocked: true }, host);
    r = await req('POST', '/api/host/action', { action: 'releaseGuest', rosterId: 'c1-alexander' }, host);
    check('liberação individual: liberar nome funciona com liberação ativa', r.status === 200);
    r = await req('POST', '/api/join', { rosterId: 'c1-alexander' });
    check('liberação individual: sobrevive a liberar nome e entrar de novo',
      r.status === 200 && r.data.appLocked === false && r.data.appUnlocked === true);
    await req('POST', '/api/host/action',
      { action: 'setPersonAppUnlocked', rosterId: 'c1-alexander', unlocked: false }, host);
    // limpa a entrada de teste: resto da suíte segue como antes
    await req('POST', '/api/host/action', { action: 'releaseGuest', rosterId: 'c1-alexander' }, host);
    r = await req('POST', '/api/participant/action',
      { action: 'setAvatar', style: 'lorelei', seed: 'ana-teste', bg: 'ffd5dc' }, ana);
    check('bloqueado: criar mini avatar DiceBear funciona', r.status === 200 && r.data.avatar && r.data.avatar.kind === 'dicebear', JSON.stringify(r.data));
    const avRes = await fetch(BASE + '/api/avatar/' + anaId0);
    const avSvg = await avRes.text();
    check('avatar gerado localmente (SVG, sem API de terceiro)',
      avRes.status === 200 && avSvg.includes('<svg') && (avRes.headers.get('content-type') || '').includes('svg'));
    const prevRes = await fetch(BASE + '/api/avatar-preview?style=notionists&seed=x1&bg=b6e3f4');
    check('prévia do criador de avatar gera SVG local',
      prevRes.status === 200 && (await prevRes.text()).includes('<svg'));
    r = await req('POST', '/api/participant/action', { action: 'declareContribution', amount: 3 }, ana);
    check('contribuição abaixo de R$ 5 recusada', r.status === 400);
    r = await req('POST', '/api/participant/action', { action: 'declareContribution', amount: 50 }, ana);
    check('contribuição acima de R$ 20 aceita sem travar', r.status === 200 && r.data.contributions.total === 50, JSON.stringify(r.data));
    r = await req('POST', '/api/participant/action', { action: 'declareContribution', amount: 10 }, ana);
    check('contribuição declarada registra e soma', r.status === 200 && r.data.contributions.total === 10 && r.data.contributions.count === 1, JSON.stringify(r.data));
    r = await req('POST', '/api/participant/action', { action: 'declareContribution', amount: 15 }, ana);
    check('contribuição editável (total acompanha)', r.status === 200 && r.data.contributions.total === 15);
    const anaFeedState = (await req('GET', '/api/state', null, ana)).data;
    check('feed de contribuição leva o autor (avatar ao lado)',
      anaFeedState.feed.some((f) => f.personId === anaId0 && /declarou R\$ 15,00/.test(f.text)));
    check('estado mostra avatar e contribuição no painel',
      anaFeedState.me.avatar && anaFeedState.contributions.list[0].avatar &&
      anaFeedState.me.prelaunch.contribution === 15);
    r = await req('POST', '/api/join', { name: 'Descartável Teste' });
    const descartavel = r.data.token;
    r = await req('POST', '/api/participant/action', { action: 'addDish', dish: 'Prato descartável' }, descartavel);
    check('bloqueado: adicionar prato funciona', r.status === 200);
    await req('POST', '/api/participant/action', { action: 'leaveParty' }, descartavel);
    check('trocar de pessoa apaga o prato que ela adicionou',
      !(await req('GET', '/api/state')).data.dishes.some((d) => d.dish === 'Prato descartável'));
    // carrossel da família: foto só para quem entrou, fora do polling
    const tinyJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==';
    r = await req('POST', '/api/seed-family-photos', { token: 'errado', photo: tinyJpeg });
    check('semente de fotos: token errado recusado', r.status === 401);
    r = await req('POST', '/api/host/action', { action: 'addFamilyPhoto', photo: tinyJpeg }, host);
    check('anfitrião adiciona foto da família ao carrossel', r.status === 200 && r.data.familyPhotos === 1, JSON.stringify(r.data));
    const famState = (await req('GET', '/api/state', null, ana)).data;
    check('polling leva só o id da foto, nunca a foto',
      famState.familyPhotos.length === 1 && !JSON.stringify(famState).includes('data:image/jpeg'));
    const famId = famState.familyPhotos[0];
    const famAnon = await fetch(BASE + '/api/family-photo/' + famId);
    check('foto da família sem entrar é recusada', famAnon.status === 401);
    const famRes = await fetch(BASE + '/api/family-photo/' + famId, { headers: { Authorization: 'Bearer ' + ana } });
    check('quem entrou vê a foto, com cache privado',
      famRes.status === 200 && (famRes.headers.get('content-type') || '').includes('jpeg') &&
      (famRes.headers.get('cache-control') || '').includes('private'));
    r = await req('POST', '/api/host/action', { action: 'removeFamilyPhoto', photoId: famId }, host);
    check('anfitrião remove foto do carrossel', r.status === 200 && r.data.familyPhotos === 0);
    // missão pré-festa na espera (app bloqueado): +10 uma vez, editável
    r = await req('POST', '/api/participant/action',
      { action: 'prepartyMission', song: 'Evidências', lateRosterId: 'c7-natan', story: 'Frase clássica de teste da família' }, ana);
    check('missão pré-festa: completa na espera sem creditar (delfins só por missão secreta)',
      r.status === 200 && r.data.earned === 0 && r.data.balance === 100 &&
      r.data.prepartyMission.lateName === 'Natan', JSON.stringify(r.data));
    r = await req('POST', '/api/participant/action',
      { action: 'prepartyMission', song: 'Cheia de Manias', lateRosterId: 'c7-natan', story: 'Frase clássica editada' }, ana);
    check('missão pré-festa: editar na espera não paga',
      r.status === 200 && r.data.earned === 0 && r.data.balance === 100 &&
      r.data.prepartyMission.song === 'Cheia de Manias', JSON.stringify(r.data));
    r = await req('POST', '/api/participant/action',
      { action: 'prepartyMission', song: 'X', lateRosterId: 'c7-natan', story: 'ok ok ok' }, ana);
    check('missão pré-festa: música curta recusada', r.status === 400);
    r = await req('POST', '/api/participant/action',
      { action: 'prepartyMission', song: 'Evidências', lateRosterId: 'ninguem', story: 'Frase válida aqui' }, ana);
    check('missão pré-festa: palpite fora da lista oficial recusado', r.status === 400);
    r = await req('POST', '/api/participant/action',
      { action: 'prepartyMission', personId: 'outra-pessoa', song: 'Evidências', lateRosterId: 'c7-natan', story: 'Frase válida aqui' }, ana);
    check('missão pré-festa: ninguém responde por outra pessoa', r.status === 400);
    const anaMissionState = (await req('GET', '/api/state', null, ana)).data;
    const hostMissionState = (await req('GET', '/api/state', null, host)).data;
    const telaoMissionState = JSON.stringify((await req('GET', '/api/state')).data);
    check('missão pré-festa: própria resposta visível e opções da lista oficial',
      anaMissionState.me.prepartyMission.song === 'Cheia de Manias' &&
      anaMissionState.prepartyLateOptions.length === 25 &&
      !anaMissionState.me.wallet.entries.some((e) => e.reason === 'Missão pré-festa completa'));
    check('missão pré-festa: anfitrião vê respostas, telão não vê nada',
      hostMissionState.prepartyMissions.length === 1 &&
      hostMissionState.prepartyMissions[0].story === 'Frase clássica editada' &&
      !telaoMissionState.includes('Frase clássica editada') &&
      !telaoMissionState.includes('prepartyMissions') &&
      !telaoMissionState.includes('prepartyLateOptions'));
    // status de notificação reportado pelo aparelho (sem endpoint/token)
    r = await req('POST', '/api/push/status-report', { status: 'default' });
    check('notificação: reportar sem sessão recusado', r.status === 401);
    r = await req('POST', '/api/push/status-report', { status: 'inventado' }, ana);
    check('notificação: status inválido recusado', r.status === 400);
    r = await req('POST', '/api/push/status-report', { status: 'denied', personId: 'outra-pessoa' }, ana);
    check('notificação: ninguém reporta por outra pessoa', r.status === 400);
    r = await req('POST', '/api/push/status-report', { status: 'default' }, ana);
    check('notificação: aparelho reporta pendente', r.status === 200 && r.data.status === 'default');
    const hostNotifState = (await req('GET', '/api/state', null, host)).data;
    check('notificação: anfitrião vê quem está pendente pelo nome',
      hostNotifState.notificationStatus.total === 1 &&
      hostNotifState.notificationStatus.pending === 1 &&
      hostNotifState.notificationStatus.people[0].name === 'Ana' &&
      hostNotifState.notificationStatus.people[0].status === 'pending',
      JSON.stringify(hostNotifState.notificationStatus));
    check('notificação: participante/telão não veem a lista',
      !JSON.stringify(anaMissionState).includes('notificationStatus') &&
      !telaoMissionState.includes('notificationStatus'));
    r = await req('POST', '/api/host/action', { action: 'setAppLocked', locked: false }, host);
    check('anfitrião libera o app', r.status === 200 && r.data.appLocked === false);
    check('liberação geral abre para todo mundo (inclusive quem não tinha liberação individual)',
      (await req('GET', '/api/state', null, ana)).data.me.appLockedForMe === false);
    await req('POST', '/api/host/action',
      { action: 'setPersonAppUnlocked', rosterId: 'c1-alexander', unlocked: false }, host);
    const alexanderGlobal = (await req('POST', '/api/join', { rosterId: 'c1-alexander' })).data.token;
    check('revogar individual com o global liberado não prende ninguém',
      (await req('GET', '/api/state', null, alexanderGlobal)).data.me.appLockedForMe === false);
    await req('POST', '/api/host/action', { action: 'releaseGuest', rosterId: 'c1-alexander' }, host);
    r = await req('POST', '/api/participant/action',
      { action: 'prepartyMission', song: 'Outra Música', lateRosterId: 'c7-natan', story: 'Tentando editar depois' }, ana);
    check('missão pré-festa: depois de liberar, resposta congela', r.status === 400);
    r = await req('POST', '/api/join', { name: 'Ana' });
    check('reentrar tocando no nome funciona', r.status === 200 && r.data.token);
    // entrada única: um campo só decide convidado x anfitrião
    r = await req('POST', '/api/entry', { code: 'natal' });
    check('entrada única: código da festa abre a lista', r.status === 200 && r.data.kind === 'guest' && r.data.guests.length === 25);
    r = await req('POST', '/api/entry', { code: '1234' });
    check('entrada única: código do anfitrião cai no painel', r.status === 200 && r.data.kind === 'host' && !!r.data.token);
    const entryHostState = (await req('GET', '/api/state', null, r.data.token)).data;
    check('token da entrada única é de anfitrião', entryHostState.party.code === 'natal' && !!entryHostState.roster);
    r = await req('POST', '/api/entry', { code: 'errado' });
    check('entrada única: código errado recusado genérico', r.status === 401 && !/anfitrião|festa/i.test(r.data.error || ''));
    r = await req('POST', '/api/join', { partyCode: code, name: 'Beto', type: 'adulto' });
    const beto = r.data.token;
    r = await req('POST', '/api/join', { partyCode: code, name: 'Ceci', type: 'crianca' });
    check('criança entra', r.status === 200);
    const ceci = r.data.token;

    // casas são os times: ponto direto pra casa, sem sorteio nenhum
    r = await req('POST', '/api/host/action', { action: 'addPoints', house: 1, value: 10, reason: 'Mímica ao vivo' }, host);
    check('dar ponto direto à casa', r.status === 200 && r.data.house === 1 && r.data.points === 10, JSON.stringify(r.data));
    r = await req('GET', '/api/state'); // telão, sem token
    check('telão lê placar (grupos existem, ainda não sorteados)',
      r.data.teams && r.data.teams.drawnAt === null);
    check('telão recebe código só para o QR de entrada, sem código pessoal',
      r.data.party.joinCode === code && !r.data.people[0].personalCode &&
      !JSON.stringify(r.data.people).includes('personalCode'));
    // o que foi cortado não existe mais como ação
    for (const cut of ['createTeams', 'startImpostor', 'revealImpostor', 'revealTruth']) {
      r = await req('POST', '/api/host/action', { action: cut }, host);
      check('ação cortada recusada: ' + cut, r.status === 400);
    }
    for (const cut of ['gameResult', 'voteImpostor', 'createTruth', 'voteTruth']) {
      r = await req('POST', '/api/participant/action', { action: cut }, ana);
      check('ação cortada recusada (participante): ' + cut, r.status === 400);
    }

    // missões secretas
    r = await req('POST', '/api/host/action', { action: 'distributeMissions' }, host);
    check('distribuir missões', r.status === 200 && r.data.distributed === 3, JSON.stringify(r.data));
    const anaState = (await req('GET', '/api/state', null, ana)).data;
    const betoState = (await req('GET', '/api/state', null, beto)).data;
    check('participante vê a própria missão', !!anaState.me.mission.text);
    check('participante NÃO vê missão alheia',
      !JSON.stringify(anaState).includes(betoState.me.mission.text) || anaState.me.mission.text === betoState.me.mission.text);
    const telao = (await req('GET', '/api/state')).data;
    check('estado do telão carrega appVersion e apkTelao (detecção de atualização no polling de 1s)',
      telao.appVersion === '2026-12-25-bonus-200-270' && telao.apkTelao && telao.apkTelao.versionName === '1.4');
    check('telão NÃO vê missão nenhuma', !JSON.stringify(telao).includes(anaState.me.mission.text));

    // aviso de missão cumprida: só o anfitrião vê (ninguém sabe que todos têm uma)
    r = await req('POST', '/api/participant/action', { action: 'missionDone' }, ana);
    check('participante avisa missão cumprida', r.status === 200);
    const hostFeed = (await req('GET', '/api/state', null, host)).data.feed;
    check('anfitrião VÊ o aviso de missão cumprida',
      hostFeed.some((f) => /Ana diz que cumpriu a missão secreta/.test(f.text)));
    const telaoFeed = (await req('GET', '/api/state')).data;
    const betoFeed = (await req('GET', '/api/state', null, beto)).data;
    check('telão NÃO vê aviso de missão secreta',
      !/missão secreta/i.test(JSON.stringify(telaoFeed.feed)));
    check('participante NÃO vê aviso de missão alheia',
      !/diz que cumpriu/.test(JSON.stringify(betoFeed.feed)) &&
      !/missão secreta/i.test(JSON.stringify(betoFeed.scoreEntries)));

    // pontos da missão: Ana entrou por nome livre, sem casa — ponto fica
    // pendente com aviso (nunca descartado); atribuída a casa, aplica.
    const anaMission = (await req('GET', '/api/state', null, host)).data.missions.find((m) => m.personName === 'Ana');
    r = await req('POST', '/api/host/action', { action: 'markMissionDone', missionId: anaMission.id, points: 10 }, host);
    check('missão de quem não tem casa: ponto pendente com aviso',
      r.status === 200 && r.data.pending === true && /PENDENTES/.test(r.data.warning || ''), JSON.stringify(r.data));
    const hostPending = (await req('GET', '/api/state', null, host)).data;
    check('anfitrião vê o ponto pendente', hostPending.pendingPoints.length === 1);
    const anaPerson = hostPending.people.find((x) => x.name === 'Ana');
    r = await req('POST', '/api/host/action', { action: 'applyPendingPoints', pendingId: hostPending.pendingPoints[0].id }, host);
    check('aplicar pendente sem casa é recusado', r.status === 400);
    await req('POST', '/api/host/action', { action: 'setGuestHouse', personId: anaPerson.id, house: 2 }, host);
    r = await req('POST', '/api/host/action', { action: 'applyPendingPoints', pendingId: hostPending.pendingPoints[0].id }, host);
    check('com casa atribuída, pendente aplica na Casa 2', r.status === 200 && r.data.house === 2);
    const telaoAfter = (await req('GET', '/api/state')).data;
    check('pontos da missão entram na casa (Casa 2 = 10)',
      telaoAfter.houses.find((h) => h.house === 2).points === 10);

    // lista de pratos da ceia semeada + anfitrião marca chegada
    const telaoDishes = (await req('GET', '/api/state')).data;
    check('lista de pratos semeada (12 itens, salpicão da Tia Sandra)',
      telaoDishes.dishes.length === 12 && telaoDishes.dishes.some((d) => d.who === 'Tia Sandra' && d.dish === 'Salpicão'));
    r = await req('POST', '/api/host/action', { action: 'toggleDishArrived', dishId: telaoDishes.dishes[0].id }, host);
    check('anfitrião marca prato que chegou', r.status === 200 && r.data.arrived === true);
    r = await req('POST', '/api/participant/action', { action: 'addDish', dish: 'Salpicão' }, ana);
    check('participante adiciona prato próprio', r.status === 200);
    check('ceia fora do telão por padrão (app é para brincadeira)',
      telaoDishes.showCeiaTelao === false);
    r = await req('POST', '/api/host/action', { action: 'toggleCeiaTelao', show: true }, host);
    check('anfitrião mostra ceia no telão quando quer', r.status === 200 && r.data.showCeiaTelao === true);
    r = await req('POST', '/api/host/action', { action: 'toggleCeiaTelao', show: false }, host);
    check('anfitrião esconde ceia do telão de volta', r.status === 200 && r.data.showCeiaTelao === false);

    // NOVO: 2 grupos sorteados (casas não são times) + onda de missão
    // secreta em que só alguns têm missão e o resto é observador.
    r = await req('POST', '/api/host/action', { action: 'drawTeams' }, host);
    check('sortear 2 grupos', r.status === 200 && r.data.teams.drawnAt > 0);
    const telaoTeams = (await req('GET', '/api/state')).data;
    check('telão vê os 2 grupos com membros',
      telaoTeams.teams.members.vermelho.length + telaoTeams.teams.members.verde.length === 3);
    r = await req('POST', '/api/host/action', { action: 'startMissionWave' }, host);
    check('onda de missão: só 1 de 3 tem missão', r.status === 200 && r.data.missionCount === 1 && r.data.total === 3, JSON.stringify(r.data));
    const states = [];
    for (const tok of [ana, beto]) states.push((await req('GET', '/api/state', null, tok)).data);
    check('participante vê papel da onda (missão ou observador)',
      states.every((x) => x.me.mission && ['missao', 'observador'].includes(x.me.mission.role)));
    const missionText = states.map((x) => x.me.mission.text).find(Boolean);
    const telaoWave = (await req('GET', '/api/state')).data;
    check('telão sabe da onda mas NÃO vê a missão',
      telaoWave.missionWave.active === true && (!missionText || !JSON.stringify(telaoWave).includes(missionText)));
    r = await req('POST', '/api/host/action', { action: 'revealMissionWave' }, host);
    check('revelar onda de missão', r.status === 200);
    const telaoReveal = (await req('GET', '/api/state')).data;
    check('telão mostra revelação das missões',
      telaoReveal.missionWave.active === false && telaoReveal.missionWave.results.length === 1);
    check('telão NÃO vê motivo "missão secreta" (feed nem placar)',
      !/missão secreta/i.test(JSON.stringify(telaoAfter.feed)) &&
      !/missão secreta/i.test(JSON.stringify(telaoAfter.scoreEntries)));
    const hostAfter = (await req('GET', '/api/state', null, host)).data;
    check('anfitrião vê o motivo completo da missão',
      /missão secreta/i.test(JSON.stringify(hostAfter.feed)) &&
      /missão secreta/i.test(JSON.stringify(hostAfter.scoreEntries)));

    // votação: Quem é mais provável? opções são quem já entrou

    r = await req('POST', '/api/host/action', { action: 'createPoll', question: 'dormir no sofá depois da ceia?' }, host);
    const pollId = r.data.pollId;
    const anaPollState = (await req('GET', '/api/state', null, ana)).data;
    const poll = anaPollState.polls[0];
    check('votação vira o momento único e opções são quem entrou',
      anaPollState.moment.kind === 'poll' && anaPollState.polls.length === 1 &&
      poll.options.some((o) => /Ana/.test(o.label)) && poll.options.some((o) => /Beto/.test(o.label)));
    r = await req('POST', '/api/participant/action', { action: 'vote', pollId, optionId: poll.options[0].id }, ana);
    check('participante vota', r.status === 200);
    r = await req('GET', '/api/state');
    check('telão vê contagem, não voto individual', r.data.polls[0].counts[0] === 1 && !r.data.polls[0].votes);

    // bugiganga: limite de 2 roubos
    const people = (await req('GET', '/api/state', null, host)).data.people;
    const [p1, p2, p3] = people;
    await req('POST', '/api/host/action', { action: 'bugigangaAddGift', broughtBy: p1.id, description: 'Meia furada' }, host);
    await req('POST', '/api/host/action', { action: 'bugigangaStart' }, host);
    const giftId = (await req('GET', '/api/state', null, host)).data.bugiganga.gifts[0].id;
    r = await req('POST', '/api/host/action', { action: 'bugigangaPick', personId: p1.id, giftId }, host);
    check('bugiganga: abrir presente', r.status === 200);
    await req('POST', '/api/host/action', { action: 'bugigangaSteal', personId: p2.id, giftId }, host);
    await req('POST', '/api/host/action', { action: 'bugigangaSteal', personId: p3.id, giftId }, host);
    r = await req('POST', '/api/host/action', { action: 'bugigangaSteal', personId: p1.id, giftId }, host);
    check('bugiganga: 3º roubo recusado (máx. 2)', r.status === 400);

    // quiz da família: abrir quiz fecha a votação (um momento por vez)
    r = await req('POST', '/api/host/action',
      { action: 'createRound', question: '2+2?', options: ['3', '4'], correctIndex: 1, points: 5 }, host);
    const roundId = r.data.roundId;
    const anaQuizState = (await req('GET', '/api/state', null, ana)).data;
    const round = anaQuizState.rounds[0];
    check('quiz vira o momento único (votação some da tela do participante)',
      anaQuizState.moment.kind === 'quiz' && anaQuizState.rounds.length === 1 && anaQuizState.polls.length === 0);
    check('participante não vê resposta certa do quiz', round.correctOption === undefined);
    await req('POST', '/api/participant/action', { action: 'answerRound', roundId, optionId: round.options[1].id }, ana);
    const teamBefore = (await req('GET', '/api/state')).data.teams.points;
    await req('POST', '/api/host/action', { action: 'closeRound', roundId }, host);
    const teamAfter = (await req('GET', '/api/state')).data.teams.points;
    check('quiz pontua pro grupo de quem acertou',
      teamAfter.vermelho + teamAfter.verde === teamBefore.vermelho + teamBefore.verde + 5,
      JSON.stringify({ teamBefore, teamAfter }));
    r = await req('POST', '/api/host/action', { action: 'createRound', type: 'karaoke', question: 'x', options: ['a', 'b'] }, host);
    check('rodada que não é quiz não existe mais como função (vira quiz ou recusa sem quebrar)',
      r.status === 200 || r.status === 400);
    await req('POST', '/api/host/action', { action: 'clearMoment' }, host);
    const cleared = (await req('GET', '/api/state', null, ana)).data;
    check('encerrar momento volta pra missão (sem quiz/votação na tela)',
      cleared.moment === null && cleared.polls.length === 0 && cleared.rounds.length === 0);

    // notificações push: inscrição, boas-vindas, broadcast só do anfitrião
    r = await req('GET', '/api/push/public-key');
    check('push: chave pública VAPID servida', r.status === 200 && typeof r.data.publicKey === 'string' && r.data.publicKey.length > 50);
    const fakeSub = (name) => ({
      endpoint: `https://push.exemplo.test/${name}`,
      keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
    });
    r = await req('POST', '/api/push/subscribe', { subscription: { endpoint: 'http://inseguro.test/x', keys: {} } });
    check('push: inscrição inválida recusada', r.status === 400);
    r = await req('POST', '/api/push/subscribe', { subscription: fakeSub('ana') }, ana);
    check('push: participante inscreve e boas-vindas é disparada', r.status === 200 && r.data.welcomeSent === true, JSON.stringify(r.data));
    const mockLines = () => fs.existsSync(pushMockFile)
      ? fs.readFileSync(pushMockFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    check('push: boas-vindas "Você entrou pro Delfesta" enviada ao aparelho',
      mockLines().some((m) => m.endpoint.endsWith('/ana') && /Você entrou pro Delfesta/.test(m.payload.title)));
    r = await req('POST', '/api/push/subscribe', { subscription: fakeSub('ana') }, ana);
    check('push: reinscrição do mesmo aparelho não duplica nem repete boas-vindas',
      r.status === 200 && r.data.already === true &&
      mockLines().filter((m) => /Você entrou/.test(m.payload.title)).length === 1);
    await req('POST', '/api/push/subscribe', { subscription: fakeSub('gone-beto') }, beto);
    r = await req('GET', '/api/state', null, host);
    check('push: anfitrião vê contagem de inscritos (2)', r.data.pushSubscribers === 2, 'n=' + r.data.pushSubscribers);
    await req('POST', '/api/push/status-report', { status: 'ios-install' }, ceci);
    r = await req('GET', '/api/state', null, host);
    const notifByName = Object.fromEntries(r.data.notificationStatus.people.map((x) => [x.name, x]));
    check('notificação: inscrição vinculada conta como ativada pelo nome',
      r.data.notificationStatus.total === 3 && r.data.notificationStatus.active === 2 &&
      notifByName.Ana.status === 'active' && notifByName.Ana.channels.includes('web') &&
      notifByName.Beto.status === 'active' && notifByName.Ceci.status === 'ios-install',
      JSON.stringify(r.data.notificationStatus));
    check('notificação: lista do anfitrião sem endpoint/token/chave',
      !JSON.stringify(r.data.notificationStatus).includes('push.exemplo') &&
      !JSON.stringify(r.data.notificationStatus).includes('p256dh'));
    const telaoPush = JSON.stringify((await req('GET', '/api/state')).data);
    const betoPush = JSON.stringify((await req('GET', '/api/state', null, beto)).data);
    check('push: endpoint/chaves NÃO vazam para telão nem participante',
      !telaoPush.includes('push.exemplo') && !betoPush.includes('push.exemplo') &&
      !telaoPush.includes('privateKey') && !betoPush.includes('pushSubscribers') &&
      !telaoPush.includes('notificationStatus') && !betoPush.includes('notificationStatus') &&
      !betoPush.includes('Frase clássica editada'));
    r = await req('POST', '/api/host/push-broadcast', { title: 'Delfesta', body: 'A votação abriu!' }, ana);
    check('push: participante NÃO dispara broadcast', r.status === 401);
    r = await req('POST', '/api/host/push-broadcast', { title: 'Delfesta 🎉', body: 'A votação abriu!' }, host);
    check('push: broadcast do anfitrião envia e limpa inscrição morta (410)',
      r.status === 200 && r.data.sent === 1 && r.data.removed === 1, JSON.stringify(r.data));
    check('push: broadcast chegou ao aparelho vivo',
      mockLines().some((m) => m.endpoint.endsWith('/ana') && /votação abriu/.test(m.payload.body)));
    r = await req('GET', '/api/state', null, host);
    check('push: contagem cai após limpeza (1)', r.data.pushSubscribers === 1);
    check('notificação: inscrição morta removida vira pendente (permissão sem inscrição)',
      r.data.notificationStatus.active === 1 && r.data.notificationStatus.pending === 1 &&
      r.data.notificationStatus.people.find((x) => x.name === 'Beto').status === 'pending',
      JSON.stringify(r.data.notificationStatus));

    // lista oficial de convidados (25 pessoas, 8 casas)
    r = await req('POST', '/api/roster', {});
    check('lista oficial abre sem código (pré-lançamento)', r.status === 200);
    const guests = r.data.guests || [];
    check('lista oficial tem 25 convidados em 8 casas',
      guests.length === 25 && new Set(guests.map((g) => g.house)).size === 8,
      'n=' + guests.length);
    const byHouse = (h) => guests.filter((g) => g.house === h).map((g) => g.name);
    check('casas com a grafia do Daniel',
      byHouse(1).join(',') === 'Sonia,Alexander,Daniel,Leticia,Ladson' &&
      byHouse(2).join(',') === 'Sandra,Izaias' &&
      byHouse(3).join(',') === 'Sabrina,Lucas' &&
      byHouse(4).join(',') === 'Lena,Sidney,Maria Luiza,Guilherme,Mariana,Matheus' &&
      byHouse(5).join(',') === 'Bianca,Max,Dom' &&
      byHouse(6).join(',') === 'Ester,Sidclei,Beatriz,Melissa' &&
      byHouse(7).join(',') === 'Geovana,Natan' &&
      byHouse(8).join(',') === 'Tia Simone');
    check('apelidos/identificadores na lista',
      guests.find((g) => g.id === 'c4-lena').note === 'Gislene' &&
      guests.find((g) => g.id === 'c4-sidney').note === 'tio Sid' &&
      guests.find((g) => g.id === 'c6-sidclei').note === 'tio Clei' &&
      guests.find((g) => g.id === 'c6-beatriz').note === 'tia Bia' &&
      guests.find((g) => g.id === 'c2-izas').note === 'marido da Sandra' &&
      guests.find((g) => g.id === 'c7-natan').note === 'marido da Geovana');
    check('Daniel anfitrião e Leticia cohost identificados',
      guests.find((g) => g.id === 'c1-daniel').role === 'anfitriao' &&
      guests.find((g) => g.id === 'c1-leticia').role === 'cohost');
    check('crianças identificadas: Mariana, Matheus, Melissa e Dom',
      guests.filter((g) => g.type === 'crianca').map((g) => g.name).sort().join(',') === 'Dom,Mariana,Matheus,Melissa');
    check('Dom é bebê sem app (participa com Bianca e Max)',
      guests.find((g) => g.id === 'c5-dom').noApp === true);
    check('lista não expõe código pessoal (não existe mais)', !JSON.stringify(r.data).includes('personalCode'));

    // entrar escolhendo o nome na lista
    r = await req('POST', '/api/join', { partyCode: code, rosterId: 'c1-leticia' });
    check('entrar pela lista (Leticia, Casa 1, cohost)', r.status === 200 && r.data.token && !('personalCode' in r.data));
    const leticia = r.data.token;
    const leticiaState = (await req('GET', '/api/state', null, leticia)).data;
    check('participante da lista sabe casa/papel',
      leticiaState.me.house === 1 && leticiaState.me.role === 'cohost' && leticiaState.me.rosterId === 'c1-leticia');
    r = await req('POST', '/api/join', { partyCode: code, rosterId: 'c1-leticia' });
    check('nome já entrou: volta direto, sem código pessoal', r.status === 200 && r.data.token);
    // ceia primeiro: Leticia tem prato pré-setado do casal (Sobremesa)
    let obState = (await req('GET', '/api/state', null, leticia)).data;
    check('onboarding: prato correlacionado pelo casal',
      obState.me.onboarding.dishDone === false && obState.me.onboarding.myDishIds.length === 1 &&
      obState.dishes.find((d) => d.id === obState.me.onboarding.myDishIds[0]).dish === 'Sobremesa');
    const leticiaBalBefore = obState.me.wallet.balance;
    r = await req('POST', '/api/participant/action', { action: 'confirmDish', mode: 'confirm', opId: 'ceia-leticia-1' }, leticia);
    check('confirmar prato não credita mais (delfins só por missão secreta)', r.status === 200 && r.data.earned === 0 && r.data.balance === leticiaBalBefore);
    r = await req('POST', '/api/participant/action', { action: 'confirmDish', mode: 'confirm', opId: 'ceia-leticia-2' }, leticia);
    check('confirmar de novo não credita', r.status === 200 && r.data.already === true && r.data.balance === leticiaBalBefore);
    obState = (await req('GET', '/api/state', null, leticia)).data;
    check('extrato sem crédito novo da ceia',
      !obState.me.wallet.entries.some((e) => /prato da ceia/i.test(e.reason)) &&
      obState.me.onboarding.dishDone === true);
    r = await req('POST', '/api/participant/action', { action: 'completeTour', opId: 'tour-leticia-1' }, leticia);
    check('tour até o fim não credita mais', r.status === 200 && r.data.earned === 0 && r.data.balance === leticiaBalBefore);
    r = await req('POST', '/api/participant/action', { action: 'completeTour', opId: 'tour-leticia-2' }, leticia);
    check('rever tour não credita', r.status === 200 && r.data.already === true && r.data.balance === leticiaBalBefore);
    r = await req('POST', '/api/join', { partyCode: code, rosterId: 'nao-existe' });
    check('rosterId inválido recusado', r.status === 400);
    // nome digitado que é da lista cai no vínculo da lista (sem duplicar)
    r = await req('POST', '/api/join', { partyCode: code, name: 'geovana' });
    check('nome digitado da lista vincula à casa', r.status === 200);
    const geovanaState = (await req('GET', '/api/state', null, r.data.token)).data;
    check('vínculo digitado: Geovana Casa 7', geovanaState.me.rosterId === 'c7-geovana' && geovanaState.me.house === 7);
    check('ceia correlaciona Geovana: Salada e Mousse (2 pratos)',
      geovanaState.me.onboarding.myDishIds.length === 2 &&
      geovanaState.me.onboarding.myDishIds.map((id) => geovanaState.dishes.find((d) => d.id === id).dish).sort().join(',') === 'Mousse,Salada');
    // apelido: Sandra entra e vê o Salpicão da "Tia Sandra"
    r = await req('POST', '/api/join', { partyCode: code, rosterId: 'c2-sandra' });
    const sandra = r.data.token;
    const sandraState = (await req('GET', '/api/state', null, sandra)).data;
    check('ceia correlaciona apelido Tia Sandra (Salpicão)',
      sandraState.me.onboarding.myDishIds.length === 1 &&
      sandraState.dishes.find((d) => d.id === sandraState.me.onboarding.myDishIds[0]).dish === 'Salpicão');
    r = await req('POST', '/api/participant/action', { action: 'confirmDish', mode: 'confirm', opId: 'ceia-sandra-migrada' }, sandra);
    check('migração ceia: +10 antigo não credita de novo', r.status === 200 && r.data.already === true && r.data.earned === 0);
    // sem prato pré-setado: adiciona o seu e ganha +10
    r = await req('POST', '/api/join', { partyCode: code, rosterId: 'c1-alexander' });
    const alexander = r.data.token;
    let alexState = (await req('GET', '/api/state', null, alexander)).data;
    check('sem prato pré-setado: lista vazia na janela', alexState.me.onboarding.myDishIds.length === 0);
    r = await req('POST', '/api/participant/action', { action: 'confirmDish', mode: 'confirm', opId: 'ceia-alex-0' }, alexander);
    check('confirmar sem prato é recusado com caminho', r.status === 400);
    r = await req('POST', '/api/participant/action', { action: 'confirmDish', mode: 'add', dish: 'Salpicão', opId: 'ceia-alex-1' }, alexander);
    check('adicionar prato próprio sem creditar', r.status === 200 && r.data.earned === 0);
    alexState = (await req('GET', '/api/state', null, alexander)).data;
    check('prato adicionado entra na casa da pessoa',
      alexState.dishes.some((d) => d.dish === 'Salpicão' && d.house === 1 && d.confirmed === true));
    // sem prato e sem trazer nada: não trava, confirma e ganha
    r = await req('POST', '/api/join', { partyCode: code, rosterId: 'c7-natan' });
    const natan = r.data.token;
    r = await req('POST', '/api/participant/action', { action: 'confirmDish', mode: 'none', opId: 'ceia-natan-1' }, natan);
    check('não trazer nada confirma sem travar e sem creditar', r.status === 200 && r.data.earned === 0);
    // auditoria de botões: quiz sem gabarito não abre; "sem casa" é sem casa
    r = await req('POST', '/api/host/action', { action: 'createRound', question: 'Sem gabarito?', options: ['a', 'b'], points: 5 }, host);
    check('quiz sem opção certa é recusado', r.status === 400);
    const natanPerson = (await req('GET', '/api/state', null, host)).data.people.find((x) => x.rosterId === 'c7-natan');
    r = await req('POST', '/api/host/action', { action: 'setGuestHouse', personId: natanPerson.id, house: '' }, host);
    check('"sem casa" salva sem casa (não vira Casa 1)', r.status === 200 && r.data.house === null);
    r = await req('POST', '/api/host/action', { action: 'setGuestHouse', personId: natanPerson.id, house: 7 }, host);
    check('casa restaurada depois do teste', r.status === 200 && r.data.house === 7);

    r = await req('POST', '/api/join', { partyCode: code, rosterId: 'c5-dom' });
    check('Dom (bebê) não entra pelo app', r.status === 400 && /Bianca e o Max/.test(r.data.error || ''));

    // anfitrião: presença por casa, marcação criança, liberar nome
    const hostRoster = (await req('GET', '/api/state', null, host)).data;
    check('anfitrião vê lista completa com presença',
      hostRoster.roster.length === 25 &&
      hostRoster.roster.find((g) => g.id === 'c1-leticia').present === true &&
      hostRoster.roster.find((g) => g.id === 'c1-sonia').present === false);
    check('contagem por casa (Casa 1: 2/5, Casa 7: 2/2)',
      hostRoster.houses.find((h) => h.house === 1).present === 2 &&
      hostRoster.houses.find((h) => h.house === 7).present === 2 &&
      hostRoster.houses.reduce((a, h) => a + h.total, 0) === 25);
    const telaoHouses = (await req('GET', '/api/state')).data;
    check('telão vê só contagem por casa, sem lista de quem falta',
      Array.isArray(telaoHouses.houses) && telaoHouses.roster === undefined);
    r = await req('POST', '/api/host/action', { action: 'setGuestType', rosterId: 'c1-ladson', type: 'crianca' }, ana);
    check('participante NÃO marca criança', r.status === 401);
    r = await req('POST', '/api/host/action', { action: 'setGuestType', rosterId: 'c1-ladson', type: 'crianca' }, host);
    check('anfitrião marca criança antes de entrar', r.status === 200 && r.data.type === 'crianca');
    r = await req('POST', '/api/join', { partyCode: code, rosterId: 'c1-ladson' });
    const domState = (await req('GET', '/api/state', null, r.data.token)).data;
    check('criança marcada entra como criança', domState.me.type === 'crianca' && domState.me.house === 1);
    // pool da bugiganga segue a marcação
    const domPerson = (await req('GET', '/api/state', null, host)).data.people.find((p) => p.rosterId === 'c1-ladson');
    await req('POST', '/api/host/action', { action: 'bugigangaAddGift', broughtBy: domPerson.id, description: 'Carrinho' }, host);
    let giftsNow = (await req('GET', '/api/state', null, host)).data.bugiganga.gifts;
    check('presente de criança vai pro pool das crianças',
      giftsNow.find((g) => g.broughtBy === domPerson.id).pool === 'criancas');
    await req('POST', '/api/host/action', { action: 'setGuestType', rosterId: 'c1-ladson', type: 'adulto' }, host);
    giftsNow = (await req('GET', '/api/state', null, host)).data.bugiganga.gifts;
    check('desmarcar criança move o presente de pool',
      giftsNow.find((g) => g.broughtBy === domPerson.id).pool === 'adultos');
    await req('POST', '/api/host/action', { action: 'setGuestType', rosterId: 'c1-ladson', type: 'crianca' }, host);
    // corrigir nome de exibição (Guilherme, namorado da Maria Luiza)
    r = await req('POST', '/api/host/action', { action: 'setGuestName', rosterId: 'c4-namorado-maria-luiza', name: 'Guilherme' }, host);
    check('anfitrião corrige nome de exibição', r.status === 200);
    // liberar nome: entrada some, pessoa certa entra de novo com código novo
    r = await req('POST', '/api/host/action', { action: 'releaseGuest', rosterId: 'c1-leticia' }, host);
    check('anfitrião libera nome já entrou', r.status === 200 && r.data.released === 'Leticia');
    r = await req('POST', '/api/join', { partyCode: code, rosterId: 'c1-leticia' });
    check('após liberar, entra de novo tocando no nome', r.status === 200 && r.data.token);
    // recompensa não farma saindo e voltando: chave é o rosterId
    r = await req('POST', '/api/participant/action', { action: 'confirmDish', mode: 'confirm', opId: 'ceia-leticia-3' }, r.data.token);
    check('liberar e voltar não credita ceia de novo', r.status === 200 && r.data.already === true && r.data.earned === 0);
    r = await req('POST', '/api/host/action', { action: 'releaseGuest', rosterId: 'c1-sonia' }, host);
    check('liberar nome que não entrou é recusado', r.status === 400);

    // lista editável pelo anfitrião: adicionar e remover convidado
    r = await req('POST', '/api/host/action', { action: 'addGuest', name: 'Tia Extra', house: 8, type: 'adulto', note: 'veio de última hora' }, host);
    check('anfitrião adiciona convidado à lista (Casa 8)', r.status === 200 && r.data.guest.house === 8);
    const extraId = r.data.guest.id;
    r = await req('POST', '/api/roster', { partyCode: code });
    check('convidado novo aparece na entrada', r.data.guests.some((g) => g.id === extraId && g.house === 8));
    r = await req('POST', '/api/join', { partyCode: code, rosterId: extraId });
    check('convidado novo entra tocando no nome', r.status === 200);
    r = await req('POST', '/api/host/action', { action: 'addGuest', name: 'Tia Extra', house: 8 }, host);
    check('convidado duplicado recusado', r.status === 400);
    r = await req('POST', '/api/host/action', { action: 'removeGuest', rosterId: extraId }, host);
    check('anfitrião remove convidado da lista', r.status === 200);
    r = await req('POST', '/api/roster', { partyCode: code });
    check('removido some da entrada (25 de novo)', r.data.guests.length === 25);

    // Dom nas brincadeiras só se o anfitrião incluir (pool criança, sem "entrar")
    r = await req('POST', '/api/host/action', { action: 'includeGuestInGames', rosterId: 'c5-dom' }, host);
    check('anfitrião inclui Dom nas brincadeiras', r.status === 200 && r.data.inGames === true);
    const domHost = (await req('GET', '/api/state', null, host)).data;
    const domGuest = domHost.roster.find((g) => g.id === 'c5-dom');
    check('Dom incluído não conta como entrou no app', domGuest.inGames === true && domGuest.present === false);
    await req('POST', '/api/host/action', { action: 'bugigangaStart' }, host);
    const bugOrder = (await req('GET', '/api/state', null, host)).data.bugiganga.order;
    const domPersonId = domHost.people.find((x) => x.rosterId === 'c5-dom').id;
    check('Dom entra na ordem do pool das crianças', bugOrder.criancas.includes(domPersonId));

    // placar é das casas: sem sorteio, sem time, ponto individual soma na casa
    const finalState = (await req('GET', '/api/state')).data;
    check('estado com 2 grupos sorteados, sem impostor/verdades',
      finalState.teams && finalState.impostor === undefined && finalState.truths === undefined);
    check('placar das 8+ casas no telão', finalState.houses.length >= 8 &&
      finalState.houses.every((h) => typeof h.points === 'number'));

    // código da festa: anfitrião troca, inválido é recusado, entrada segue o novo
    for (const bad of ['123', '1234567890123', 'ab!', '']) {
      r = await req('POST', '/api/host/action', { action: 'setPartyCode', code: bad }, host);
      check('código da festa inválido recusado: "' + bad + '"', r.status === 400);
    }
    r = await req('POST', '/api/host/action', { action: 'setPartyCode', code: '4321' }, ana);
    check('participante NÃO troca código da festa', r.status === 401);
    r = await req('POST', '/api/host/action', { action: 'setPartyCode', code: '4321' }, host);
    check('anfitrião troca código da festa', r.status === 200 && r.data.partyCode === '4321', JSON.stringify(r.data));
    r = await req('POST', '/api/roster', {});
    check('lista oficial abre sem código (pré-lançamento)', r.status === 200 && r.data.guests.length === 25);
    r = await req('POST', '/api/join', { rosterId: 'c1-sonia' });
    check('entrada tocando no nome funciona', r.status === 200);
    r = await req('POST', '/api/host/action', { action: 'setPartyCode', code: 'natal' }, host);
    check('anfitrião volta o código para natal', r.status === 200 && r.data.partyCode === 'natal');
    r = await req('POST', '/api/roster', {});
    check('lista segue aberta sem código', r.status === 200 && r.data.guests.length === 25);

    // persistência em arquivo JSON
    await sleep(400);
    check('estado persistido em arquivo JSON', fs.existsSync(dataFile) && JSON.parse(fs.readFileSync(dataFile, 'utf8')).party.name === 'Natal Teste');

    // página principal servida
    const home = await (await fetch(BASE + '/')).text();
    check('frontend servido', home.includes('Delfesta'));
    check('frontend novo: grupos sorteados, missão secreta, instruções',
      home.includes('Abrir quiz') && home.includes('Abrir votação') &&
      home.includes('Bugiganga') && home.includes('Dar ponto') &&
      home.includes('Placar dos grupos') && home.includes('Sortear grupos') && home.includes('Você foi sorteado') && home.includes('O que fazer agora') &&
      !home.includes('Quem sou eu') && !home.includes('Impostor') &&
      !home.includes('Emoji Filme') && !home.includes('Bingo da Família') &&
      home.includes('tabbar'));
    check('frontend detecta celular x computador/TV', home.includes('detectDevice') && home.includes('data-device') && home.includes('deviceBadge'));
    check('frontend tem QR de entrada na TV e momento único', home.includes('joinQr') && home.includes('momentHtml'));
    check('frontend tem entrada pela lista oficial agrupada por casa',
      home.includes('loadRoster') && home.includes('guestSearch') &&
      home.includes('Casa ') && home.includes('Meu nome não está na lista') &&
      home.includes('já entrou'));
    check('frontend do anfitrião tem presença por casa, criança e liberar nome',
      home.includes('lista oficial') && home.includes('setGuestType') &&
      home.includes('releaseGuest') && home.includes('Quem já chegou'));
    check('frontend tem logotipo e tipografia de identidade',
      home.includes('wordmark') && home.includes('/icon-192.png') && home.includes('font-display'));

    // PWA instalável: manifest, ícones e service worker servidos
    const manifestRes = await fetch(BASE + '/manifest.webmanifest');
    const manifest = await manifestRes.json().catch(() => ({}));
    check('manifest servido (Delfesta, standalone, ícones 192/512/maskable)',
      manifestRes.ok && manifest.short_name === 'Delfesta' && manifest.display === 'standalone' &&
      manifest.icons.some((i) => i.sizes === '192x192') &&
      manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable') &&
      manifest.scope === '/' && manifest.start_url === '/');
    for (const iconPath of ['/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png', '/favicon-32.png']) {
      const iconRes = await fetch(BASE + iconPath);
      check('ícone servido: ' + iconPath, iconRes.ok && (await iconRes.arrayBuffer()).byteLength > 100);
    }
    const sw = await (await fetch(BASE + '/sw.js')).text();
    check('service worker servido e nunca cacheia /api/',
      sw.includes("startsWith('/api/')") && sw.includes('delfesta-shell'));
    check('service worker exibe push e abre o app no clique',
      sw.includes("addEventListener('push'") && sw.includes('showNotification') &&
      sw.includes("addEventListener('notificationclick'"));
    check('frontend tem ativar notificações + broadcast do anfitrião',
      home.includes('Ativar notificações') && home.includes('enableNotifications') &&
      home.includes('push-broadcast') && home.includes('Adicionar à Tela de Início'));
    check('frontend: banner de notificação na espera, dispensável, sem prompt automático',
      home.includes('function pushBannerHtml') && home.includes('Não fica de fora!') &&
      home.includes('dismissPushBanner') && home.includes('delfesta_push_banner_dismissed') &&
      home.includes('reportNotificationStatus') && home.includes('/api/push/status-report'));
    check('frontend: missão pré-festa na espera e respostas no painel',
      home.includes('function prepartyMissionHtml') && home.includes('Que música não pode faltar amanhã?') &&
      home.includes('Quem da família vai chegar mais atrasado?') &&
      home.includes('Conta um mico leve ou uma frase clássica da família') &&
      home.includes('host-missao-pre-festa') && home.includes('prepartyMissionsHostHtml'));
    check('frontend: lista de notificações por nome no painel do anfitrião',
      home.includes('function notificationStatusHtml') &&
      home.includes('cadastrado(s) com notificação ativada') &&
      home.includes('baixar o APK, sozinho, não é rastreado'));
    check('botão de instalar (Android) e instrução iPhone no frontend',
      home.includes('beforeinstallprompt') && home.includes('Instalar sem baixar arquivo') &&
      home.includes('Adicionar à Tela de Início') && home.includes('isStandalone'));

    // keep-alive: só na janela da festa (24/12 20h–25/12 04h SP = 23h–07h UTC), só 2026
    const wfPath = path.join(__dirname, '..', '.github', 'workflows', 'keep-alive-natal.yml');
    if (fs.existsSync(wfPath)) {
      const wf = fs.readFileSync(wfPath, 'utf8');
      check('workflow keep-alive só na noite de 24/12 (cron UTC + trava de ano + manual)',
        wf.includes("cron: '3,13,23,33,43,53 23 24 12 *'") &&
        wf.includes("cron: '3,13,23,33,43,53 0-6 25 12 *'") &&
        wf.includes("cron: '3 7 25 12 *'") &&
        wf.includes('workflow_dispatch') && wf.includes('2026') &&
        wf.includes('https://delfesta.onrender.com/healthz') &&
        !/cron: '\*\/10 \* \* \* \*'/.test(wf));
    } else {
      // Subir arquivo de workflow exige permissão "Workflows" do app do
      // GitHub; enquanto ela não é concedida, o arquivo vive só no local.
      console.log('  ⚠️  workflow keep-alive ainda não está no repositório (permissão Workflows pendente)');
    }

    // ---------- refinamento: idempotência, concorrência, layout ----------
    // duplo toque/reenvio com mesmo opId não pontua duas vezes
    const casa3Before = (await req('GET', '/api/state')).data.houses.find((h) => h.house === 3).points;
    r = await req('POST', '/api/host/action', { action: 'addPoints', house: 3, value: 7, reason: 'Teste idempotência', opId: 'op-teste-1' }, host);
    const rReplay = await req('POST', '/api/host/action', { action: 'addPoints', house: 3, value: 7, reason: 'Teste idempotência', opId: 'op-teste-1' }, host);
    const casa3After = (await req('GET', '/api/state')).data.houses.find((h) => h.house === 3).points;
    check('idempotência: mesmo opId não pontua duas vezes',
      casa3After === casa3Before + 7 && rReplay.data.replayed === true, `${casa3Before} -> ${casa3After}`);
    // fechar quiz/missão duas vezes não pontua de novo
    const casa2Q = (await req('GET', '/api/state')).data.houses.find((h) => h.house === 2).points;
    r = await req('POST', '/api/host/action', { action: 'closeRound', roundId }, host);
    const casa2Q2 = (await req('GET', '/api/state')).data.houses.find((h) => h.house === 2).points;
    check('idempotência: fechar quiz já fechado não pontua de novo',
      r.data.already === true && casa2Q2 === casa2Q, `${casa2Q} -> ${casa2Q2}`);
    r = await req('POST', '/api/host/action', { action: 'markMissionDone', missionId: anaMission.id, points: 10 }, host);
    const casa2M = (await req('GET', '/api/state')).data.houses.find((h) => h.house === 2).points;
    check('idempotência: missão já cumprida não pontua de novo',
      r.data.already === true && casa2M === casa2Q2, `${casa2Q2} -> ${casa2M}`);
    // aviso de missão repetido não duplica no feed do anfitrião
    await req('POST', '/api/participant/action', { action: 'missionDone' }, ana);
    const hostFeed2 = (await req('GET', '/api/state', null, host)).data.feed;
    check('aviso de missão cumprida aparece uma vez só',
      hostFeed2.filter((f) => /Ana diz que cumpriu/.test(f.text)).length === 1);
    // concorrência: 10 lançamentos simultâneos somam todos
    const casa4Before = (await req('GET', '/api/state')).data.houses.find((h) => h.house === 4).points;
    await Promise.all(Array.from({ length: 10 }, (_, i) =>
      req('POST', '/api/host/action', { action: 'addPoints', house: 4, value: 1, reason: 'Concorrência', opId: 'op-conc-' + i }, host)));
    const casa4After = (await req('GET', '/api/state')).data.houses.find((h) => h.house === 4).points;
    check('concorrência: 10 pontos simultâneos somam 10', casa4After === casa4Before + 10,
      `${casa4Before} -> ${casa4After}`);
    // sucesso só após persistir: arquivo já reflete a última ação, sem esperar
    const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    check('persistência confirmada antes da resposta (arquivo atualizado)',
      persisted.housePoints['4'] === casa4After && persisted.stateVersion > 0);
    check('estado expõe versão para o cliente não redesenhar à toa',
      typeof (await req('GET', '/api/state')).data.version === 'number');
    // APK continua servido e assetlinks íntegro
    const apkRes = await fetch(BASE + '/delfesta.apk');
    const apkBuf = Buffer.from(await apkRes.arrayBuffer());
    check('APK servido (assinado, abre o site em tela cheia)',
      apkRes.ok && apkBuf.length > 10000 &&
      (apkRes.headers.get('content-type') || '').includes('android.package-archive'));
    // APK do telão (Fire Stick/TV) servido, sem vazar na tela da família
    const telaoApkRes = await fetch(BASE + '/delfesta-telao.apk');
    const telaoApkBuf = Buffer.from(await telaoApkRes.arrayBuffer());
    check('APK do telão servido (200, content-type APK, magic bytes PK)',
      telaoApkRes.status === 200 && telaoApkBuf.length > 10000 &&
      (telaoApkRes.headers.get('content-type') || '').includes('android.package-archive') &&
      telaoApkBuf[0] === 0x50 && telaoApkBuf[1] === 0x4b);
    // botão do telão: só tela grande na inicial + anfitrião; celular da família não vê
    const gateSection = home.slice(home.indexOf('id="installGate"'), home.indexOf('id="hostAuth"'));
    check('botão do telão só em tela grande (>=900px) e no anfitrião, nunca no gate do celular',
      home.includes('Baixar app do telão (TV)') &&
      home.includes('.telao-download{display:none!important}') &&
      home.includes('@media (min-width:900px){ .telao-download{display:flex!important} }') &&
      home.includes('class="big secondary telao-download" href="/delfesta-telao.apk"') &&
      (home.match(/href="\/delfesta-telao\.apk"/g) || []).length === 2 &&
      !gateSection.includes('delfesta-telao.apk'));
    const links = await (await fetch(BASE + '/.well-known/assetlinks.json')).json();
    check('assetlinks do APK íntegro', links[0].target.package_name === 'com.delfesta.app');
    // push nativo Android (FCM): registro de token + boas-vindas no mock
    r = await req('POST', '/api/push/fcm-register', { token: 'token-fcm-de-teste-1234567890' });
    check('registro FCM do APK aceito com boas-vindas', r.status === 200 && r.data.welcomeSent === true, JSON.stringify(r.data));
    r = await req('POST', '/api/push/fcm-register', { token: 'token-fcm-de-teste-1234567890' });
    check('registro FCM repetido não duplica', r.data.already === true);
    r = await req('POST', '/api/push/fcm-register', { token: 'x' });
    check('token FCM inválido é recusado', r.status === 400);
    r = await req('POST', '/api/push/fcm-register', { token: 'token-fcm-da-ana-1234567890' }, ana);
    check('registro FCM vinculado à pessoa aceito', r.status === 200);
    const hostFcmState = (await req('GET', '/api/state', null, host)).data;
    const anaNotif = hostFcmState.notificationStatus.people.find((x) => x.name === 'Ana');
    check('notificação: aparelho Android registrado aparece sem expor token',
      anaNotif.status === 'active' && anaNotif.channels.includes('android') &&
      /aparelho Android registrado/i.test(anaNotif.detail) &&
      !JSON.stringify(hostFcmState.notificationStatus).includes('token-fcm-da-ana'),
      JSON.stringify(anaNotif));
    check('botão Baixar APK no frontend (só Android)', home.includes('Clique aqui para baixar') && home.includes('/delfesta.apk') && home.includes('chooseOs'));
    check('primeira tela do celular é baixar/instalar (Android APK, iPhone tela inicial)',
      home.includes('id="installGate"') && home.includes('Baixe o nosso') &&
      home.includes('Adicionar à Tela de Início') && home.includes('shouldShowInstallGate') &&
      home.includes('delfesta_install_skipped') && home.includes('Continuar sem instalar'));
    check('participante não vê anfitrião/telão: raiz é só baixar + código + nome',
      !home.includes('id="home"') && home.includes("ROUTE==='anfitriao'") &&
      home.includes("ROUTE==='telao'") && home.includes('Seu celular é Android ou iPhone?') &&
      home.includes('Pronto, fiz isso') && home.includes('arrow-down'));
    check('janela flutuante de instalação é a primeira coisa no celular (Android APK, iPhone tela de início)',
      home.includes('function maybeShowInstallPrompt') && home.includes('install-prompt-backdrop') &&
      home.includes('Baixa o aplicativo da festa') && home.includes('Põe o Delfesta na tela de início') &&
      home.includes('href="/delfesta.apk" download="delfesta.apk"') &&
      home.includes('onclick="return apkDownloadClicked(this)"') &&
      home.includes('Continuar sem instalar') && home.includes('maybeShowInstallPrompt();'));
    check('janela de instalação: não aparece instalado/APK/computador/telão nem depois de fechar',
      home.includes("if(IS_HOST_ROUTE||IS_TELAO_ROUTE) return false;") &&
      home.includes('if(isStandalone()||isInApk()) return false;') &&
      home.includes("if(document.body.dataset.device!=='phone') return false;") &&
      home.includes('if(!isAndroid()&&!isIos()) return false;') &&
      home.includes("localStorage.getItem('delfesta_install_prompt_dismissed')") &&
      home.includes("localStorage.setItem('delfesta_install_prompt_dismissed','1')"));
    check('janela de instalação: aviso Safari no WhatsApp/Instagram, temas claro/escuro e convite fixo na aba Eu',
      home.includes('isInAppBrowser()') && home.includes('Abrir no Safari</b> primeiro') &&
      home.includes('html[data-theme="dark"] body:not([data-view="telao"]) .install-prompt') &&
      home.includes('installInviteHtml(true)') && home.includes('function installInviteHtml(force)'));
    check('android: aviso abrir no Chrome dentro do WhatsApp/Instagram (gate e janela flutuante)',
      home.includes('id="androidOpenChrome"') && home.includes('Abrir no Chrome</b> (ou no navegador) primeiro') &&
      (home.match(/pode não começar aqui dentro/g) || []).length === 2);
    check('android: botão baixar destrava para tentar de novo se o download não começar',
      home.includes('apkClicked=false; el.innerHTML=original'));
    check('android: dentro do APK sem service worker e sem card de push web "não suporta"',
      home.includes("if('serviceWorker' in navigator&&!isInApk())") &&
      home.includes('Você está no aplicativo do Delfesta: os avisos da festa chegam por aqui'));
    check('android branco/erro: fallback de abertura com tentar de novo, nunca tela branca',
      home.includes('id="bootFallback"') && home.includes('Carregando o Delfesta') &&
      home.includes('__showBootError') && home.includes('id="bootRetry"') &&
      home.includes('window.__delfestaBooted=true'));
    check('android branco/erro: sem sintaxe ?. e ?? que mata o script em WebView antigo',
      !home.includes('?.') && !home.includes('??'));
    check('tutorial iPhone enxuto: 3 passos um de cada vez, setinha e abrir no Safari',
      home.includes('1 de 3 — Toque em Compartilhar') && home.includes('2 de 3 — Toque nesta opção') &&
      home.includes('3 de 3 — Toque em Adicionar') && home.includes('function iosStep') &&
      home.includes('iosOpenSafari') && home.includes('Abrir no Safari') &&
      home.includes('@media (prefers-reduced-motion:reduce){ .arrow-down{animation:none} }'));
    const hostPage = await (await fetch(BASE + '/anfitriao')).text();
    const telaoPage = await (await fetch(BASE + '/telao')).text();
    check('links próprios do anfitrião e do telão servem o app',
      hostPage.includes('installGate') && telaoPage.includes('installGate'));
    // design system / movimento / responsivo / conexão
    check('design system: liquid glass, Inter, blur e movimento spring',
      home.includes('LIQUID GLASS') && home.includes('backdrop-filter:blur(24px) saturate(180%)') &&
      home.includes('family=Inter') && home.includes('--spring') &&
      !home.includes('class="garland"'));
    check('microinterações e reduced-motion',
      home.includes('cardIn') && home.includes('mission-reveal') &&
      home.includes('prefers-reduced-motion') && home.includes('confetti') &&
      home.includes('flashChangedHouses'));
    check('responsivo 320–1920 e números tabulares',
      home.includes('max-width:340px') && home.includes('max-width:480px') &&
      home.includes('min-width:1600px') && home.includes('tabular-nums'));
    check('conexão: banner, backoff e reconexão imediata',
      home.includes('connBanner') && home.includes('pollDelay=1000') && !home.includes('pollDelay=2500') &&
      home.includes("addEventListener('online'") && home.includes('visibilitychange'));
    check('participante é app com barra inferior de 5 abas (Agora/Festa/Delfins/Karaokê/Eu)',
      home.includes('id="tabbar"') && home.includes("id:'agora'") && home.includes("id:'festa'") &&
      home.includes("id:'delfins'") && home.includes("id:'karaoke'") && home.includes("id:'eu'") &&
      home.includes('function goTab') && home.includes('delfesta_tab') &&
      home.includes('env(safe-area-inset-bottom)') && home.includes('role="tablist"'));
    check('barra inferior fixa estilo WhatsApp: nunca esconde no scroll, fora de main/section',
      home.includes('.tabbar{position:fixed') &&
      home.indexOf('id="tabbar"') > home.indexOf('</main>') &&
      !home.includes('tabbar-hide') && !home.includes('hideTabbar') &&
      !/addEventListener\('scroll'[^)]*tabbar/.test(home) &&
      home.includes("$('tabbar').classList.toggle('hidden',v!=='participant')"));
    check('conteúdo das abas tem respiro inferior e não fica atrás da barra',
      home.includes('body.has-tabbar main{padding-bottom:calc(160px + env(safe-area-inset-bottom))}'));
    check('contraste de textos secundários reforçado nos modos claro e TV',
      home.includes('--muted:rgba(23,26,33,.78)') &&
      home.includes('.list-row .who small{display:block;color:#3f4a63') &&
      home.includes('body[data-device="tv"] .list-row .who small{color:#dbe2f2}') &&
      home.includes('body[data-device="tv"] .pane-head p{color:#dbe2f2}'));
    check('cores novas 23/12: marinho + coral, fundo claro, sem verde-pinheiro dominante',
      home.includes('--pine:#1d2a4d') && home.includes('--terra:#e5484d') &&
      home.includes('linear-gradient(165deg,#f7f4ef') && home.includes('#0b1020') &&
      !home.includes('#0d3b2e') && !home.includes('#175c46'));
    check('ceia fora da aba Festa, em página própria na aba Eu',
      home.includes('function openCeia') && home.includes('function closeCeia') &&
      home.includes("pane('eu',ceiaOpen?") &&
      !home.slice(home.indexOf("pane('festa'"), home.indexOf("pane('delfins'")).includes('dishesHtml') &&
      home.includes('S.showCeiaTelao?') && home.includes('toggleCeiaTelao'));
    check('abas: badge de novidade, ícones SVG e saldo fora do topo fixo',
      home.includes('function tabBadges') && home.includes('tab-badge') &&
      home.includes('<svg viewBox="0 0 24 24"') && !home.includes('balanceChip') &&
      home.includes('Seu saldo na moeda da festa'));
    check('anfitrião tem navegação por seções e telão continua sem menu',
      home.includes('host-nav') && home.includes('host-conduzir') && home.includes('host-pessoas') && home.includes('host-panel') &&
      !home.slice(home.indexOf('function renderTelao'), home.indexOf('function detectDevice')).includes('tabbar'));
    check('contraste: pílulas e campos com cor de texto definida (sem branco sobre branco)',
      home.includes('body[data-device="tv"] .status-strip .pill') &&
      home.includes('input::placeholder') && home.includes('select option{color:var(--ink)'));
    check('feedback específico e trava de duplo toque',
      home.includes('HOST_FEEDBACK') && home.includes('Voto registrado') &&
      home.includes('guardedAction') && home.includes('opId'));
    check('telão com estados distintos e histórico do anfitrião',
      home.includes('tv-state') && home.includes('Resultado do quiz') &&
      home.includes('Histórico de pontos') && home.includes('status-strip'));
    check('telão festivo: duelo, números e dashboard discreta fora do caminho principal',
      home.includes('function scoreDuelHtml') && home.includes('duel-bar') &&
      home.includes('function telaoStripHtml') &&
      home.includes("navBtn('telaoDashBtn','dashboard','Números')") &&
      home.includes('discreet') && home.includes('Voltar ao karaokê'));
    check('dashboard do telão: estatísticas reais e prioridade do momento ao vivo',
      home.includes('function telaoDashboardHtml') && home.includes('A festa em números') &&
      home.includes('function telaoPriority') &&
      home.includes('const effectiveView=telaoView') &&
      home.includes("navBtn('telaoMainBtn','main','Principal')") &&
      home.includes("e.key==='d'||e.key==='D'") && home.includes("e.key==='Escape'"));
    check('dashboard no Fire Stick: discreta, sem autofocus, foco nasce na Principal e voltar fecha',
      home.includes("navBtn('telaoDashBtn','dashboard','Números')") &&
      !home.includes("'Dashboard','autofocus'") &&
      home.includes(":'telaoMainBtn'") &&
      home.includes('.telao-actions button:focus') &&
      home.includes('window.delfestaCloseDashboard') && home.includes('function telaoHandleBack()'));
    check('voltar do telão: interna volta à Principal sem armar saída, duplo sair só na Principal',
      home.includes('Hierarquia do voltar (Daniel, 23/12/2026)') &&
      home.includes("const target=telaoView==='catalog'?'karaoke':'main'") &&
      home.includes("if(telaoView!=='main'){ telaoBack(); return true; }") &&
      home.includes('function telaoHandleBack()') &&
      home.includes('if(pendingAuctionSold)') && home.includes('if(pendingAuctionCancel)') &&
      !home.includes('tabindex="0"><h2>Quem chegou') &&
      home.includes('Voltar ao karaokê') && !home.includes('Voltar ao telão') &&
      home.includes('Escolher música do catálogo') &&
      home.includes('Voltar pra fila do karaokê') &&
      home.includes("window.DelfestaNative||isStandalone()?'':") &&
      !home.includes("if(directSong&&telaoView==='karaoke'){ stopDirectSong(); return true; }") &&
      !home.includes("else if(directSong&&telaoView==='karaoke') stopDirectSong();"));
    check('karaokê no telão: catálogo focável, clique toca embed dentro do app, voltar para',
      home.includes("navBtn('telaoKaraokeBtn'") && home.includes('function telaoKaraokeCatalogHtml') &&
      home.includes('function playDirectSong') && home.includes('karaoke-grid') &&
      home.includes('karaoke-song') && home.includes("e.key.startsWith('Arrow')") &&
      home.includes('directStopBtn') && home.includes('enablejsapi=1') &&
      home.includes('não muda fila, votação nem delfins'));
    check('telão se atualiza sozinho: versão no front e checagem periódica',
      home.includes("const APP_VERSION='2026-12-25-bonus-200-270'") &&
      home.includes("fetch('/api/version'") && home.includes('setInterval(checkAppVersion,60000)'));
    check('atualização rápida: versão embutida no polling de 1s e janela segura sem cortar música/votação',
      home.includes('handleVersionInfo(fresh)') && home.includes('function telaoSafeToReload()') &&
      home.includes("k.status==='playing'||k.status==='voting'") &&
      home.includes('pendingWebUpdate') && home.includes('update-pulse'));
    const verRes = await fetch(BASE + '/api/version');
    const ver = await verRes.json();
    check('espera: contagem regressiva ao vivo e carrossel da família',
      home.includes("box('sec'") && home.includes('data-cd=') && home.includes('2026-12-24T22:00:00-03:00') && home.includes('Dia 24, às 22h') && !home.includes('2026-12-25T18:00:00-03:00') &&
      home.includes('familyCarouselHtml') && home.includes('prefers-reduced-motion') &&
      home.includes('quem libera é o'));
    check('modo escuro na configuração: claro/escuro/aparelho salvo no aparelho, telão fora',
      home.includes("localStorage.getItem('delfesta-theme')") &&
      home.includes('function themePickerHtml') && home.includes("setTheme('dark')") === false &&
      home.includes('🌙 Escuro') && home.includes('📱 Aparelho') &&
      home.includes('html[data-theme="dark"] body:not([data-view="telao"])') &&
      home.includes('prefers-color-scheme: dark'));
    check('endpoint de versão confere com o front',
      ver.version === '2026-12-25-bonus-200-270' &&
      (verRes.headers.get('cache-control') || '').includes('no-store'));
    check('atualização do APK por dentro do telão: servidor anuncia versão e front oferece botão',
      ver.apkTelao && ver.apkTelao.versionName === '1.4' && ver.apkTelao.url === '/delfesta-telao.apk' &&
      home.includes('Atualizar app') && home.includes('DelfestaNative.updateApk') &&
      home.includes("location.replace('/telao?v='+Date.now())"));
    check('karaokê sem erro 153: Referer liberado pro YouTube e erro tratado em português',
      home.includes('<meta name="referrer" content="strict-origin-when-cross-origin">') &&
      home.includes('referrerpolicy="strict-origin-when-cross-origin"') &&
      home.includes("origin='+encodeURIComponent(location.origin)") &&
      home.includes('function watchYtErrors') && home.includes("d.event!=='onError'") &&
      home.includes('Voltando pra lista pra escolher outra música'));
    check('dashboard rola com setas do controle: cartão é leitura (sem foco morto), rolagem e indicadores',
      home.includes('class="card dash-card" id="dashCard1">') &&
      !home.includes('dash-card" id="dashCard1" tabindex') &&
      home.includes('#telao [tabindex="0"]') && home.includes('clampTelaoScroll') &&
      home.includes('scroll-hint') && home.includes('tem mais — seta pra baixo') &&
      home.includes('fb.focus({preventScroll:true})') &&
      home.includes('lastTelaoEffectiveView===effectiveView'));
    check('karaokê pedido pelo celular: botão Adicionar música, busca inteligente e só karaokê',
      home.includes('id="karaokeAddBtn"') && home.includes('Adicionar música') &&
      home.includes('function toggleKaraokeAdd') && home.includes('Voltar para a fila') &&
      home.includes('function searchKaraokeOptions') && home.includes('/api/participant/karaoke-search') &&
      home.includes('Buscar opções de karaokê') && home.includes('nada de clipe ou música original') &&
      home.includes('pode já enfileirar a próxima') && home.includes('Furar fila') && home.includes('40 delfins') && home.includes('openOfficialYouTube') &&
      home.includes('Abrir no YouTube da TV'));
    check('karaokê tela cheia x pequeno: palco cobre a TV, botão Diminuir/Tela cheia, voltar diminui antes de parar',
      home.includes('.yt-stage.full{position:fixed;inset:0') &&
      home.includes('function toggleYtSize') && home.includes('id="ytSizeBtn"') &&
      home.includes('🗔 Diminuir') && home.includes('⛶ Tela cheia') &&
      home.includes('let ytFull=true') &&
      home.includes('if(ytFull&&(directSong||') &&
      home.includes('música nova da fila nasce em tela cheia') &&
      home.includes("if(slot&&ytKey!==newYtKey)") && !home.includes('slot.replaceWith(ytNode)'));
    check('layout do telão enxuto: logotipo pequeno no canto, botões proporcionais, foco visível',
      home.includes('body[data-view="telao"] header{position:fixed;top:14px;left:18px') &&
      home.includes('body[data-view="telao"] .brand .mark{width:32px;height:32px') &&
      home.includes('[data-telao-view="dashboard"] .brand .mark') &&
      home.includes('document.body.dataset.telaoView=effectiveView') &&
      home.includes('id="telaoPages"') && home.includes('function ensureYtStage()') &&
      home.includes('function telaoBack()') && home.includes('telaoHistory') &&
      home.includes('.telao-actions button{min-height:52px') &&
      home.includes('.yt-stage .yt-bar button{min-height:54px') &&
      home.includes('.queue-pick{min-height:58px}') &&
      home.includes('.karaoke-song{min-height:84px') &&
      home.includes('outline:5px solid #ffd34d!important'));
    check('diminuir/tela cheia sem redesenhar: iframe intocado, vídeo com letra nos dois modos',
      home.includes('function setYtFull(full)') &&
      home.includes("stage.classList.toggle('full',ytFull&&hasVideo)") &&
      home.includes('function toggleYtSize(){ setYtFull(!ytFull);') &&
      !home.includes('function toggleYtSize(){ ytFull=!ytFull; renderTelao()') &&
      home.includes('#ytPlaceholder{width:min(960px,100%)') &&
      home.includes('.yt-stage.full .yt-wrap{width:100vw;height:100dvh') &&
      home.includes('function pingYt()'));
    check('páginas separadas no telão: só a ativa aparece, voltar pousa no botão que abriu',
      home.includes("effectiveView==='catalog'") && home.includes("effectiveView==='dashboard'") &&
      home.includes("navBtn('telaoKaraokeBtn','karaoke'") &&
      home.includes('telaoHistory.push({view:telaoView,focusId:') &&
      home.includes("if(v==='karaoke') karaokeStoppedNotice=''"));
    check('trocar de página para a música: sem votação, fila guardada, aviso na página nova',
      home.includes('function stopKaraokeForPageChange()') &&
      home.includes("if(telaoView==='karaoke'&&v!=='karaoke') stopKaraokeForPageChange()") &&
      home.includes('/api/telao/karaoke-stop') &&
      home.includes('parou porque você trocou de página, sem votação') &&
      home.includes("telaoView!=='karaoke'||karaokeAutoPaused"));
    check('avisinho de fila no telão: nome, música e posição, só música nova, sem roubar foco',
      home.includes('function watchQueueToasts') && home.includes('knownQueueIds') &&
      home.includes('adicionou') && home.includes('na fila · nº') &&
      home.includes('#queueToast{position:fixed;right:22px;bottom:22px') &&
      home.includes('pointer-events:none') && home.includes('queueToastBacklog'));
    check('karaokê controles no player: início, ±10s, pausar, barra com setas e tempos',
      home.includes('function ytRestart') && home.includes('ytSkip(-10)') && home.includes('ytSkip(10)') &&
      home.includes('id="ytSeek"') && home.includes('function ytSeekTo') &&
      home.includes('id="ytTime"') && home.includes('infoDelivery') &&
      home.includes("ae.id==='ytSeek'"));
    // Navegação espacial do controle remoto: simula setas com retângulos
    // falsos nas telas do telão (1920x1080 e 1280x720) usando a função real.
    {
      const pickSrc = home.slice(home.indexOf('function telaoSpatialPick'), home.indexOf('function telaoFocusEl'));
      const telaoSpatialPick = eval('(' + pickSrc.replace('function telaoSpatialPick', 'function') + ')');
      const el = (id, left, top, width, height) => ({ id, getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) });
      for (const [W, H] of [[1920, 1080], [1280, 720]]) {
        const u = W / 1920;
        // player em tela cheia: barra de progresso acima da linha de botões
        const seek = el('ytSeek', 410 * u, H - 104, 1100 * u, 12);
        const bar = ['ytRestartBtn', 'ytBackBtn', 'ytPauseBtn', 'ytFwdBtn', 'ytSizeBtn']
          .map((id, i) => el(id, (W / 2 - 520 * u) + i * 220 * u, H - 70, 200 * u, 54));
        const items = [seek, ...bar];
        check(`controle ${W}x${H}: seta pra cima na barra sai pros botões, nunca adianta a música`,
          telaoSpatialPick(seek, 'ArrowUp', items) === null && home.includes('Em tela cheia não rola nada atrás do vídeo') &&
          telaoSpatialPick(bar[2], 'ArrowUp', items) === seek &&
          telaoSpatialPick(seek, 'ArrowDown', items).id === 'ytPauseBtn');
        check(`controle ${W}x${H}: setas laterais andam na linha de botões do player`,
          telaoSpatialPick(bar[2], 'ArrowRight', items).id === 'ytFwdBtn' &&
          telaoSpatialPick(bar[2], 'ArrowLeft', items).id === 'ytBackBtn' &&
          telaoSpatialPick(bar[4], 'ArrowRight', items) === null);
        // navegação do topo: Principal/Karaokê/Leilão/Números em linha,
        // sem botão Voltar duplicado; abaixo, fila do karaokê em lista
        const nav = ['telaoMainBtn', 'telaoKaraokeBtn', 'telaoAuctionBtn', 'telaoDashBtn']
          .map((id, i) => el(id, W - 980 * u + i * 240 * u, 30, 220 * u, 52));
        const queue = Array.from({ length: 4 }, (_, i) =>
          el('queueSong-' + i, 200 * u, 420 + i * 76, (W - 400 * u), 58));
        check(`controle ${W}x${H}: navegação em linha e fila desce/sobe sem beco`,
          telaoSpatialPick(nav[0], 'ArrowRight', [...nav, ...queue]).id === 'telaoKaraokeBtn' &&
          telaoSpatialPick(nav[3], 'ArrowLeft', [...nav, ...queue]).id === 'telaoAuctionBtn' &&
          telaoSpatialPick(nav[1], 'ArrowDown', [...nav, ...queue]).id === 'queueSong-0' &&
          telaoSpatialPick(queue[0], 'ArrowDown', [...nav, ...queue]).id === 'queueSong-1' &&
          telaoSpatialPick(queue[3], 'ArrowDown', [...nav, ...queue]) === null &&
          telaoSpatialPick(queue[0], 'ArrowUp', [...nav, ...queue]).id === 'telaoMainBtn');
        // catálogo karaokê em grade: direita anda, baixo desce de linha
        const kcols = W > 1400 ? 4 : 3, kw = (W - 120) / kcols;
        const songs = Array.from({ length: 20 }, (_, i) =>
          el('karaokeSong' + i, 40 + (i % kcols) * kw, 300 + Math.floor(i / kcols) * 100, kw - 16, 84));
        check(`controle ${W}x${H}: catálogo de karaokê anda na grade sem beco`,
          telaoSpatialPick(songs[0], 'ArrowRight', songs).id === 'karaokeSong1' &&
          telaoSpatialPick(songs[0], 'ArrowDown', songs).id === 'karaokeSong' + kcols &&
          telaoSpatialPick(songs[kcols], 'ArrowUp', songs).id === 'karaokeSong0');
      }
      check('controle: regra dura no código (cima/baixo nunca mexem no tempo, camada tela cheia isolada)',
        home.includes("ae.type!=='range'") &&
        home.includes('cima/baixo SAEM') &&
        home.includes("document.querySelector('#telao .yt-stage.full')") &&
        home.includes('◀ ▶ ajusta · ↑ sai') &&
        home.includes('telaoReturnFocusId') && home.includes('telaoLastStateKey') &&
        home.includes('stateChanged') && home.includes('primaryId'));
    }
    check('karaokê fim da música: palmas no telão e votação abre sozinha',
      home.includes('function playApplause') && home.includes('function onYtEnded') &&
      home.includes('/api/telao/karaoke-ended'));
    check('votação 0 a 5 com contagem regressiva no telão e no celular',
      home.includes('vote-grid') && home.includes('[0,1,2,3,4,5]') &&
      home.includes('data-countdown') && home.includes('Nota de 0 a 5 para') &&
      home.includes('centavos de delfin'));
    const telaoRes = await fetch(BASE + '/telao');
    check('/telao manda Referrer-Policy que o player do YouTube aceita (sem erro 153)',
      (telaoRes.headers.get('referrer-policy') || '') === 'strict-origin-when-cross-origin');
    check('/telao sai no-cache (WebView do Fire Stick não prende página antiga)',
      (telaoRes.headers.get('cache-control') || '').includes('no-cache'));
    // documentação sem resíduo do produto antigo
    const docsText = ['README.md', 'docs/arquitetura.md', 'docs/modelo-de-dados.md', 'docs/roteiro-natal-2026.md']
      .map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');
    check('docs: 24 convidados, Leticia cohost, sem central de jogos/sorteio',
      docsText.includes('24') && !docsText.includes('23 pessoas') &&
      !docsText.includes('Daniel + Ceci') && !docsText.includes('central de jogos de celular') &&
      !docsText.includes('sorteia times'));
    check('frontend troca código nas Configurações e placeholder não fala 6 dígitos',
      home.includes('changePartyCode') && home.includes('changeHostCode') && home.includes('Seu código de anfitrião') && home.includes('setPartyCode') &&
      !home.includes('placeholder="6 dígitos"'));

    // reset preserva o código combinado (nada de aleatório novo)
    r = await req('POST', '/api/host/action', { action: 'resetParty' }, host);
    check('reset preserva código natal', r.status === 200 && r.data.partyCode === 'natal', JSON.stringify(r.data));
    r = await req('POST', '/api/roster', { partyCode: 'natal' });
    check('lista abre com natal após reset', r.status === 200 && r.data.guests.length === 25);

    // migração única: estado antigo (código aleatório, sem flag) vira natal
    // na carga e persiste; código customizado nunca é sobrescrito.
    server.kill(); await sleep(300);
    let saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    saved.party.code = '999999'; delete saved.party.codeCustomized; delete saved.party.codeVersion;
    fs.writeFileSync(dataFile, JSON.stringify(saved));
    await startServer();
    r = await req('POST', '/api/roster', { partyCode: 'natal' });
    check('migração: código antigo sem flag vira natal na carga', r.status === 200 && r.data.guests.length === 25);
    r = await req('POST', '/api/entry', { code: '999999' });
    check('migração: código antigo não é mais aceito na entrada', r.status === 401);
    saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    check('migração persistida com flag', saved.party.code === 'natal' && saved.party.codeCustomized === true);
    server.kill(); await sleep(300);
    saved.party.code = '4321'; saved.party.codeCustomized = true; saved.party.codeVersion = 2;
    fs.writeFileSync(dataFile, JSON.stringify(saved));
    await startServer();
    r = await req('POST', '/api/roster', {});
    check('lista sem código após reinício', r.status === 200 && r.data.guests.length === 25);
    r = await req('POST', '/api/entry', { code: '4321' });
    check('migração não sobrescreve código customizado (entrada do anfitrião/festa)',
      r.status === 200 && r.data.kind === 'guest');

    // ---------- economia Delfins + karaokê ----------
    // Estado limpo aqui (reset + migração): código é 4321, ninguém entrou.
    const joinEco = async (name, type) =>
      (await req('POST', '/api/join', { partyCode: '4321', name, type })).data.token;
    const duda = await joinEco('Duda', 'adulto');
    const rafa = await joinEco('Rafa', 'adulto');
    const gabi = await joinEco('Gabi', 'crianca');
    const stateOf = async (tok) => (await req('GET', '/api/state', null, tok)).data;
    const balOf = async (tok) => (await stateOf(tok)).me.wallet.balance;
    const dudaId = (await stateOf(duda)).me.id;
    const rafaId = (await stateOf(rafa)).me.id;
    const gabiId = (await stateOf(gabi)).me.id;
    check('delfins: saldo inicial 100 no join (criança igual)',
      (await balOf(duda)) === 100 && (await balOf(rafa)) === 100 && (await balOf(gabi)) === 100);
    const dudaWallet = (await stateOf(duda)).me.wallet;
    check('delfins: extrato abre com saldo inicial',
      dudaWallet.entries[0].delta === 100 && /Saldo inicial/.test(dudaWallet.entries[0].reason));
    const telaoEco = (await req('GET', '/api/state')).data;
    check('delfins: economia ligada, ranking oculto, telão sem saldo individual',
      telaoEco.economy.enabled === true && telaoEco.economy.ranking.length === 0 &&
      telaoEco.wallets === undefined && telaoEco.me === undefined);
    check('karaokê: catálogo com 70 clássicos e karaokê verificado em todos',
      telaoEco.karaokeCatalog.length === 70 &&
      telaoEco.karaokeCatalog[0].title === 'Evidências' &&
      telaoEco.karaokeCatalog.every((c) => /^[A-Za-z0-9_-]{11}$/.test(c.videoId || '') && !!c.channel),
      JSON.stringify(telaoEco.karaokeCatalog.map((c) => [c.title, c.videoId])));
    const hostEco = await stateOf(host);
    check('delfins: anfitrião vê resumo de carteiras, participante não',
      hostEco.wallets.length === 3 && hostEco.wallets.every((w) => w.balance === 100) &&
      (await stateOf(duda)).wallets === undefined);

    // transferência (Pix da festa): ok, idempotente, insuficiente, si mesmo
    r = await req('POST', '/api/participant/action',
      { action: 'transfer', toPersonId: rafaId, amount: 30, opId: 'pix-1' }, duda);
    check('pix da festa: transfere e devolve saldo/destinatário',
      r.status === 200 && r.data.balance === 70 && r.data.toName === 'Rafa' && r.data.amount === 30,
      JSON.stringify(r.data));
    r = await req('POST', '/api/participant/action',
      { action: 'transfer', toPersonId: rafaId, amount: 30, opId: 'pix-1' }, duda);
    check('pix da festa: mesmo opId 2x debita 1x (idempotente)',
      r.data.replayed === true && (await balOf(duda)) === 70 && (await balOf(rafa)) === 130);
    r = await req('POST', '/api/participant/action',
      { action: 'transfer', toPersonId: rafaId, amount: 9999 }, duda);
    check('pix da festa: saldo insuficiente recusado sem debitar',
      r.status === 400 && (await balOf(duda)) === 70);
    r = await req('POST', '/api/participant/action',
      { action: 'transfer', toPersonId: dudaId, amount: 1 }, duda);
    check('pix da festa: para si mesmo recusado', r.status === 400);
    const rafaEntries = (await stateOf(rafa)).me.wallet.entries;
    check('pix da festa: extrato dos dois lados, nada no feed público',
      rafaEntries[0].delta === 30 && /Pix da festa de Duda/.test(rafaEntries[0].reason) &&
      !/Pix da festa/.test(JSON.stringify((await req('GET', '/api/state')).data.feed)));

    // ganho por voto: +5 uma vez por votação, trocar voto não paga de novo
    r = await req('POST', '/api/host/action', { action: 'createPoll', question: 'dormir no sofá?' }, host);
    const ecoPollId = r.data.pollId;
    const ecoPoll = (await stateOf(duda)).polls[0];
    r = await req('POST', '/api/participant/action', { action: 'vote', pollId: ecoPollId, optionId: ecoPoll.options[0].id }, duda);
    check('delfins: votar não paga mais (só missão secreta)', r.data.earned === 0 && (await balOf(duda)) === 70);
    r = await req('POST', '/api/participant/action', { action: 'vote', pollId: ecoPollId, optionId: ecoPoll.options[1].id }, duda);
    check('delfins: trocar voto não paga', r.data.earned === 0 && (await balOf(duda)) === 70);

    // quiz: acertar +10 ao fechar, reclose não paga de novo
    r = await req('POST', '/api/host/action',
      { action: 'createRound', question: 'Capital do Brasil?', options: ['Brasília', 'Rio'], correctIndex: 0, points: 5 }, host);
    const ecoRoundId = r.data.roundId;
    const ecoRound = (await stateOf(duda)).rounds[0];
    await req('POST', '/api/participant/action', { action: 'answerRound', roundId: ecoRoundId, optionId: ecoRound.options[0].id }, duda);
    await req('POST', '/api/participant/action', { action: 'answerRound', roundId: ecoRoundId, optionId: ecoRound.options[1].id }, rafa);
    await req('POST', '/api/host/action', { action: 'closeRound', roundId: ecoRoundId }, host);
    check('delfins: quiz acertado não credita mais (só ponto de grupo)',
      (await balOf(duda)) === 70 && (await balOf(rafa)) === 130);
    await req('POST', '/api/host/action', { action: 'closeRound', roundId: ecoRoundId }, host);
    check('delfins: refechar quiz não paga', (await balOf(duda)) === 70);

    // quiz de conhecimento geral: banco só do anfitrião; grupo com mais
    // acertos ganha +10 de placar e 50 delfins por integrante, acerto
    // individual +5 (regra de Daniel, 25/12/2026), empate sem os 50
    const hostBank = (await stateOf(host)).quizBank;
    check('quiz geral: banco com 74 perguntas de 4 alternativas e gabarito pro anfitrião',
      Array.isArray(hostBank) && hostBank.length === 74 &&
      hostBank.every((q) => q.options.length === 4 && q.correctLabel === q.options[q.correctIndex] &&
        Number.isInteger(q.correctIndex) && q.correctIndex >= 0 && q.correctIndex < 4));
    check('quiz geral: sem enunciado duplicado e 25 médias + 25 difíceis novas',
      new Set(hostBank.map((q) => q.question)).size === 74 &&
      hostBank.filter((q) => q.level === 'médio').length === 25 &&
      hostBank.filter((q) => q.level === 'difícil').length === 25);
    check('quiz geral: participante/telão não recebem o banco (gabarito não vaza)',
      (await stateOf(duda)).quizBank === undefined &&
      (await req('GET', '/api/state')).data.quizBank === undefined);
    await req('POST', '/api/host/action', { action: 'drawTeams' }, host); // garante times p/ todos presentes
    const quizToks = [[duda, dudaId], [rafa, rafaId], [gabi, gabiId]];
    const quizTeams = {};
    for (const [tok, pid] of quizToks) quizTeams[pid] = (await stateOf(tok)).me.team;
    const balBeforeQuiz = {};
    for (const [tok, pid] of quizToks) balBeforeQuiz[pid] = await balOf(tok);
    r = await req('POST', '/api/host/action', { action: 'launchQuizQuestion', bankId: 'q1' }, host);
    const qRoundId = r.data.roundId;
    const qRound = (await stateOf(duda)).rounds[0];
    check('quiz geral: lançar do banco vira momento, sem gabarito/resultado pro participante',
      r.status === 200 && qRound.question.includes('capital do Brasil') &&
      qRound.correctOption === undefined && qRound.result === null && qRound.scoring === 'teamWinner');
    const correctOpt = qRound.options[1]; // Brasília
    const wrongOpt = qRound.options[0];
    // um vermelho acerta, um verde erra: vermelho tem mais acertos e ganha
    const redTok = quizToks.find(([, pid]) => quizTeams[pid] === 'vermelho')[0];
    const greenTok = quizToks.find(([, pid]) => quizTeams[pid] === 'verde')[0];
    await req('POST', '/api/participant/action', { action: 'answerRound', roundId: qRoundId, optionId: correctOpt.id }, redTok);
    await req('POST', '/api/participant/action', { action: 'answerRound', roundId: qRoundId, optionId: wrongOpt.id }, greenTok);
    const expCorrect = { vermelho: 1, verde: 0 };
    const expWinner = expCorrect.vermelho === expCorrect.verde ? null
      : (expCorrect.vermelho > expCorrect.verde ? 'vermelho' : 'verde');
    const ptsBeforeQuiz = { ...(await req('GET', '/api/state')).data.teams.points };
    await req('POST', '/api/host/action', { action: 'closeRound', roundId: qRoundId }, host);
    const qClosed = (await stateOf(duda)).rounds[0];
    const ptsAfterQuiz = (await req('GET', '/api/state')).data.teams.points;
    check('quiz geral: revelação mostra acertos por time e vencedor',
      qClosed.result && qClosed.result.vermelho === expCorrect.vermelho &&
      qClosed.result.verde === expCorrect.verde && qClosed.result.winner === expWinner &&
      qClosed.correctOption === correctOpt.id, JSON.stringify(qClosed.result));
    check('quiz geral: grupo vencedor ganha +10 de placar, outro não ganha',
      ptsAfterQuiz.vermelho === ptsBeforeQuiz.vermelho + (expWinner === 'vermelho' ? 10 : 0) &&
      ptsAfterQuiz.verde === ptsBeforeQuiz.verde + (expWinner === 'verde' ? 10 : 0));
    // delfins: integrante do grupo vencedor +50; quem acertou +5 a mais;
    // quem errou e é do grupo perdedor não ganha nada
    const correctPid = quizToks.find(([, pid]) => quizTeams[pid] === 'vermelho')[1];
    const wrongPid = quizToks.find(([, pid]) => quizTeams[pid] === 'verde')[1];
    const balAfterQuiz = {};
    for (const [tok, pid] of quizToks) balAfterQuiz[pid] = await balOf(tok);
    check('quiz geral: cada integrante do grupo vencedor ganha 50 delfins e quem acertou ganha 5',
      quizToks.every(([, pid]) => balAfterQuiz[pid] === balBeforeQuiz[pid]
        + (quizTeams[pid] === expWinner ? 50 : 0)
        + (pid === correctPid ? 5 : 0)),
      JSON.stringify({ balBeforeQuiz, balAfterQuiz, quizTeams, expWinner }));
    check('quiz geral: quem errou no grupo perdedor não ganha delfins',
      balAfterQuiz[wrongPid] === balBeforeQuiz[wrongPid]);
    check('quiz geral: resultado anuncia prêmio 50 do grupo e 5 do acerto',
      qClosed.result.delfinsTeam === 50 && qClosed.result.delfinsCorrect === 5);
    const correctTok = quizToks.find(([, pid]) => pid === correctPid)[0];
    const correctEntries = (await stateOf(correctTok)).me.wallet.entries;
    check('quiz geral: extrato mostra origem dos 50 e dos 5',
      correctEntries.some((e) => e.delta === 50 && e.reason === 'Quiz: seu grupo venceu') &&
      correctEntries.some((e) => e.delta === 5 && e.reason === 'Quiz: acertou a pergunta'));
    await req('POST', '/api/host/action', { action: 'closeRound', roundId: qRoundId }, host);
    check('quiz geral: revelar de novo não duplica ponto nem delfins',
      JSON.stringify((await req('GET', '/api/state')).data.teams.points) === JSON.stringify(ptsAfterQuiz) &&
      (await balOf(correctTok)) === balAfterQuiz[correctPid] &&
      (await balOf(duda)) === balAfterQuiz[dudaId]);
    check('quiz geral: pergunta usada fica marcada no banco do anfitrião',
      (await stateOf(host)).quizBank.find((q) => q.id === 'q1').used === true);
    // empate: um de cada time acerta
    r = await req('POST', '/api/host/action', { action: 'launchQuizQuestion', bankId: 'q5' }, host);
    const tieRoundId = r.data.roundId;
    const tieRound = (await stateOf(duda)).rounds[0];
    const oneRed = quizToks.find(([, pid]) => quizTeams[pid] === 'vermelho');
    const oneGreen = quizToks.find(([, pid]) => quizTeams[pid] === 'verde');
    const balBeforeTie = {};
    for (const [tok, pid] of quizToks) balBeforeTie[pid] = await balOf(tok);
    await req('POST', '/api/participant/action', { action: 'answerRound', roundId: tieRoundId, optionId: tieRound.options[2].id }, oneRed[0]); // Paris
    await req('POST', '/api/participant/action', { action: 'answerRound', roundId: tieRoundId, optionId: tieRound.options[2].id }, oneGreen[0]);
    await req('POST', '/api/host/action', { action: 'closeRound', roundId: tieRoundId }, host);
    const tieClosed = (await stateOf(duda)).rounds[0];
    check('quiz geral: empate 1x1 ninguém ganha ponto nem os 50 do grupo',
      tieClosed.result.winner === null && tieClosed.result.points === 0 &&
      tieClosed.result.delfinsTeam === 0 &&
      JSON.stringify((await req('GET', '/api/state')).data.teams.points) === JSON.stringify(ptsAfterQuiz),
      JSON.stringify(tieClosed.result));
    const tieThird = quizToks.find(([, pid]) => pid !== oneRed[1] && pid !== oneGreen[1]);
    check('quiz geral: no empate, acerto individual segue valendo +5 e quem não acertou não ganha',
      (await balOf(oneRed[0])) === balBeforeTie[oneRed[1]] + 5 &&
      (await balOf(oneGreen[0])) === balBeforeTie[oneGreen[1]] + 5 &&
      (!tieThird || (await balOf(tieThird[0])) === balBeforeTie[tieThird[1]]));
    r = await req('POST', '/api/host/action', { action: 'launchQuizQuestion', random: true }, host);
    check('quiz geral: sortear lança pergunta ainda não usada',
      r.status === 200 && !['q1', 'q5'].includes(r.data.bankId));
    await req('POST', '/api/host/action', { action: 'closeRound', roundId: r.data.roundId }, host);

    // missão secreta cumprida: +30 na revelação, uma vez
    await req('POST', '/api/host/action', { action: 'startMissionWave' }, host);
    const waveTokens = [[duda, dudaId], [rafa, rafaId], [gabi, gabiId]];
    let missionTok = null, missionBalBefore = 0;
    for (const [tok] of waveTokens) {
      const st = await stateOf(tok);
      if (st.me.mission?.role === 'missao') { missionTok = tok; missionBalBefore = st.me.wallet.balance; }
    }
    await req('POST', '/api/participant/action', { action: 'missionDone' }, missionTok);
    await req('POST', '/api/host/action', { action: 'revealMissionWave' }, host);
    check('delfins: missão cumprida +30 na revelação',
      (await balOf(missionTok)) === missionBalBefore + 30);

    r = await req('POST', '/api/host/action', { action: 'resetCoins' }, host);
    check('delfins: anfitrião zera moedas (todos 100)',
      r.status === 200 && (await balOf(duda)) === 100 && (await balOf(rafa)) === 100 && (await balOf(gabi)) === 100);

    // lojinha: catálogo aprovado semeado com imagem/descrição, sem duplicar
    const catalog = (await stateOf(duda)).shop.items;
    check('lojinha: catálogo de 17 itens com imagem e descrição',
      catalog.length === 17 && catalog.every((i) => i.img && i.desc) &&
      catalog.some((i) => i.name.includes('Egeo') && i.price === 80 && i.stock === 3 && i.link.includes('boticario.com.br')) &&
      catalog.some((i) => i.name.includes('Não lavar louça') && i.price === 120 && i.stock === 2) &&
      catalog.some((i) => i.name.includes('Serenata') && i.price === 100));
    const imgRes = await fetch(BASE + '/shop/perfume.svg');
    check('lojinha: imagem do item servida', imgRes.status === 200 && (await imgRes.text()).includes('<svg'));
    // lojinha: compra debita e baixa estoque; esgotado e inativo fora
    r = await req('POST', '/api/host/action',
      { action: 'shopAddItem', name: 'Vale sobremesa extra', price: 25, stock: 1 }, host);
    const shopItemId = r.data.item.id;
    r = await req('POST', '/api/host/action', { action: 'shopAddItem', name: 'Item oculto', price: 10 }, host);
    await req('POST', '/api/host/action', { action: 'shopToggleItem', itemId: r.data.item.id, active: false }, host);
    check('lojinha: participante só vê item ativo, anfitrião vê todos',
      (await stateOf(duda)).shop.items.length === 18 && (await stateOf(host)).shop.items.length === 19);
    r = await req('POST', '/api/host/action',
      { action: 'shopUpdateItem', itemId: shopItemId, price: 25, stock: 1 }, host);
    check('lojinha: anfitrião edita preço/estoque', r.status === 200 && r.data.item.price === 25 && r.data.item.stock === 1);
    r = await req('POST', '/api/participant/action', { action: 'buyShopItem', itemId: shopItemId }, duda);
    check('lojinha: compra debita e baixa estoque',
      r.status === 200 && r.data.balance === 75 && r.data.item.stock === 0);
    r = await req('POST', '/api/participant/action', { action: 'buyShopItem', itemId: shopItemId }, rafa);
    check('lojinha: item esgotado recusado', r.status === 400 && (await balOf(rafa)) === 100);

    // leilão aberto ao vivo: item com foto, lances públicos em ordem,
    // VENDIDO debita o valor inteiro só do vencedor.
    const tinyPhoto = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==';
    r = await req('POST', '/api/host/action',
      { action: 'auctionItemAdd', name: 'Caixa misteriosa nº 1', joke: 'Pode ser um tijolo. Pode ser dois milhões de reais.', minPrice: 10, photo: tinyPhoto }, host);
    const auctionItem1 = r.data.item && r.data.item.id;
    check('leilão: anfitrião cadastra item com foto e piada',
      r.status === 200 && auctionItem1 && r.data.item.photoUrl.includes('/api/auction-photo/'),
      JSON.stringify(r.data));
    check('leilão: lista de itens só aparece para o anfitrião (surpresa não vaza)',
      (await stateOf(host)).auctionItems.length === 1 &&
      (await stateOf(duda)).auctionItems === undefined &&
      (await req('GET', '/api/state')).data.auctionItems === undefined);
    const photoRes = await fetch(BASE + r.data.item.photoUrl);
    check('leilão: foto servida por rota própria com cache, fora do polling',
      photoRes.status === 200 && (photoRes.headers.get('content-type') || '').includes('image/jpeg') &&
      !JSON.stringify((await req('GET', '/api/state')).data).includes('data:image'));
    r = await req('POST', '/api/host/action',
      { action: 'auctionItemAdd', name: 'Foto inválida', minPrice: 10, photo: 'data:text/html;base64,PHNjcmlwdD4=' }, host);
    check('leilão: foto inválida recusada', r.status === 400);

    r = await req('POST', '/api/host/action', { action: 'auctionStart', itemId: auctionItem1 }, host);
    check('leilão: anfitrião abre o item (telão e celular veem foto e piada)',
      r.status === 200 && r.data.auction.status === 'open' && r.data.auction.photoUrl &&
      /tijolo/.test(r.data.auction.joke));
    r = await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 5 }, gabi);
    check('leilão: lance abaixo do inicial recusado', r.status === 400);
    r = await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 500 }, gabi);
    check('leilão: lance acima do saldo recusado', r.status === 400);
    await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 20 }, duda);
    r = await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 20 }, rafa);
    check('leilão: lance igual ao atual não cobre (precisa superar)', r.status === 400);
    await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 35 }, rafa);
    await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 50 }, gabi);
    r = await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 55 }, gabi);
    check('leilão: quem está ganhando não cobre a si mesmo', r.status === 400);
    const telaoAuction = (await req('GET', '/api/state')).data.auction;
    check('leilão: lances públicos ao vivo, maior no topo (Gabi, 50)',
      telaoAuction.bidCount === 3 && telaoAuction.currentBid === 50 &&
      telaoAuction.leaderName === 'Gabi' && telaoAuction.nextBid === 51 &&
      telaoAuction.bids.map((b) => b.amount).join(',') === '20,35,50' &&
      (await stateOf(rafa)).auction.myBid === 35 &&
      (await stateOf(gabi)).auction.iAmLeader === true);
    r = await req('POST', '/api/host/action', { action: 'auctionSold' }, host);
    check('leilão VENDIDO: Gabi paga 50 inteiros, quem perdeu não paga nada',
      r.data.result.winnerName === 'Gabi' && r.data.result.paid === 50 &&
      (await balOf(gabi)) === 50 && (await balOf(duda)) === 75 && (await balOf(rafa)) === 100,
      JSON.stringify(r.data));
    check('leilão: item vendido sai da lista de aguardando',
      (await stateOf(host)).auctionItems.find((i) => i.id === auctionItem1).status === 'sold');
    r = await req('POST', '/api/host/action', { action: 'auctionSold' }, host);
    check('leilão: vendido de novo não debita duas vezes', r.status === 400 && (await balOf(gabi)) === 50);

    // sem lance não fecha; cancelar não debita e o item volta pra lista
    r = await req('POST', '/api/host/action',
      { action: 'auctionItemAdd', name: 'Caixa misteriosa nº 2', joke: 'O conteúdo é segredo de família.', minPrice: 10 }, host);
    const auctionItem2 = r.data.item.id;
    await req('POST', '/api/host/action', { action: 'auctionStart', itemId: auctionItem2 }, host);
    r = await req('POST', '/api/host/action', { action: 'auctionSold' }, host);
    check('leilão: VENDIDO sem lance não fecha', r.status === 400);
    r = await req('POST', '/api/host/action', { action: 'auctionCancel' }, host);
    check('leilão: cancelar não debita ninguém e item volta pra lista',
      r.status === 200 && (await balOf(duda)) === 75 &&
      (await stateOf(host)).auctionItems.find((i) => i.id === auctionItem2).status === 'waiting');

    // líder ficou sem saldo até o VENDIDO: lance anulado, próximo vence
    await req('POST', '/api/host/action', { action: 'auctionStart', itemId: auctionItem2 }, host);
    await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 80 }, rafa);
    r = await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 90 }, duda);
    check('leilão: lance acima do saldo atual recusado na oferta (Duda tem 75)', r.status === 400);
    await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 90 }, gabi);
    check('leilão: Gabi com 50 não oferta 90', (await balOf(gabi)) === 50);
    await req('POST', '/api/host/action', { action: 'adjustCoins', personId: rafaId, amount: -50, reason: 'prenda' }, host);
    r = await req('POST', '/api/host/action', { action: 'auctionSold' }, host);
    check('leilão: líder sem saldo no VENDIDO tem lance anulado e leilão segue aberto',
      r.status === 200 && r.data.annulled === 1 && r.data.auction.status === 'open' &&
      r.data.auction.currentBid === null && (await balOf(rafa)) === 50,
      JSON.stringify(r.data));
    await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 30 }, duda);
    r = await req('POST', '/api/host/action', { action: 'auctionSold' }, host);
    check('leilão: depois da anulação, próximo lance vence e paga o seu valor',
      r.data.result.winnerName === 'Duda' && r.data.result.paid === 30 && (await balOf(duda)) === 45);

    // VENDIDO pelo telão (controle remoto), só do leilão aberto
    r = await req('POST', '/api/host/action',
      { action: 'auctionItemAdd', name: 'Caixa misteriosa nº 3', joke: 'Quem levar, leva o mistério.', minPrice: 5 }, host);
    const auctionItem3 = r.data.item.id;
    await req('POST', '/api/host/action', { action: 'auctionStart', itemId: auctionItem3 }, host);
    await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 10 }, gabi);
    const openAuctionId = (await req('GET', '/api/state')).data.auction.id;
    r = await req('POST', '/api/telao/auction-sold', { auctionId: 'errado' });
    check('leilão: VENDIDO do telão com id errado recusado', r.status === 409 && (await balOf(gabi)) === 50);
    r = await req('POST', '/api/telao/auction-sold', { auctionId: openAuctionId });
    check('leilão: VENDIDO pelo telão debita só o vencedor',
      r.status === 200 && r.data.result.winnerName === 'Gabi' && (await balOf(gabi)) === 40);
    r = await req('POST', '/api/host/action', { action: 'adjustCoins', personId: dudaId, amount: -999 }, host);
    check('delfins: ajuste do anfitrião não deixa saldo negativo', r.status === 400);
    await req('POST', '/api/host/action', { action: 'resetCoins' }, host);
    const auctionHome = await (await fetch(BASE + '/')).text();
    check('leilão no front: aba no menu, página no telão, foto do anfitrião e banco de piadas',
      auctionHome.includes("{id:'leilao',label:'Leilão'") &&
      auctionHome.includes('telaoAuctionPageHtml') &&
      auctionHome.includes('auctionSoldBtn') &&
      auctionHome.includes('onAuctionPhoto') &&
      auctionHome.includes('AUCTION_JOKES') &&
      auctionHome.includes('dois milhões de reais') &&
      !auctionHome.includes('Leilão cego'));

    // lance rápido +10/+20 (Daniel, 25/12/2026): um toque soma sobre o
    // valor vigente no servidor e aparece no telão com nome/avatar/+delta
    check('leilão rápido no front: botões +10/+20, bum no telão e poll leve de 300ms',
      auctionHome.includes('quickBid(10)') || auctionHome.includes('quickBid(${inc})') &&
      auctionHome.includes('bum-banner') && auctionHome.includes('/api/auction-live') &&
      auctionHome.includes('setInterval(auctionLiveTick,300)'));
    r = await req('POST', '/api/host/action',
      { action: 'auctionItemAdd', name: 'Caixa do +10', joke: 'Um toque e bum.', minPrice: 10 }, host);
    const quickItemId = r.data.item.id;
    await req('POST', '/api/host/action', { action: 'auctionStart', itemId: quickItemId }, host);
    r = await req('POST', '/api/participant/action', { action: 'auctionBid', increment: 10 }, duda);
    check('leilão rápido: +10 sobre o inicial vai pra 20, com delta e líder',
      r.status === 200 && r.data.currentBid === 20 && r.data.delta === 10 &&
      r.data.leaderName === 'Duda' && r.data.auction.lastBid.delta === 10, JSON.stringify(r.data));
    r = await req('POST', '/api/participant/action', { action: 'auctionBid', increment: 20 }, rafa);
    check('leilão rápido: +20 soma sobre o vigente (20 -> 40)',
      r.status === 200 && r.data.currentBid === 40 && r.data.delta === 20);
    r = await req('POST', '/api/participant/action', { action: 'auctionBid', increment: 15 }, gabi);
    check('leilão rápido: incremento diferente de 10/20 recusado', r.status === 400);
    r = await req('POST', '/api/participant/action', { action: 'auctionBid', increment: 10 }, rafa);
    check('leilão rápido: líder não cobre a si mesmo', r.status === 400);
    const [simA, simB] = await Promise.all([
      req('POST', '/api/participant/action', { action: 'auctionBid', increment: 10, opId: 'quick-sim-a' }, gabi),
      req('POST', '/api/participant/action', { action: 'auctionBid', increment: 20, opId: 'quick-sim-b' }, duda),
    ]);
    const simAmounts = [simA.data.currentBid, simB.data.currentBid].sort((x, y) => x - y);
    check('leilão rápido: cliques simultâneos serializam sem valor errado (40 +10 +20 = 70)',
      simA.status === 200 && simB.status === 200 && simAmounts[1] === 70 &&
      [50, 60].includes(simAmounts[0]),
      JSON.stringify([simA.data, simB.data]));
    r = await req('POST', '/api/participant/action', { action: 'auctionBid', increment: 10, opId: 'quick-sim-a' }, gabi);
    const liveAuction = (await req('GET', '/api/auction-live')).data.auction;
    check('leilão rápido: toque duplo (mesmo opId) não dá dois lances',
      r.data.replayed === true && liveAuction.bidCount === 4 && liveAuction.currentBid === 70);
    check('leilão rápido: rota leve do telão traz nome, delta e valor do último lance',
      liveAuction.lastBid && liveAuction.lastBid.amount === 70 &&
      [10, 20].includes(liveAuction.lastBid.delta) && !!liveAuction.lastBid.personId &&
      !!liveAuction.lastBid.personName && liveAuction.bids.every((b) => b.delta > 0));
    await req('POST', '/api/host/action', { action: 'auctionCancel' }, host);
    check('leilão rápido: cancelar não debita ninguém',
      (await balOf(duda)) === 100 && (await balOf(rafa)) === 100 && (await balOf(gabi)) === 100);

    // karaokê (Daniel, 25/12/2026): pedir é grátis, furar custa 40 e
    // trava sem saldo, fila zerada pelo anfitrião
    await req('POST', '/api/host/action', { action: 'adjustCoins', personId: dudaId, amount: -70, reason: 'teste' }, host);
    r = await req('POST', '/api/participant/action', { action: 'karaokeRequest', catalogIndex: 0 }, duda);
    check('karaokê: pedir música é grátis, sem debitar delfin',
      r.status === 200 && (await balOf(duda)) === 30);
    const dudaFreeId = r.data.queueId;
    await req('POST', '/api/participant/action', { action: 'karaokeRequest', catalogIndex: 1 }, rafa);
    r = await req('POST', '/api/participant/action', { action: 'karaokeSkipQueue', queueId: dudaFreeId }, duda);
    check('karaokê: furar fila já é a próxima, não cobra', r.status === 400 && (await balOf(duda)) === 30);
    const rafaFreeId = (await req('GET', '/api/state')).data.karaoke.queue.find((q) => q.personName === 'Rafa').id;
    await req('POST', '/api/host/action', { action: 'adjustCoins', personId: rafaId, amount: -70, reason: 'teste' }, host);
    r = await req('POST', '/api/participant/action', { action: 'karaokeSkipQueue', queueId: rafaFreeId }, rafa);
    check('karaokê: furar fila por 40 trava sem saldo, sem debitar',
      r.status === 400 && /40 delfins/.test(r.data.error || '') && (await balOf(rafa)) === 30,
      JSON.stringify(r.data));
    await req('POST', '/api/host/action', { action: 'karaokeClearQueue' }, host);
    check('karaokê: fila zerada pelo anfitrião',
      (await req('GET', '/api/state')).data.karaoke.queue.length === 0);
    await req('POST', '/api/host/action', { action: 'resetCoins' }, host);

    // busca inteligente: erro de ortografia encontra a música certa e
    // só apresenta karaokê com letra incorporável, nunca a original.
    for (const [query, expected] of [
      ['evidensias', 'Evidências'],
      ['xeia de manias', 'Cheia de Manias'],
      ['tempo perdiddo', 'Tempo Perdido'],
    ]) {
      r = await req('POST', '/api/participant/karaoke-search', { query }, duda);
      check(`busca inteligente entende "${query}"`,
        r.status === 200 && r.data.options?.[0]?.title === expected &&
        r.data.options.every((o) => o.embeddable && o.videoId &&
          o.kind === 'karaoke-com-letra'),
        JSON.stringify(r.data).slice(0, 500));
    }
    r = await req('POST', '/api/participant/karaoke-search', { query: 'zzzzqqqq inexistente' }, duda);
    check('busca inteligente sem compatível devolve lista vazia ou sugestões do catálogo',
      r.status === 200 && Array.isArray(r.data.options) && Array.isArray(r.data.suggestions) &&
      r.data.suggestions.every((o) => o.source === 'catalogo' && o.embeddable));

    // karaokê: pedir do catálogo já entra com vídeo; por link também;
    // sem limite por pessoa: pode enfileirar várias, na ordem de adição
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRequest', catalogIndex: 0 }, rafa);
    check('karaokê: pedido do catálogo entra na fila com karaokê pronto',
      r.status === 200 && r.data.position === 1 && r.data.hasVideo === true);
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRequest', catalogIndex: 6 }, rafa);
    check('karaokê: mesma pessoa enfileira outra música, no fim da fila',
      r.status === 200 && r.data.position === 2);
    const rafaExtraId = r.data.queueId;
    await req('POST', '/api/host/action', { action: 'karaokeRemove', queueId: rafaExtraId }, host);
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRequest', url: 'https://youtu.be/dQw4w9WgXcQ', title: 'Música do link da Duda' }, duda);
    check('karaokê: link youtu.be extrai videoId', r.status === 200 && r.data.position === 2 && r.data.hasVideo === true);
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRequest', url: 'https://www.youtube.com/shorts/abc123XYZ-_', title: 'Short da Gabi' }, gabi);
    check('karaokê: link shorts extrai videoId', r.status === 200 && r.data.position === 3);
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRequest', url: 'https://exemplo.com/video' }, duda);
    check('karaokê: link inválido recusado', r.status === 400);

    // furar fila: 40 delfins, 1 vez por pessoa (Daniel, 25/12/2026)
    const gabiQueueId = (await req('GET', '/api/state')).data.karaoke.queue
      .find((q) => q.personName === 'Gabi').id;
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeSkipQueue', queueId: gabiQueueId }, gabi);
    const queueAfterSkip = (await req('GET', '/api/state')).data.karaoke.queue;
    check('karaokê: furar fila custa 40 e vai pra nº 1',
      r.status === 200 && r.data.balance === 60 && r.data.position === 1 &&
      queueAfterSkip[0].personName === 'Gabi');
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeSkipQueue', queueId: gabiQueueId }, gabi);
    check('karaokê: já é a próxima, furar não cobra de novo',
      r.status === 400 && (await balOf(gabi)) === 60);
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRequest', catalogIndex: 1 }, gabi);
    const gabiExtraId = r.data.queueId;
    check('karaokê: quem já tem pedido adiciona outra no fim',
      r.status === 200 && r.data.position === 4);
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeSkipQueue', queueId: gabiExtraId }, gabi);
    check('karaokê: furar fila é 1 vez por pessoa, segunda vez recusada sem cobrar',
      r.status === 400 && /1 vez por pessoa/.test(r.data.error || '') &&
      (await balOf(gabi)) === 60 &&
      (await stateOf(gabi)).me.karaokeSkipUsed === true, JSON.stringify(r.data));
    await req('POST', '/api/host/action', { action: 'karaokeRemove', queueId: gabiExtraId }, host);

    // tocar, votar 0-5 com timer (cantor não vota, +5 centavos ao votante),
    // maioria dos presentes fecha sozinha e cantor ganha média×5 centavos
    r = await req('POST', '/api/host/action', { action: 'karaokeNext' }, host);
    check('karaokê: anfitrião toca a próxima da fila',
      r.status === 200 && r.data.current.personName === 'Gabi' && r.data.current.videoId === 'abc123XYZ-_');
    r = await req('POST', '/api/host/action', { action: 'karaokeNext' }, host);
    check('karaokê: próxima com música tocando é recusada', r.status === 400);
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRequest', catalogIndex: 1 }, gabi);
    check('karaokê: cantando agora, já enfileira a próxima no fim',
      r.status === 200 && r.data.position === 3);
    const playingId = (await req('GET', '/api/state')).data.karaoke.current.id;
    r = await req('POST', '/api/telao/karaoke-ended', { currentId: playingId });
    const votingState = (await req('GET', '/api/state')).data.karaoke.current;
    check('karaokê: vídeo acabou no telão abre votação com timer de 30s',
      r.data.ok === true && votingState.status === 'voting' &&
      votingState.votingEndsAt > Date.now() && votingState.votingEndsAt <= Date.now() + 30000 &&
      votingState.eligibleVoters === 2, JSON.stringify(votingState));
    r = await req('POST', '/api/participant/action', { action: 'karaokeVote', stars: 5 }, gabi);
    check('karaokê: cantor não vota em si', r.status === 400);
    r = await req('POST', '/api/participant/action', { action: 'karaokeVote', stars: 5 }, duda);
    check('karaokê: votar não paga mais centavos',
      r.data.earnedCents === 0 && r.data.cents === 0 && (await balOf(duda)) === 100);
    r = await req('POST', '/api/participant/action', { action: 'karaokeVote', stars: 3 }, duda);
    check('karaokê: trocar nota não paga', r.data.earnedCents === 0 && r.data.cents === 0);
    r = await req('POST', '/api/participant/action', { action: 'karaokeVote', stars: 4 }, rafa);
    check('karaokê: maioria votou, fecha sozinha e cantor NÃO ganha centavos (só missão secreta)',
      r.data.closedVoting && r.data.closedVoting.avg === 3.5 && r.data.closedVoting.votes === 2 &&
      r.data.closedVoting.singerEarnedCents === 0 && (await balOf(gabi)) === 60 &&
      (await stateOf(gabi)).me.wallet.cents === 0, JSON.stringify(r.data));
    const karaokeAfter = (await req('GET', '/api/state')).data.karaoke;
    check('karaokê: histórico guarda a performance e current limpa',
      karaokeAfter.current === null && karaokeAfter.history[0].personName === 'Gabi');

    // item do catálogo toca direto, sem colar link
    r = await req('POST', '/api/host/action', { action: 'karaokeNext' }, host);
    check('karaokê: catálogo toca direto no telão, sem colar link',
      r.status === 200 && r.data.current.title === 'Evidências' &&
      r.data.current.videoId === telaoEco.karaokeCatalog[0].videoId, JSON.stringify(r.data));
    await req('POST', '/api/host/action', { action: 'karaokeFinish' }, host);
    r = await req('POST', '/api/participant/action', { action: 'karaokeVote', stars: 0 }, duda);
    check('karaokê: nota 0 é voto válido', r.status === 200 && r.data.stars === 0);
    r = await req('POST', '/api/host/action', { action: 'karaokeCloseVoting' }, host);
    check('karaokê: média 0 paga 0 centavos ao cantor',
      r.data.result.avg === 0 && r.data.result.singerEarnedCents === 0);
    const dudaQueueId = (await req('GET', '/api/state')).data.karaoke.queue[0].id;
    r = await req('POST', '/api/host/action', { action: 'karaokeRemove', queueId: dudaQueueId }, host);
    check('karaokê: anfitrião remove pedido da fila (sobra a que a Gabi enfileirou cantando)',
      r.status === 200 && (await req('GET', '/api/state')).data.karaoke.queue.length === 1);

    // poder de anfitrião no telão: selecionar qualquer da fila e iniciar
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRequest', catalogIndex: 2 }, rafa);
    const rafaPickId = r.data.queueId;
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRequest', catalogIndex: 3 }, duda);
    const dudaPickId = r.data.queueId;
    r = await req('POST', '/api/telao/karaoke-start', { queueId: dudaPickId });
    const afterPick = (await req('GET', '/api/state')).data.karaoke;
    check('telão: OK numa música fora de ordem inicia ela e o resto mantém a ordem',
      r.status === 200 && r.data.current.personName === 'Duda' &&
      afterPick.current.personName === 'Duda' &&
      afterPick.queue.map((q) => q.personName).join(',') === 'Gabi,Rafa',
      JSON.stringify(afterPick.queue));
    r = await req('POST', '/api/telao/karaoke-start', { queueId: rafaPickId });
    check('telão: trocar com música tocando pede confirmação e não corta',
      r.status === 409 && r.data.needsConfirm === true &&
      (await req('GET', '/api/state')).data.karaoke.current.personName === 'Duda');
    r = await req('POST', '/api/telao/karaoke-start', { queueId: rafaPickId, confirmReplace: true });
    const afterReplace = (await req('GET', '/api/state')).data.karaoke;
    check('telão: confirmar troca encerra a anterior sem votação e inicia a escolhida',
      r.status === 200 && afterReplace.current.personName === 'Rafa' &&
      afterReplace.queue.length === 1 && afterReplace.queue[0].personName === 'Gabi');
    // trocar de página para a música: sem votação, fila intacta
    const stopPlayingId = afterReplace.current.id;
    r = await req('POST', '/api/telao/karaoke-stop', { currentId: 'id-errado' });
    check('telão: parar com id errado não mexe na música',
      r.data.ok === false &&
      (await req('GET', '/api/state')).data.karaoke.current.personName === 'Rafa');
    r = await req('POST', '/api/telao/karaoke-stop', { currentId: stopPlayingId });
    const afterStop = (await req('GET', '/api/state')).data.karaoke;
    check('telão: trocar de página para a música sem votação e mantém a fila',
      r.status === 200 && r.data.ok === true && afterStop.current === null &&
      afterStop.queue.length === 1 && afterStop.queue[0].personName === 'Gabi' &&
      afterStop.history[0].personName === 'Rafa' && !afterStop.history[0].result,
      JSON.stringify(afterStop.history[0]));
    r = await req('POST', '/api/telao/karaoke-start', { queueId: afterStop.queue[0].id });
    check('telão: voltar ao karaokê inicia de novo a fila guardada',
      r.status === 200 && r.data.current.personName === 'Gabi');
    await req('POST', '/api/host/action', { action: 'karaokeFinish' }, host);
    await req('POST', '/api/host/action', { action: 'karaokeCloseVoting' }, host);
    check('telão: fila selecionável, confirmação e automático no front',
      home.includes('Fila do karaokê — setas escolhem, OK toca agora') &&
      home.includes('queue-pick') && home.includes('/api/telao/karaoke-start') &&
      home.includes('Sim, tocar essa agora') && home.includes('function maybeAutoStartNext') &&
      home.includes('Pausar automático'));

    // sem ranking de saldo público, nem se o anfitrião tentar ligar
    await req('POST', '/api/host/action', { action: 'economyRanking', show: true }, host);
    const ranking = (await req('GET', '/api/state')).data.economy.ranking;
    check('delfins: sem ranking de saldo público mesmo tentando ligar',
      Array.isArray(ranking) && ranking.length === 0,
      JSON.stringify(ranking));
    await req('POST', '/api/host/action', { action: 'economyRanking', show: false }, host);
    check('delfins: ranking some ao desligar',
      (await req('GET', '/api/state')).data.economy.ranking.length === 0);

    // economia desligada: transferência/furar fila recusados, ganho pausa
    await req('POST', '/api/participant/action', { action: 'karaokeRequest', title: 'Boate Azul', artist: 'Bruno & Marrone' }, duda);
    await req('POST', '/api/host/action', { action: 'economyToggle', enabled: false }, host);
    r = await req('POST', '/api/participant/action', { action: 'transfer', toPersonId: rafaId, amount: 1 }, duda);
    check('economia desligada: transferência recusada', r.status === 400 && /desligada/.test(r.data.error || ''));
    r = await req('POST', '/api/participant/action', { action: 'karaokeSkipQueue' }, duda);
    check('economia desligada: furar fila recusado', r.status === 400 && /desligada/.test(r.data.error || ''));
    r = await req('POST', '/api/host/action', { action: 'createPoll', question: 'quem dorme primeiro?' }, host);
    const offPollId = r.data.pollId;
    const offPoll = (await stateOf(rafa)).polls[0];
    r = await req('POST', '/api/participant/action', { action: 'vote', pollId: offPollId, optionId: offPoll.options[0].id }, rafa);
    check('economia desligada: ganho automático pausa', r.data.earned === 0 && (await balOf(rafa)) === 100);
    await req('POST', '/api/host/action', { action: 'economyToggle', enabled: true }, host);
    r = await req('POST', '/api/participant/action', { action: 'vote', pollId: offPollId, optionId: offPoll.options[1].id }, rafa);
    check('economia religada: voto segue sem pagar (só missão secreta)',
      r.data.earned === 0 && (await balOf(rafa)) === 100);
    await req('POST', '/api/host/action', { action: 'karaokeClearQueue' }, host);

    // dashboard do telão: estatísticas agregadas, sem saldo individual
    const statsState = (await req('GET', '/api/state')).data;
    check('dashboard: stats agregadas no estado público (sem carteira alheia)',
      statsState.stats && statsState.stats.expected === 25 &&
      statsState.stats.present >= 3 &&
      statsState.stats.delfins.circulation > 0 &&
      statsState.stats.delfins.transfers >= 1 &&
      statsState.stats.karaoke.sung >= 1 &&
      statsState.stats.dishes.total === 12 &&
      statsState.wallets === undefined,
      JSON.stringify(statsState.stats));

    // ===== Auditoria UX aprovada (23/12/2026) =====
    const homeUx = await (await fetch(BASE + '/')).text();
    check('ux: nenhuma confirmação nativa silenciosa no front',
      !homeUx.includes("confirm('") && !homeUx.includes('confirm(`') &&
      !homeUx.includes("prompt('") && homeUx.includes('function askConfirm') &&
      homeUx.includes('confirmBox'));
    check('ux: entrada sem código, janela de instalação primeiro e convite na aba Eu',
      homeUx.includes('Quem é você?') && homeUx.includes('renderPrelaunch') &&
      homeUx.includes('avatarEditorHtml') && homeUx.includes('contributionsHtml') &&
      homeUx.includes('function installInviteHtml') &&
      homeUx.includes('PRIMEIRA coisa ao acessar') && homeUx.includes('installInviteHtml(true)') &&
      homeUx.includes('if(!selectedGuest.noApp){ joinParty(); return; }') &&
      homeUx.includes('setAppLocked') && !homeUx.includes('joinPersonal'));
    check('ux: momento único com banner e badge sem competição',
      homeUx.includes('function activeMoment') && homeUx.includes('Agora é isso') &&
      homeUx.includes('momentBannerHtml'));
    check('ux: lojinha, Pix/NFC e ceia atrás de mais',
      homeUx.includes('Mais: enviar/receber delfins') &&
      homeUx.includes('Mais: lojinha da festa') &&
      homeUx.includes('Mais: ceia e outras coisas'));
    check('ux: anfitrião discreto no Mais da aba Eu, dentro do app (PWA iPhone)',
      homeUx.includes('Mais: ceia e outras coisas') &&
      homeUx.lastIndexOf('Anfitrião</b><small>Só para quem conduz') > homeUx.indexOf('Mais: ceia e outras coisas') &&
      homeUx.includes('function openHostFromApp') &&
      homeUx.includes("history.pushState(null,'','/anfitriao')") &&
      homeUx.includes('function backToParty') &&
      homeUx.includes("addEventListener('popstate'") &&
      homeUx.includes('← Voltar à festa'));
    check('ux: cockpit do anfitrião com desfazer',
      homeUx.includes('function hostCockpitHtml') && homeUx.includes('Agora na festa') &&
      homeUx.includes('Desfazer:'));
    check('reforma: ceia primeiro em janela flutuante + tour guiado',
      homeUx.includes('welcomeBox') && homeUx.includes('function maybeWelcome') &&
      homeUx.includes('Antes de tudo: a ceia') && homeUx.includes('TOUR_STEPS') &&
      homeUx.includes('Pedir música no karaokê') && homeUx.includes('Gastar delfins') &&
      homeUx.includes("partAction('confirmDish'") && homeUx.includes("partAction('completeTour'") &&
      homeUx.includes('Ver tour'));
    check('reforma: anfitrião em seções com grade e pessoas próprias',
      homeUx.includes('host-grid') && homeUx.includes('host-pessoas') &&
      homeUx.includes('function confirmSold') && homeUx.includes('function addDishHost') &&
      homeUx.includes('person-row'));
    check('ux: trocar de pessoa na aba Eu',
      homeUx.includes('Não sou eu / trocar de pessoa') && homeUx.includes('function switchPerson'));
    check('ux: acessibilidade mínima (fonte, alvos, contraste)',
      homeUx.includes('--muted:#5f4b36') && homeUx.includes('button{min-height:56px') &&
      homeUx.includes('.option{min-height:64px'));

    // pré-lançamento: bloquear de novo segura, liberar destrava;
    // foto própria e troca de avatar refletem no estado/feed.
    r = await req('POST', '/api/host/action', { action: 'setAppLocked', locked: true }, host);
    check('anfitrião bloqueia de novo', r.status === 200 && r.data.appLocked === true);
    r = await req('POST', '/api/participant/action', { action: 'buyShopItem', itemId: 'x' }, duda);
    check('bloqueado de novo: lojinha negada no servidor', r.status === 423);
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    r = await req('POST', '/api/participant/action', { action: 'setAvatar', kind: 'photo', photo: tinyPng }, duda);
    check('foto própria como avatar (bloqueado também pode)', r.status === 200 && r.data.avatar.kind === 'photo');
    const dudaState2 = (await req('GET', '/api/state', null, duda)).data;
    check('troca de avatar reflete no estado (URL versionada)',
      dudaState2.me.avatar.kind === 'photo' && /v=\d+/.test(dudaState2.me.avatar.url));
    r = await req('POST', '/api/host/action', { action: 'setAppLocked', locked: false }, host);
    check('liberar de novo destrava para o resto da suíte', r.status === 200 && r.data.appLocked === false && /liberado/i.test(r.data.message || ''));
    check('front do pré-lançamento sem chave/QR de pagamento',
      homeUx.includes('combina com o Daniel no grupo') &&
      !/dfsgomes/.test(homeUx) && homeUx.includes('Liberar o aplicativo agora'));
    check('anfitrião: liberar app só para uma pessoa, nas opções de cada participante',
      homeUx.includes('Liberar app só pra ele/ela') &&
      homeUx.includes('Bloquear app de novo') &&
      homeUx.includes('setPersonAppUnlocked') &&
      homeUx.includes('confirmGuestAppUnlock') &&
      homeUx.includes('app liberado só pra ele/ela') &&
      homeUx.includes('function myAppLocked') &&
      homeUx.includes('appLockedForMe'));
    check('anfitrião: botão de liberar aplicativo no topo de Pessoas, perto de liberar nome',
      homeUx.includes('id="host-pessoas"') &&
      homeUx.includes('appLockButtonHtml(true)') &&
      homeUx.includes('antes da contagem regressiva') &&
      homeUx.indexOf('appLockButtonHtml(true)') > homeUx.indexOf('id="host-pessoas"') &&
      homeUx.indexOf('appLockButtonHtml(true)') < homeUx.indexOf('${peopleHtml}'));

    // limite de 2 pedidos na fila por pessoa
    await req('POST', '/api/host/action', { action: 'karaokeClearQueue' }, host);
    r = await req('POST', '/api/participant/action', { action: 'karaokeRequest', catalogIndex: 0 }, duda);
    check('ux karaokê: 1º pedido entra', r.status === 200);
    r = await req('POST', '/api/participant/action', { action: 'karaokeRequest', catalogIndex: 1 }, duda);
    check('ux karaokê: 2º pedido entra', r.status === 200);
    r = await req('POST', '/api/participant/action', { action: 'karaokeRequest', catalogIndex: 2 }, duda);
    check('ux karaokê: 3º pedido recusado com mensagem clara',
      r.status === 400 && /2 músicas na fila/.test(r.data.error || ''), JSON.stringify(r.data));

    // desfazer: limpar fila, remover pedido, cancelar leilão, VENDIDO
    r = await req('POST', '/api/host/action', { action: 'karaokeClearQueue' }, host);
    check('ux desfazer: limpar fila registra desfazer',
      r.status === 200 && (await stateOf(host)).hostUndo &&
      /limpeza da fila/.test((await stateOf(host)).hostUndo.label));
    r = await req('POST', '/api/host/action', { action: 'hostUndo' }, host);
    check('ux desfazer: fila restaurada',
      r.status === 200 && (await req('GET', '/api/state')).data.karaoke.queue.length === 2,
      JSON.stringify(r.data));
    const uxQueueId = (await req('GET', '/api/state')).data.karaoke.queue[0].id;
    await req('POST', '/api/host/action', { action: 'karaokeRemove', queueId: uxQueueId }, host);
    r = await req('POST', '/api/host/action', { action: 'hostUndo' }, host);
    check('ux desfazer: pedido removido volta no lugar',
      r.status === 200 &&
      (await req('GET', '/api/state')).data.karaoke.queue[0].id === uxQueueId);
    await req('POST', '/api/host/action', { action: 'karaokeClearQueue' }, host);

    // lance registrando + remover item de teste + desfazer cancelar/VENDIDO
    r = await req('POST', '/api/host/action',
      { action: 'auctionItemAdd', name: 'TESTE ux', joke: 'pode ser um tijolo', minPrice: 10 }, host);
    const uxItemId = r.data.item && r.data.item.id;
    check('ux leilão: item de teste cadastrado', r.status === 200 && !!uxItemId, JSON.stringify(r.data));
    r = await req('POST', '/api/host/action', { action: 'auctionStart', itemId: uxItemId }, host);
    check('ux leilão: aberto', r.status === 200);
    const dudaMusicBalBefore = await balOf(duda);
    r = await req('POST', '/api/participant/action', { action: 'auctionBid', amount: 10 }, duda);
    const uxAuction = (await req('GET', '/api/state')).data.auction;
    check('ux leilão: lance registra de verdade (bug do confirm nativo)',
      r.status === 200 && uxAuction.currentBid === 10 && uxAuction.leaderName === 'Duda',
      JSON.stringify(r.data));
    // Conexão do lance (23/12/2026): keep-alive do servidor maior que o
    // do proxy, para a requisição reusada não morrer no meio da resposta.
    const ka = await fetch(BASE + '/healthz');
    check('conexão: keep-alive de 65s (proxy não reusa socket morto)',
      /timeout=65/.test(ka.headers.get('keep-alive') || ''), ka.headers.get('keep-alive') || '');
    r = await req('POST', '/api/host/action', { action: 'auctionCancel' }, host);
    check('ux leilão: cancelar não debita ninguém',
      r.status === 200 && (await balOf(duda)) === dudaMusicBalBefore);
    r = await req('POST', '/api/host/action', { action: 'hostUndo' }, host);
    check('ux desfazer: cancelar leilão reabre com lance intacto',
      r.status === 200 &&
      (await req('GET', '/api/state')).data.auction.status === 'open' &&
      (await req('GET', '/api/state')).data.auction.currentBid === 10);
    r = await req('POST', '/api/host/action', { action: 'auctionSold' }, host);
    check('ux leilão: VENDIDO debita só o vencedor',
      r.status === 200 && (await balOf(duda)) === dudaMusicBalBefore - 10, JSON.stringify(r.data));
    r = await req('POST', '/api/host/action', { action: 'hostUndo' }, host);
    check('ux desfazer: VENDIDO reabre e credita o vencedor de volta',
      r.status === 200 && (await balOf(duda)) === dudaMusicBalBefore &&
      (await req('GET', '/api/state')).data.auction.status === 'open');
    // Bug 25/12/2026 (Daniel, festa rolando): o painel manda
    // expectedBid/expectedLeaderId e o servidor comparava com campos
    // que só existem na view — todo VENDIDO pelo painel falhava e
    // ninguém era debitado. Conferência é contra o líder dos lances.
    const uxLeader = (await req('GET', '/api/state')).data.auction;
    r = await req('POST', '/api/host/action',
      { action: 'auctionSold', expectedBid: 999, expectedLeaderId: uxLeader.leaderId }, host);
    check('leilão VENDIDO painel: expectedBid divergente recusa sem debitar',
      r.status === 400 && (await balOf(duda)) === dudaMusicBalBefore &&
      (await req('GET', '/api/state')).data.auction.status === 'open',
      JSON.stringify(r.data));
    r = await req('POST', '/api/host/action',
      { action: 'auctionSold', expectedBid: uxLeader.currentBid, expectedLeaderId: uxLeader.leaderId }, host);
    check('leilão VENDIDO painel: com expectedBid do líder debita o vencedor (revenda pós-desfazer)',
      r.status === 200 && r.data.result.paid === 10 &&
      (await balOf(duda)) === dudaMusicBalBefore - 10, JSON.stringify(r.data));
    r = await req('POST', '/api/host/action',
      { action: 'auctionSold', expectedBid: uxLeader.currentBid, expectedLeaderId: uxLeader.leaderId }, host);
    check('leilão VENDIDO painel: repetir não debita duas vezes',
      r.status === 400 && (await balOf(duda)) === dudaMusicBalBefore - 10);
    const dudaEntries = (await stateOf(duda)).me.wallet.entries || [];
    check('leilão VENDIDO: extrato do vencedor mostra a compra',
      dudaEntries.some((e) => e.delta === -10 && /^Leilão: comprou /.test(e.reason || '')),
      JSON.stringify(dudaEntries.slice(0, 3)));
    r = await req('POST', '/api/host/action', { action: 'hostUndo' }, host);
    check('ux desfazer: revenda desfeita credita de volta para cancelar limpo',
      r.status === 200 && (await balOf(duda)) === dudaMusicBalBefore);
    await req('POST', '/api/host/action', { action: 'auctionCancel' }, host);
    r = await req('POST', '/api/host/action', { action: 'auctionItemRemove', itemId: uxItemId }, host);
    check('ux leilão: remover item de teste funciona',
      r.status === 200 &&
      !(await stateOf(host)).auctionItems.some((i) => i.id === uxItemId),
      JSON.stringify(r.data));

    // Lances simultâneos + polling: todas as respostas chegam inteiras
    // (persistência coalescida, sem fila de gravações integrais).
    r = await req('POST', '/api/host/action',
      { action: 'auctionItemAdd', name: 'TESTE simultâneo', joke: 'pode ser nada', minPrice: 10 }, host);
    const simItemId = r.data.item && r.data.item.id;
    await req('POST', '/api/host/action', { action: 'auctionStart', itemId: simItemId }, host);
    const simultaneas = await Promise.all([
      req('POST', '/api/participant/action', { action: 'auctionBid', amount: 10, opId: 'sim-1' }, duda),
      req('POST', '/api/participant/action', { action: 'auctionBid', amount: 11, opId: 'sim-2' }, rafa),
      req('GET', '/api/state'),
      req('GET', '/api/state', null, gabi),
    ]);
    const simAuction = (await req('GET', '/api/state')).data.auction;
    check('conexão: lances simultâneos + polling respondem todos, líder é o maior',
      simultaneas.every((x) => x.status === 200 || x.status === 400) &&
      simultaneas.slice(2).every((x) => x.status === 200) &&
      simAuction.currentBid === 11 && simAuction.leaderName === 'Rafa',
      JSON.stringify(simultaneas.map((x) => x.status)));
    await req('POST', '/api/host/action', { action: 'auctionCancel' }, host);
    await req('POST', '/api/host/action', { action: 'auctionItemRemove', itemId: simItemId }, host);

    // trocar de pessoa: sai, nome libera, sessão antiga cai, entra de novo
    const troca = await joinEco('Troca Teste', 'adulto');
    r = await req('POST', '/api/participant/action', { action: 'leaveParty' }, troca);
    check('ux trocar de pessoa: sai pelo próprio aparelho',
      r.status === 200 && /Troca Teste/.test(r.data.left || ''), JSON.stringify(r.data));
    const trocaState = (await req('GET', '/api/state', null, troca)).data;
    check('ux trocar de pessoa: sessão do aparelho cai (sem me)',
      !trocaState.me);
    r = await req('POST', '/api/participant/action', { action: 'vote' }, troca);
    check('ux trocar de pessoa: ação com sessão caída é recusada', r.status === 401);
    const troca2 = await joinEco('Troca Teste', 'adulto');
    check('ux trocar de pessoa: nome livre entra de novo com 100',
      !!troca2 && (await balOf(troca2)) === 100);
    // liberar nome pelo anfitrião derruba a sessão daquele aparelho
    const trocaPerson = (await stateOf(host)).people.find((x) => x.name === 'Troca Teste');
    const trocaRoster = (await stateOf(host)).roster.find((g) => g.personId === trocaPerson.id);
    if (trocaRoster) {
      await req('POST', '/api/host/action', { action: 'releaseGuest', rosterId: trocaRoster.id }, host);
    } else {
      await req('POST', '/api/host/action', { action: 'removePerson', personId: trocaPerson.id }, host);
    }
    check('ux liberar nome: sessão daquele aparelho cai',
      !(await req('GET', '/api/state', null, troca2)).data.me);

    // push só para momento começando: abrir votação avisa, lance não
    const pushBefore = mockLines().length;
    r = await req('POST', '/api/host/action', { action: 'createPoll', question: 'quem come o último pudim?' }, host);
    await sleep(300);
    const pushAfterPoll = mockLines().slice(pushBefore);
    check('ux push: momento começando avisa (votação aberta)',
      r.status === 200 && pushAfterPoll.some((l) => /votação aberta/.test((l.payload && l.payload.title) || '')),
      JSON.stringify(pushAfterPoll));
    await req('POST', '/api/host/action', { action: 'clearMoment' }, host);
    r = await req('POST', '/api/host/action', { action: 'hostUndo' }, host);
    check('ux desfazer: encerrar momento restaura o momento',
      r.status === 200 && !!(await req('GET', '/api/state')).data.moment);
    await req('POST', '/api/host/action', { action: 'clearMoment' }, host);

    // correções do teste por personas: própria música, contraste,
    // Ofertar visível, QR com código, lista buscável e telão sem vazio
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRequest', catalogIndex: 4 }, duda);
    const ownQueueId = r.data.queueId;
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRemoveOwn', queueId: ownQueueId }, rafa);
    check('personas: ninguém tira música de outra pessoa da fila',
      r.status === 400 && /só pode tirar/.test(r.data.error || ''));
    r = await req('POST', '/api/participant/action',
      { action: 'karaokeRemoveOwn', queueId: ownQueueId }, duda);
    check('personas: participante tira a própria música da fila',
      r.status === 200 &&
      !(await req('GET', '/api/state')).data.karaoke.queue.some((q) => q.id === ownQueueId),
      JSON.stringify(r.data));
    const homePersonas = await (await fetch(BASE + '/')).text();
    check('personas: confirmação central, aviso sem interceptar clique e ação ocupada avisa',
      homePersonas.includes('.confirm-overlay{align-items:center') &&
      homePersonas.includes('#msg{pointer-events:none}') &&
      homePersonas.includes('scroll-margin-bottom:150px') &&
      homePersonas.includes('ação anterior ainda está terminando') &&
      homePersonas.includes('function removeOwnKaraoke') &&
      homePersonas.includes('Tirar da fila'));
    check('personas: contraste explícito em busca, Mais e lance',
      homePersonas.includes('.karaoke-add-panel input{background:#fff;color:#2e2118') &&
      homePersonas.includes('details.mais{color:#2e2118}') &&
      homePersonas.includes('.bid-row.top{color:#3a2a00;background:#fdf3d7}'));
    check('personas: Ofertar nasce acima da barra inferior',
      homePersonas.includes('class="big auction-offer"') &&
      homePersonas.includes('.auction-offer{position:sticky;bottom:calc(104px'));
    check('personas: QR embute código e lista tem busca/atalhos por casa',
      homePersonas.includes("location.origin+'/'+(code?'?code='+encodeURIComponent(code):'')") &&
      homePersonas.includes('class="guest-search"') &&
      homePersonas.includes('house-jump') &&
      homePersonas.includes("id=\"house-${h}\""));
    check('personas: telão limita rolagem ao conteúdo real',
      homePersonas.includes('function clampTelaoScroll') &&
      homePersonas.includes('Math.min(max,window.scrollY') &&
      homePersonas.includes('Math.min(savedScrollY,telaoMaxScroll())'));

    // ---------- fila de músicas (24/12/2026): grátis, sem delfins ----------
    const musicStateOf = async () => (await req('GET', '/api/state')).data.music;
    let ms = await musicStateOf();
    check('músicas: fila inicial de pagode visível no estado público',
      ms.queue.length >= 10 && ms.queue[0].title === 'Cheia de Manias' &&
      ms.queue.some((q) => q.title === 'Deixa Acontecer') &&
      ms.queue.some((q) => q.title === 'Telegrama') &&
      ms.queue.some((q) => q.title === 'Tá Escrito'));
    const dudaBalMusic = await balOf(duda);
    r = await req('POST', '/api/participant/action',
      { action: 'musicRequest', playlistIndex: 1, opId: 'music-test-1' }, duda);
    check('músicas: duplicata da playlist já na fila é recusada sem cobrar',
      r.status === 400 && /já está na fila/.test(r.data.error || ''), JSON.stringify(r.data));
    // limpa a semeadura pelo anfitrião para testar pedidos do zero
    r = await req('POST', '/api/host/action', { action: 'musicClearQueue' }, host);
    check('músicas: anfitrião limpa a fila', r.status === 200 && (await musicStateOf()).queue.length === 0);
    r = await req('POST', '/api/host/action', { action: 'hostUndo' }, host);
    check('músicas: desfazer restaura a fila limpa',
      r.status === 200 && (await musicStateOf()).queue.length >= 10);
    r = await req('POST', '/api/host/action', { action: 'musicClearQueue' }, host);
    r = await req('POST', '/api/participant/action',
      { action: 'musicRequest', playlistIndex: 0, opId: 'music-test-2' }, duda);
    check('músicas: convidado adiciona da playlist sem custar delfins',
      r.status === 200 && (await balOf(duda)) === dudaBalMusic &&
      (await musicStateOf()).queue.some((q) => q.title === 'Cheia de Manias' && q.personName === 'Duda'),
      JSON.stringify(r.data));
    const dudaMusicId = (await musicStateOf()).queue.find((q) => q.personName === 'Duda').id;
    r = await req('POST', '/api/participant/action',
      { action: 'musicRequest', playlistIndex: 0, opId: 'music-test-2' }, duda);
    check('músicas: opId repetido não duplica o pedido',
      (await musicStateOf()).queue.filter((q) => q.title === 'Cheia de Manias').length === 1);
    await req('POST', '/api/participant/action', { action: 'musicRequest', playlistIndex: 1 }, duda);
    await req('POST', '/api/participant/action', { action: 'musicRequest', playlistIndex: 2 }, duda);
    r = await req('POST', '/api/participant/action', { action: 'musicRequest', playlistIndex: 3 }, duda);
    check('músicas: limite de 3 por pessoa com mensagem clara',
      r.status === 400 && /limite por pessoa/.test(r.data.error || ''), JSON.stringify(r.data));
    check('músicas: saldo intacto depois de 3 pedidos', (await balOf(duda)) === dudaBalMusic);
    const mariaMusica = await joinEco('Maria', 'adulto');
    r = await req('POST', '/api/participant/action',
      { action: 'musicRemoveOwn', queueId: dudaMusicId }, mariaMusica);
    check('músicas: ninguém tira pedido de outra pessoa', r.status === 400);
    r = await req('POST', '/api/participant/action',
      { action: 'musicRemoveOwn', queueId: dudaMusicId }, duda);
    check('músicas: participante tira o próprio pedido',
      r.status === 200 && !(await musicStateOf()).queue.some((q) => q.id === dudaMusicId));
    // telão: tocar, pular (ended avança), parar devolve pra frente
    ms = await musicStateOf();
    const firstMusicId = ms.queue[0].id;
    r = await req('POST', '/api/telao/music-start', { queueId: firstMusicId });
    ms = await musicStateOf();
    check('músicas telão: tocar tira da fila e vira atual com videoId',
      r.status === 200 && ms.current && ms.current.id === firstMusicId && !!ms.current.videoId);
    r = await req('POST', '/api/telao/music-start', { queueId: ms.queue[0].id });
    check('músicas telão: trocar sem confirmação pede confirmação', r.status === 409);
    r = await req('POST', '/api/telao/music-ended', { currentId: firstMusicId });
    ms = await musicStateOf();
    check('músicas telão: acabou, próxima entra sozinha',
      r.status === 200 && ms.current && ms.current.id !== firstMusicId);
    const musicPlayingId = ms.current.id;
    r = await req('POST', '/api/telao/music-stop', { currentId: musicPlayingId });
    ms = await musicStateOf();
    check('músicas telão: parar devolve a música pra frente da fila',
      r.status === 200 && ms.current === null && ms.queue[0].id === musicPlayingId);
    r = await req('POST', '/api/host/action', { action: 'musicNext' }, host);
    check('músicas: anfitrião toca a próxima pelo painel',
      r.status === 200 && !!(await musicStateOf()).current);
    r = await req('POST', '/api/host/action', { action: 'musicStop' }, host);
    check('músicas: anfitrião para e a música volta pra fila',
      r.status === 200 && (await musicStateOf()).current === null);
    r = await req('POST', '/api/telao/music-remove', { queueId: (await musicStateOf()).queue[0].id });
    check('músicas telão: remover item da fila', r.status === 200);
    r = await req('POST', '/api/telao/music-clear', {});
    check('músicas telão: limpar fila', r.status === 200 && (await musicStateOf()).queue.length === 0);
    const homeMusic = await (await fetch(BASE + '/')).text();
    check('músicas front: aba do participante, página do telão e sem delfins',
      homeMusic.includes("id:'musicas',label:'Músicas'") &&
      homeMusic.includes('function musicHtml') &&
      homeMusic.includes('function telaoMusicHtml') &&
      homeMusic.includes("navBtn('telaoMusicBtn','musicas'") &&
      homeMusic.includes('Não custa nenhum delfin') &&
      homeMusic.includes('/api/telao/music-ended') &&
      homeMusic.includes('function stopMusicForPageChange'));

    // Alexander sem limite + busca com erro + "a seguir" (24/12/2026)
    const alexMusic = (await req('POST', '/api/join', { rosterId: 'c1-alexander' })).data.token;
    const alexMusicState = (await req('GET', '/api/state', null, alexMusic)).data;
    check('músicas: Alexander identificado pelo rosterId e sem limite na tela',
      alexMusicState.me.rosterId === 'c1-alexander' && alexMusicState.me.musicUnlimited === true &&
      alexMusicState.music.unlimitedNames.includes('Alexander'));
    let alexOk = 0;
    for (let i = 0; i < 6; i++) {
      r = await req('POST', '/api/participant/action',
        { action: 'musicRequest', playlistIndex: i }, alexMusic);
      if (r.status === 200) alexOk++;
    }
    check('músicas: Alexander adiciona 6 músicas sem travar no limite de 3',
      alexOk === 6 && (await musicStateOf()).queue
        .filter((q) => q.personName === 'Alexander').length === 6,
      JSON.stringify(r.data));
    r = await req('POST', '/api/participant/action',
      { action: 'musicRequest', playlistIndex: 0 }, alexMusic);
    check('músicas: duplicata já na fila segue recusada até para o Alexander',
      r.status === 400 && /já está na fila/.test(r.data.error || ''));
    const zeMusica = await joinEco('Zé Música', 'adulto');
    const zeState = (await req('GET', '/api/state', null, zeMusica)).data;
    check('músicas: quem não é o Alexander continua com limite',
      !zeState.me.musicUnlimited);
    for (const i of [6, 7, 8]) {
      await req('POST', '/api/participant/action',
        { action: 'musicRequest', playlistIndex: i }, zeMusica);
    }
    r = await req('POST', '/api/participant/action',
      { action: 'musicRequest', playlistIndex: 9 }, zeMusica);
    check('músicas: outro participante trava na 4ª música (limite de 3)',
      r.status === 400 && /limite por pessoa/.test(r.data.error || ''),
      JSON.stringify(r.data));
    for (const [query, expected] of [
      ['xeia de manias', 'Cheia de Manias'],
      ['deixa acontecerr', 'Deixa Acontecer'],
      ['telegrama exaltasamba', 'Telegrama'],
    ]) {
      r = await req('POST', '/api/participant/music-search', { query }, alexMusic);
      check(`músicas busca entende "${query}" (erro de escrita, igual ao karaokê)`,
        r.status === 200 && r.data.options?.[0]?.title === expected &&
        (r.data.correctedQuery || '').includes(expected),
        JSON.stringify(r.data).slice(0, 400));
    }
    r = await req('POST', '/api/participant/music-search', { query: 'evidensias' }, alexMusic);
    check('músicas busca corrige "evidensias" e só oferece música de verdade do YouTube',
      r.status === 200 && (r.data.correctedQuery || '').startsWith('Evidências') &&
      r.data.options.length > 0 &&
      r.data.options.every((o) => o.embeddable && o.videoId &&
        !/karaok/i.test(`${o.title} ${o.channel || ''}`)),
      JSON.stringify(r.data).slice(0, 500));
    const homeNext = await (await fetch(BASE + '/')).text();
    const nextFn = homeNext.match(/function nextUpShouldShow\([\s\S]*?\n}/);
    const nextUpShouldShow = nextFn ? eval(`(function(){const NEXT_UP_SECONDS=20; return ${nextFn[0]};})()`) : null;
    check('a seguir: aviso nos últimos 20s, some sem próxima e cai pra destacado sem duração',
      !!nextUpShouldShow &&
      nextUpShouldShow(20, 200, 180, true) === true &&
      nextUpShouldShow(21, 200, 179, true) === false &&
      nextUpShouldShow(5, 200, 195, false) === false &&
      nextUpShouldShow(0, 0, 30, true) === true &&
      nextUpShouldShow(0, 0, 10, true) === false &&
      homeNext.includes('#nextUpBanner') &&
      homeNext.includes('function updateNextUpBanner') &&
      homeNext.includes('⏭ A seguir') &&
      homeNext.includes('next-up-pill'));
    check('músicas proporção: player do telão cabe em 1080p/720p e título longo quebra',
      homeNext.includes('body[data-view="telao"][data-telao-view="musicas"] #ytPlaceholder') &&
      homeNext.includes('calc((100dvh - 380px)*1.7778)') &&
      homeNext.includes('overflow-wrap:anywhere') &&
      homeNext.includes('pra você não tem limite'));
    // limpa a fila dos testes acima para o resetParty seguinte
    await req('POST', '/api/telao/music-clear', {});

    // ---------- alerta de entrada "(nome) entrou!" (24/12/2026) ----------
    const alertsBefore = (await req('GET', '/api/state')).data.entryAlerts || [];
    check('alerta entrou: estado expõe entryAlerts (telão)', Array.isArray(alertsBefore));
    const entrou1 = (await req('POST', '/api/join', { name: 'Entrou Teste' })).data;
    let alertsNow = (await req('GET', '/api/state')).data.entryAlerts;
    check('alerta entrou: primeira entrada dispara uma vez no telão',
      alertsNow.length === alertsBefore.length + 1 && alertsNow[0].name === 'Entrou Teste' &&
      alertsNow[0].personId === entrou1.personId && !!alertsNow[0].at,
      JSON.stringify(alertsNow[0]));
    const entrouAlertId = alertsNow[0].id;
    await req('POST', '/api/join', { name: 'Entrou Teste' }); // reabrir / ler QR de novo
    alertsNow = (await req('GET', '/api/state')).data.entryAlerts;
    check('alerta entrou: reabertura não redispara',
      alertsNow.length === alertsBefore.length + 1 && alertsNow[0].id === entrouAlertId);
    const hostAlerts = (await stateOf(host)).entryAlerts;
    check('alerta entrou: anfitrião recebe o mesmo alerta',
      hostAlerts[0].id === entrouAlertId && hostAlerts[0].name === 'Entrou Teste');
    const partAlerts = (await stateOf(entrou1.token)).entryAlerts;
    check('alerta entrou: participante só vê nome/horário, nada privado',
      partAlerts[0].name === 'Entrou Teste' &&
      Object.keys(partAlerts[0]).sort().join(',') === 'at,id,name,personId,rosterId');
    await req('POST', '/api/join', { name: 'Entrou Teste Dois' });
    alertsNow = (await req('GET', '/api/state')).data.entryAlerts;
    check('alerta entrou: segunda pessoa gera segundo alerta (fila no front)',
      alertsNow.length === alertsBefore.length + 2 && alertsNow[0].name === 'Entrou Teste Dois' &&
      alertsNow[1].name === 'Entrou Teste');
    server.kill(); await sleep(300); await startServer();
    alertsNow = (await req('GET', '/api/state')).data.entryAlerts;
    check('alerta entrou: restart não duplica nem apaga',
      alertsNow.length === alertsBefore.length + 2 && alertsNow[1].id === entrouAlertId);
    await req('POST', '/api/join', { name: 'Entrou Teste' });
    alertsNow = (await req('GET', '/api/state')).data.entryAlerts;
    check('alerta entrou: reentrar depois do restart segue sem duplicar',
      alertsNow.length === alertsBefore.length + 2);
    const homeEntry = await (await fetch(BASE + '/')).text();
    check('alerta entrou front: telão grande, anfitrião e lista de últimas entradas',
      homeEntry.includes('id="entryAlert"') && homeEntry.includes('function handleEntryAlerts') &&
      homeEntry.includes('function pumpEntryAlerts') && homeEntry.includes('entrou! 🎉') &&
      homeEntry.includes('function entryAlertsHostHtml') && homeEntry.includes('Últimas entradas') &&
      homeEntry.includes('body[data-view="telao"] #entryAlert') &&
      homeEntry.includes('body[data-view="host"] #entryAlert'));

    // ---- votação de decisão: presentes endereçados x leilão ----
    let dpState = (await req('GET', '/api/state')).data.decisionPoll;
    check('votação decisão: sobe aberta com as duas opções',
      dpState && dpState.status === 'open' && dpState.options.length === 2 &&
      dpState.options[0].id === 'presentes' && dpState.options[1].id === 'leilao' &&
      /presentes endereçados primeiro ou o leilão/.test(dpState.question));
    const dpVoter = await joinEco('Votante Decisão', 'adulto');
    const dpBalBefore = await balOf(dpVoter);
    r = await req('POST', '/api/participant/action', { action: 'decisionVote', optionId: 'presentes' }, dpVoter);
    dpState = (await stateOf(dpVoter)).decisionPoll;
    check('votação decisão: votar registra, tempo real no estado, sem delfins',
      r.status === 200 && dpState.myVote === 'presentes' &&
      dpState.counts[0] >= 1 && dpState.totalVotes >= 1 &&
      (await balOf(dpVoter)) === dpBalBefore);
    const dpTotal1 = dpState.totalVotes;
    r = await req('POST', '/api/participant/action', { action: 'decisionVote', optionId: 'leilao' }, dpVoter);
    dpState = (await stateOf(dpVoter)).decisionPoll;
    check('votação decisão: trocar move o voto, não duplica',
      r.status === 200 && dpState.myVote === 'leilao' && dpState.totalVotes === dpTotal1);
    r = await req('POST', '/api/host/action', { action: 'decisionPollControl', status: 'closed' }, host);
    dpState = (await req('GET', '/api/state')).data.decisionPoll;
    check('votação decisão: anfitrião encerra e resultado fica visível',
      r.status === 200 && dpState.status === 'closed' && dpState.totalVotes === dpTotal1);
    r = await req('POST', '/api/participant/action', { action: 'decisionVote', optionId: 'presentes' }, dpVoter);
    check('votação decisão: encerrada recusa voto novo com mensagem clara',
      r.status >= 400 && /encerrada/.test(r.data.error || ''));
    r = await req('POST', '/api/host/action', { action: 'decisionPollControl', status: 'open', reset: true }, host);
    dpState = (await req('GET', '/api/state')).data.decisionPoll;
    check('votação decisão: anfitrião reabre zerando votos',
      r.status === 200 && dpState.status === 'open' && dpState.totalVotes === 0);
    const homeDp = await (await fetch(BASE + '/')).text();
    check('votação decisão front: card na tela principal, painel e telão',
      homeDp.includes('function decisionPollHtml') &&
      homeDp.includes('decisionPollHtml(true)') &&
      homeDp.includes('decisionPollHtml(false)') &&
      homeDp.includes('Votação: presentes ou leilão primeiro?') &&
      homeDp.includes('Encerrar votação'));

    // bônus surpresa 40–70 (25/12/2026): migração única na carga credita
    // cada participante dentro do app com inteiro aleatório de 40 a 70,
    // extrato com origem, e restart não credita de novo.
    const bonusHostBefore = await stateOf(host);
    const bonusPeople = bonusHostBefore.people.length;
    const bonusCircBefore = bonusHostBefore.stats.delfins.circulation;
    const bonusBalBefore = Object.fromEntries(
      bonusHostBefore.wallets.map((w) => [w.name, w.balance]));
    server.kill(); await sleep(300);
    saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    delete saved.surpriseBonus20261225; // estado anterior a esta versão
    fs.writeFileSync(dataFile, JSON.stringify(saved));
    await startServer();
    const bonusState = (await req('GET', '/api/state')).data;
    const bonus = bonusState.surpriseBonus;
    check('bônus surpresa: todo mundo dentro ganhou inteiro de 40 a 70',
      !!bonus && bonus.awards.length === bonusPeople && bonusPeople > 0 &&
      bonus.awards.every((a) => Number.isInteger(a.amount) && a.amount >= 40 && a.amount <= 70) &&
      bonus.total === bonus.awards.reduce((s, a) => s + a.amount, 0),
      JSON.stringify(bonus));
    check('bônus surpresa: circulação subiu exatamente o total sorteado',
      bonusState.stats.delfins.circulation === bonusCircBefore + bonus.total,
      `${bonusCircBefore} -> ${bonusState.stats.delfins.circulation}, total ${bonus.total}`);
    const bonusHostAfter = await stateOf(host);
    check('bônus surpresa: saldo de cada um subiu o valor sorteado pra ele',
      bonus.awards.every((a) => {
        const w = bonusHostAfter.wallets.find((x) => x.name === a.name);
        return w && w.balance === (bonusBalBefore[a.name] || 0) + a.amount;
      }),
      JSON.stringify(bonusHostAfter.wallets));
    const dudaBonusEntry = (await stateOf(duda)).me.wallet.entries
      .find((e) => e.reason === 'Bônus surpresa do anfitrião');
    check('bônus surpresa: extrato mostra a origem e o valor sorteado',
      !!dudaBonusEntry && dudaBonusEntry.delta ===
        bonus.awards.find((a) => a.name === 'Duda').amount,
      JSON.stringify(dudaBonusEntry));
    server.kill(); await sleep(300); await startServer();
    const bonusRestart = (await req('GET', '/api/state')).data;
    check('bônus surpresa: restart não credita de novo (idempotente)',
      bonusRestart.surpriseBonus.total === bonus.total &&
      JSON.stringify(bonusRestart.surpriseBonus.awards) === JSON.stringify(bonus.awards) &&
      bonusRestart.stats.delfins.circulation === bonusState.stats.delfins.circulation);

    // segundo bônus surpresa 200–270 (25/12/2026): bônus novo, separado
    // do de 40–70, migração única na carga com registro próprio.
    const bonus2CircBefore = bonusRestart.stats.delfins.circulation;
    server.kill(); await sleep(300);
    saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    delete saved.surpriseBonus2_20261225; // estado anterior a esta versão
    fs.writeFileSync(dataFile, JSON.stringify(saved));
    await startServer();
    const bonus2State = (await req('GET', '/api/state')).data;
    const bonus2 = bonus2State.surpriseBonus2;
    check('bônus 200–270: todo mundo dentro ganhou inteiro de 200 a 270',
      !!bonus2 && bonus2.awards.length === bonusPeople && bonusPeople > 0 &&
      bonus2.awards.every((a) => Number.isInteger(a.amount) && a.amount >= 200 && a.amount <= 270) &&
      bonus2.total === bonus2.awards.reduce((sum, a) => sum + a.amount, 0),
      JSON.stringify(bonus2));
    check('bônus 200–270: circulação subiu exatamente o total e o bônus de 40–70 ficou intacto',
      bonus2State.stats.delfins.circulation === bonus2CircBefore + bonus2.total &&
      bonus2State.surpriseBonus.total === bonus.total,
      `${bonus2CircBefore} -> ${bonus2State.stats.delfins.circulation}, total ${bonus2.total}`);
    server.kill(); await sleep(300); await startServer();
    const bonus2Restart = (await req('GET', '/api/state')).data;
    check('bônus 200–270: restart não credita de novo (idempotente)',
      bonus2Restart.surpriseBonus2.total === bonus2.total &&
      JSON.stringify(bonus2Restart.surpriseBonus2.awards) === JSON.stringify(bonus2.awards) &&
      bonus2Restart.stats.delfins.circulation === bonus2State.stats.delfins.circulation);

    // resetParty zera moedas/fila/loja/leilão, preserva roster e pratos
    r = await req('POST', '/api/host/action', { action: 'resetParty' }, host);
    const afterReset = (await req('GET', '/api/state')).data;
    check('resetParty: moedas/fila/leilão zerados, lojinha, pratos e playlist de pagode resemeados',
      r.status === 200 && afterReset.people.length === 0 &&
      afterReset.karaoke.queue.length === 0 && afterReset.karaoke.current === null &&
      afterReset.shop.items.length === 17 && afterReset.auction === null &&
      afterReset.music.queue.length === 10 && afterReset.music.current === null &&
      afterReset.economy.enabled === true && afterReset.dishes.length === 12);
    const hostAfterReset = (await stateOf(host));
    check('resetParty: respostas da missão pré-festa e status sobrevivem',
      hostAfterReset.prepartyMissions.some((m) => m.name === 'Ana' && m.song === 'Cheia de Manias') &&
      !!hostAfterReset.notificationStatus);
    check('resetParty: itens do leilão com foto sobrevivem, todos aguardando',
      hostAfterReset.auctionItems.length === 4 &&
      hostAfterReset.auctionItems.every((i) => i.status === 'waiting') &&
      hostAfterReset.auctionItems.some((i) => i.photoUrl));
    r = await req('POST', '/api/roster', { partyCode: '4321' });
    check('resetParty: roster preservado (25 convidados)', r.status === 200 && r.data.guests.length === 25);
    const duda2 = await joinEco('Duda', 'adulto');
    check('resetParty: quem entra de novo começa com 100', (await balOf(duda2)) === 100);

  } finally {
    server.kill();
    try { fs.unlinkSync(dataFile); } catch {}
    try { fs.unlinkSync(pushMockFile); } catch {}
  }
  console.log(`\n${passed} passaram, ${failed} falharam`);
  process.exit(failed ? 1 : 0);
})();
