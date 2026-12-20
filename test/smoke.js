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
  const server = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DATA_FILE: dataFile, SESSION_SECRET: 'test-secret', DATABASE_URL: '', PUSH_MOCK_FILE: pushMockFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {}
      await sleep(200);
    }
    console.log('Delfesta — smoke test');

    let r = await req('GET', '/healthz');
    check('health check', r.status === 200 && r.data.ok);

    r = await req('POST', '/api/host/setup', { partyName: 'Teste', pin: '1234', pinConfirm: '9999' });
    check('PIN sem confirmação igual é recusado (armadilha 1)', r.status === 400);

    r = await req('POST', '/api/host/setup', { partyName: 'Natal Teste', pin: '1234', pinConfirm: '1234' });
    check('criar festa + PIN', r.status === 200 && r.data.token && /^\d{6}$/.test(r.data.partyCode), JSON.stringify(r.data));
    const host = r.data.token, code = r.data.partyCode;

    r = await req('POST', '/api/host/login', { pin: '0000' });
    check('login com PIN errado recusado', r.status === 401);
    r = await req('POST', '/api/host/login', { pin: '1234' });
    check('login do anfitrião', r.status === 200 && r.data.token);

    r = await req('POST', '/api/join', { partyCode: '000000', name: 'Ana' });
    check('código da festa errado recusado', r.status === 401);
    r = await req('POST', '/api/join', { partyCode: code, name: 'Ana', type: 'adulto' });
    check('participante entra e ganha código pessoal', r.status === 200 && /^\d{4}$/.test(r.data.personalCode));
    const ana = r.data.token, anaCode = r.data.personalCode;
    r = await req('POST', '/api/join', { partyCode: code, name: 'Ana' });
    check('reentrar sem código pessoal é recusado (não espia missão alheia)', r.status === 401 && r.data.needsPersonalCode);
    r = await req('POST', '/api/join', { partyCode: code, name: 'Ana', personalCode: anaCode });
    check('reentrar com código pessoal funciona', r.status === 200);
    r = await req('POST', '/api/join', { partyCode: code, name: 'Beto', type: 'adulto' });
    const beto = r.data.token;
    r = await req('POST', '/api/join', { partyCode: code, name: 'Ceci', type: 'crianca' });
    check('criança entra', r.status === 200);

    // jogo antes dos times: ponto pendente com aviso, nunca descartado
    r = await req('POST', '/api/participant/action', { action: 'gameResult', game: 'reacao', points: 7, detail: '300 ms' }, ana);
    check('ponto sem time fica pendente com aviso (armadilha 2)', r.status === 200 && r.data.pending === true && /PENDENTES/.test(r.data.warning || ''));
    r = await req('GET', '/api/state', null, host);
    check('anfitrião vê o ponto pendente', r.data.pendingPoints.length === 1);
    const pendingId = r.data.pendingPoints[0].id;

    r = await req('POST', '/api/host/action', { action: 'createTeams', names: ['Vermelho', 'Azul'] }, host);
    check('criar times', r.status === 200);
    r = await req('POST', '/api/host/action', { action: 'drawTeams' }, host);
    check('sortear times', r.status === 200);
    r = await req('GET', '/api/state', null, host);
    check('todos com time após sorteio', r.data.people.every((p) => p.teamId));
    const teamId = r.data.teams[0].id;

    r = await req('POST', '/api/host/action', { action: 'applyPendingPoints', pendingId }, host);
    check('aplicar ponto pendente ao time', r.status === 200 && r.data.pending === false);

    r = await req('POST', '/api/host/action', { action: 'addPoints', teamId, value: 10, reason: 'Quiz' }, host);
    check('lançar pontos', r.status === 200);
    r = await req('GET', '/api/state'); // telão, sem token
    const total = r.data.teams.reduce((a, t) => a + t.points, 0);
    check('telão lê placar (10 + 7 pendentes aplicados)', total === 17, 'total=' + total);
    check('telão não vê código da festa nem códigos pessoais',
      !JSON.stringify(r.data).includes(code) && !r.data.people[0].personalCode);

    // missões secretas
    r = await req('POST', '/api/host/action', { action: 'distributeMissions' }, host);
    check('distribuir missões', r.status === 200 && r.data.distributed === 3, JSON.stringify(r.data));
    const anaState = (await req('GET', '/api/state', null, ana)).data;
    const betoState = (await req('GET', '/api/state', null, beto)).data;
    check('participante vê a própria missão', !!anaState.me.mission.text);
    check('participante NÃO vê missão alheia',
      !JSON.stringify(anaState).includes(betoState.me.mission.text) || anaState.me.mission.text === betoState.me.mission.text);
    const telao = (await req('GET', '/api/state')).data;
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

    // pontos da missão: contagem pública, motivo neutralizado fora do anfitrião
    const anaMission = (await req('GET', '/api/state', null, host)).data.missions.find((m) => m.personName === 'Ana');
    const totalBeforeMission = (await req('GET', '/api/state')).data.teams.reduce((a, t) => a + t.points, 0);
    r = await req('POST', '/api/host/action', { action: 'markMissionDone', missionId: anaMission.id, points: 10 }, host);
    check('anfitrião confirma missão e lança pontos', r.status === 200);
    const telaoAfter = (await req('GET', '/api/state')).data;
    const totalAfterMission = telaoAfter.teams.reduce((a, t) => a + t.points, 0);
    check('pontos da missão entram na contagem do telão', totalAfterMission === totalBeforeMission + 10,
      `${totalBeforeMission} -> ${totalAfterMission}`);
    check('telão NÃO vê motivo "missão secreta" (feed nem placar)',
      !/missão secreta/i.test(JSON.stringify(telaoAfter.feed)) &&
      !/missão secreta/i.test(JSON.stringify(telaoAfter.scoreEntries)));
    const hostAfter = (await req('GET', '/api/state', null, host)).data;
    check('anfitrião vê o motivo completo da missão',
      /missão secreta/i.test(JSON.stringify(hostAfter.feed)) &&
      /missão secreta/i.test(JSON.stringify(hostAfter.scoreEntries)));

    // votação
    r = await req('POST', '/api/host/action', { action: 'createPoll', question: 'Bugiganga mais inútil?', options: ['X', 'Y'] }, host);
    const pollId = r.data.pollId;
    const poll = (await req('GET', '/api/state', null, ana)).data.polls[0];
    r = await req('POST', '/api/participant/action', { action: 'vote', pollId, optionId: poll.options[0].id }, ana);
    check('participante vota', r.status === 200);
    r = await req('GET', '/api/state');
    check('telão vê contagem, não voto individual', r.data.polls[0].counts[0] === 1 && !r.data.polls[0].votes);

    // impostor
    r = await req('POST', '/api/host/action', { action: 'startImpostor', word: 'panetone' }, host);
    check('iniciar impostor', r.status === 200);
    const anaImp = (await req('GET', '/api/state', null, ana)).data.impostor;
    const betoImp = (await req('GET', '/api/state', null, beto)).data.impostor;
    const impostorView = anaImp.iAmImpostor ? anaImp : betoImp;
    const normalView = anaImp.iAmImpostor ? betoImp : anaImp;
    check('impostor não vê a palavra; os outros veem', !impostorView.word && normalView.word === 'panetone');
    check('telão não vê palavra nem impostor antes da revelação',
      !(await req('GET', '/api/state')).data.impostor.word);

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

    // quiz com pontuação
    r = await req('POST', '/api/host/action',
      { action: 'createRound', type: 'quiz', title: 'Quiz teste', question: '2+2?', options: ['3', '4'], correctIndex: 1, points: 5 }, host);
    const roundId = r.data.roundId;
    const round = (await req('GET', '/api/state', null, ana)).data.rounds[0];
    check('participante não vê resposta certa do quiz', round.correctOption === undefined);
    await req('POST', '/api/participant/action', { action: 'answerRound', roundId, optionId: round.options[1].id }, ana);
    const before = (await req('GET', '/api/state')).data.teams.reduce((a, t) => a + t.points, 0);
    await req('POST', '/api/host/action', { action: 'closeRound', roundId }, host);
    const after = (await req('GET', '/api/state')).data.teams.reduce((a, t) => a + t.points, 0);
    check('quiz pontua quem acertou', after === before + 5, `${before} -> ${after}`);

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
    const telaoPush = JSON.stringify((await req('GET', '/api/state')).data);
    const betoPush = JSON.stringify((await req('GET', '/api/state', null, beto)).data);
    check('push: endpoint/chaves NÃO vazam para telão nem participante',
      !telaoPush.includes('push.exemplo') && !betoPush.includes('push.exemplo') &&
      !telaoPush.includes('privateKey') && !betoPush.includes('pushSubscribers'));
    r = await req('POST', '/api/host/push-broadcast', { title: 'Delfesta', body: 'A votação abriu!' }, ana);
    check('push: participante NÃO dispara broadcast', r.status === 401);
    r = await req('POST', '/api/host/push-broadcast', { title: 'Delfesta 🎉', body: 'A votação abriu!' }, host);
    check('push: broadcast do anfitrião envia e limpa inscrição morta (410)',
      r.status === 200 && r.data.sent === 1 && r.data.removed === 1, JSON.stringify(r.data));
    check('push: broadcast chegou ao aparelho vivo',
      mockLines().some((m) => m.endpoint.endsWith('/ana') && /votação abriu/.test(m.payload.body)));
    r = await req('GET', '/api/state', null, host);
    check('push: contagem cai após limpeza (1)', r.data.pushSubscribers === 1);

    // persistência em arquivo JSON
    await sleep(400);
    check('estado persistido em arquivo JSON', fs.existsSync(dataFile) && JSON.parse(fs.readFileSync(dataFile, 'utf8')).party.name === 'Natal Teste');

    // página principal servida
    const home = await (await fetch(BASE + '/')).text();
    check('frontend servido', home.includes('Delfesta') && home.includes('Quem sou eu'));
    check('frontend detecta celular x computador/TV', home.includes('detectDevice') && home.includes('data-device') && home.includes('deviceBadge'));
    check('frontend tem abas de celular e QR de entrada na TV', home.includes('tabbar') && home.includes('joinQr'));
    check('frontend tem logotipo e tipografia de identidade',
      home.includes('wordmark') && home.includes('/icon.svg') && home.includes('font-display'));

    // PWA instalável: manifest, ícones e service worker servidos
    const manifestRes = await fetch(BASE + '/manifest.webmanifest');
    const manifest = await manifestRes.json().catch(() => ({}));
    check('manifest servido (Delfesta, standalone, ícones 192/512/maskable)',
      manifestRes.ok && manifest.short_name === 'Delfesta' && manifest.display === 'standalone' &&
      manifest.icons.some((i) => i.sizes === '192x192') &&
      manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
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
    check('botão de instalar (Android) e instrução iPhone no frontend',
      home.includes('beforeinstallprompt') && home.includes('Instalar o Delfesta') &&
      home.includes('Adicionar à Tela de Início') && home.includes('isStandalone'));

    // keep-alive: só na janela da festa (25/12 16h–03h SP = 19h–06h UTC), só 2026
    const wfPath = path.join(__dirname, '..', '.github', 'workflows', 'keep-alive-natal.yml');
    if (fs.existsSync(wfPath)) {
      const wf = fs.readFileSync(wfPath, 'utf8');
      check('workflow keep-alive só no dia 25 (cron UTC + trava de ano + manual)',
        wf.includes("cron: '3,13,23,33,43,53 19-23 25 12 *'") &&
        wf.includes("cron: '3,13,23,33,43,53 0-5 26 12 *'") &&
        wf.includes('workflow_dispatch') && wf.includes('2026') &&
        wf.includes('https://delfesta.onrender.com/healthz') &&
        !/cron: '\*\/10 \* \* \* \*'/.test(wf));
    } else {
      // Subir arquivo de workflow exige permissão "Workflows" do app do
      // GitHub; enquanto ela não é concedida, o arquivo vive só no local.
      console.log('  ⚠️  workflow keep-alive ainda não está no repositório (permissão Workflows pendente)');
    }
  } finally {
    server.kill();
    try { fs.unlinkSync(dataFile); } catch {}
    try { fs.unlinkSync(pushMockFile); } catch {}
  }
  console.log(`\n${passed} passaram, ${failed} falharam`);
  process.exit(failed ? 1 : 0);
})();
