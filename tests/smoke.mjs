import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactDir = path.join(root, 'tests', 'artifacts', 'after');
const chromeCandidates = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'];
const chrome = chromeCandidates.find(candidate => candidate && fs.existsSync(candidate));
let failures = 0;
const checks = [];
const pageErrors = [];
const logErrors = [];
const networkRequests = [];

function report(name, passed, detail = '') {
  const line = `${passed ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`;
  console.log(line);
  checks.push(line);
  if (!passed) failures++;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function waitFor(predicate, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { const value = await predicate(); if (value) return value; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Timeout aguardando o Chrome ou o app.');
}

function normalize(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleUpperCase('pt-BR').replace(/[^A-Z0-9]+/g, ' ').trim();
}

async function main() {
  if (!chrome) throw new Error('Chrome não encontrado. Defina CHROME_PATH com o caminho de chrome.exe.');
  fs.mkdirSync(artifactDir, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'deixa-smoke-'));
  const port = await freePort();
  const url = process.env.DEIXA_TEST_URL || pathToFileURL(path.join(root, 'index.html')).href;
  const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', '--allow-file-access-from-files', `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let ws;
  try {
    const targets = await waitFor(() => fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.ok ? response.json() : null).then(list => list?.find(item => item.type === 'page')));
    ws = new WebSocket(targets.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let nextId = 0;
    const pending = new Map();
    ws.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Network.requestWillBeSent') networkRequests.push(message.params.request.url);
      if (message.method === 'Runtime.exceptionThrown') pageErrors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text || 'Exceção da página');
      if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') logErrors.push(message.params.entry.text);
      if (!message.id || !pending.has(message.id)) return;
      const request = pending.get(message.id); pending.delete(message.id);
      message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result);
    };
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params }));
    });
    async function evaluate(expression) {
      const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    }
    async function setViewport(width, height) {
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    }
    async function reloadPage() {
      await call('Page.reload', { ignoreCache: true });
      await waitFor(() => evaluate("document.readyState==='complete'&&!!document.querySelector('#characterSelect option')"));
      await waitFor(() => evaluate("document.querySelectorAll('#cards .answer-card').length===3||document.querySelector('#reveal').disabled"));
    }
    async function screenshot(name) {
      const result = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(artifactDir, name), Buffer.from(result.data, 'base64'));
    }
    async function chooseCharacter(name) {
      const encoded = JSON.stringify(name);
      const result = await evaluate(`(()=>{const norm=${normalize.toString()};const select=document.querySelector('#characterSelect');const option=[...select.options].find(item=>norm(item.value)===norm(${encoded}));if(!option)return false;select.value=option.value;select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
      if (!result) throw new Error(`Personagem não encontrado: ${name}`);
      await waitFor(() => evaluate("document.querySelectorAll('#cards .answer-card').length===3||document.querySelector('#reveal').disabled"));
    }
    async function roundSnapshot() {
      return evaluate(`(()=>{const cards=[...document.querySelectorAll('#cards .answer-card')];const norm=v=>String(v||'').normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').toLocaleUpperCase('pt-BR').replace(/[^A-Z0-9]+/g,' ').trim();return {count:cards.length,texts:cards.map(card=>norm(card.querySelector('.card-quote')?.textContent)),correct:cards.filter(card=>card.dataset.answer==='correct').length,speakersValid:cards.every(card=>{const id=card.dataset.cardId||'',match=id.match(/::(\\d+):(\\d+)$/);if(!match)return false;const scene=window.SCRIPT_DATA.scenes.find(item=>Number(item.number)===Number(match[1]));const line=scene?.lines[Number(match[2])];return line&&norm(line.speaker)===norm(card.querySelector('.card-speaker')?.textContent)}),labels:cards.map(card=>card.querySelector('.card-speaker')?.textContent.trim()),cue:document.querySelector('#cueText')?.textContent.trim(),revealDisabled:document.querySelector('#reveal')?.disabled}})()`);
    }
    await call('Runtime.enable');
    await call('Log.enable');
    await call('Network.enable');
    await call('Page.enable');
    await call('Page.navigate', { url });
    await waitFor(() => evaluate("document.readyState==='complete'&&!!document.querySelector('#characterSelect option')"));
    await waitFor(() => evaluate("document.querySelectorAll('#cards .answer-card').length===3"));
    await new Promise(resolve => setTimeout(resolve, 300));

    const fontStats = await evaluate(`(async()=>{await Promise.all([document.fonts.load('700 20px "Space Grotesk"'),document.fonts.load('400 12px "DM Sans"'),document.fonts.load('500 12px "DM Sans"'),document.fonts.load('600 12px "DM Sans"'),document.fonts.load('700 12px "DM Sans"'),document.fonts.load('400 11px "DM Mono"'),document.fonts.load('500 11px "DM Mono"'),document.fonts.load('700 11px "DM Mono"')]);await document.fonts.ready;const faces=[...document.fonts].filter(face=>['Space Grotesk','DM Sans','DM Mono'].includes(face.family.replaceAll('"','')));const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d'),sample='Reconhecer a fala — ação, memória';ctx.font='700 20px "Space Grotesk"';const loadedWidth=ctx.measureText(sample).width;ctx.font='700 20px "__sem_fonte_deixa__"';const fallbackWidth=ctx.measureText(sample).width;return {size:document.fonts.size,count:faces.length,statuses:faces.map(face=>face.status),loadedWidth,fallbackWidth,stack:getComputedStyle(document.querySelector('.mode-title')).fontFamily}})()`);
    const fontBytes=fs.readdirSync(path.join(root,'assets','fonts')).filter(name=>name.endsWith('.woff2')).reduce((sum,name)=>sum+fs.statSync(path.join(root,'assets','fonts',name)).size,0);
    report('quatro faces tipográficas locais carregam', fontStats.size >= 4 && fontStats.count >= 4 && fontStats.statuses.every(status => status === 'loaded'), `${fontStats.count} faces carregadas, document.fonts.size ${fontStats.size}`);
    report('Space Grotesk está aplicada, não apenas baixada', Math.abs(fontStats.loadedWidth-fontStats.fallbackWidth) > 0.1, `largura da família ${fontStats.loadedWidth.toFixed(2)} px; fallback ${fontStats.fallbackWidth.toFixed(2)} px`);
    report('fontes locais somam até 200 KB', fontBytes <= 200*1024, `${fontBytes} bytes WOFF2`);
    const origin=new URL(url).origin;
    const externalRequests=networkRequests.filter(request=>{if(request.startsWith('file:')||request.startsWith('data:'))return false;try{return new URL(request).origin!==origin}catch{return true}});
    report('carregamento sem requisições externas', externalRequests.length===0, `${networkRequests.length} recursos locais; ${externalRequests.length} externos`);
    let initial = await roundSnapshot();
    report('carrega sem erro de execução', pageErrors.length === 0, pageErrors[0] || 'sem exceções');
    report('carrega sem erros de console', logErrors.length === 0, logErrors[0] || 'sem erros');
    report('três cartas iniciais com textos distintos e uma correta', initial.count === 3 && new Set(initial.texts).size === 3 && initial.correct === 1, `${initial.count} cartas, ${new Set(initial.texts).size} textos, ${initial.correct} correta`);
    const initialStats = await evaluate("({characters:document.querySelector('#characterSelect').options.length,cue:document.querySelector('#cueText').textContent.trim()})");
    report('seletor contém 30 personagens', initialStats.characters === 30, `${initialStats.characters} opções`);
    report('deixa inicial não vazia', Boolean(initialStats.cue));
    const newProfile=await evaluate("({points:Number(document.querySelector('#points').textContent),tokens:document.querySelector('#shopBadge').textContent,reviewDisabled:document.querySelector('#reviewScriptButton').disabled,affordableText:document.querySelector('#themeList').textContent.includes('Faltam 200 fichas')})");
    report('perfil novo começa com zero pontos e fichas',newProfile.points===0&&newProfile.tokens==='0'&&newProfile.affordableText,`${newProfile.points} pontos, ${newProfile.tokens} fichas`);
    report('revisão do baralho ativo habilitada no menu',!newProfile.reviewDisabled);
    await setViewport(1440, 1000); await screenshot('desktop-1440x1000.png');
    await setViewport(768, 900); await screenshot('tablet-768x900.png');
    await evaluate("document.querySelector('#homeButton').click()");
    await waitFor(()=>evaluate("document.querySelector('#homeOverlay').classList.contains('open')"));
    await screenshot('home-open.png');
    await evaluate("document.querySelector('#reviewScriptButton').click()");
    await waitFor(()=>evaluate("document.querySelector('#reviewOverlay').classList.contains('open')&&document.activeElement.id==='reviewClose'"));
    const reviewMeta=await evaluate("({role:document.querySelector('.review-dialog').getAttribute('role'),modal:document.querySelector('.review-dialog').getAttribute('aria-modal'),labelledby:document.querySelector('.review-dialog').getAttribute('aria-labelledby'),title:document.querySelector('#reviewTitle').textContent,deck:document.querySelector('#reviewDeckMeta').textContent,focus:document.activeElement.id})");
    report('revisão pelo menu abre diálogo identificado e focado',reviewMeta.role==='dialog'&&reviewMeta.modal==='true'&&reviewMeta.labelledby==='reviewTitle'&&reviewMeta.focus==='reviewClose',JSON.stringify(reviewMeta));
    report('cabeçalho da revisão indica baralho e cena',normalize(reviewMeta.deck).includes(normalize('Dramaturgia LAB 08'))&&reviewMeta.deck.includes('Cena 1 de'),reviewMeta.deck);
    await screenshot('review-open.png');
    const focusCycle=await evaluate("(()=>{const overlay=document.querySelector('#reviewOverlay'),first=document.querySelector('#reviewClose'),last=document.querySelector('#reviewStart');last.focus();last.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true}));const forward=document.activeElement.id;first.focus();first.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true}));return {forward,backward:document.activeElement.id}})()");
    report('Tab circula dentro do diálogo da revisão',focusCycle.forward==='reviewClose'&&focusCycle.backward==='reviewStart',JSON.stringify(focusCycle));
    const reviewBalanceBefore=await evaluate("({points:document.querySelector('#points').textContent,hits:document.querySelector('#hits').textContent,streak:document.querySelector('#streak').textContent})");
    const speakerEdit=await evaluate(`(()=>{window.prompt=message=>{window.__promptMessage=message;return 'TESTE NOVO'};const text=[...document.querySelectorAll('.review-text')].find(input=>input.value.trim()==='Vi você olhando pra ele.');if(!text)return false;const select=text.parentElement.querySelector('.review-speaker');select.value='__NEW_SPEAKER__';select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    if(!speakerEdit)throw new Error('A fala original de A MÃE não apareceu na primeira cena para a verificação.');
    const editedActor=await evaluate("({prompt:window.__promptMessage,selected:[...document.querySelectorAll('.review-speaker')].some(select=>select.value==='TESTE NOVO')})");
    report('edição da fala aceita um personagem novo',editedActor.selected&&editedActor.prompt.includes('Nome do novo personagem'),editedActor.prompt);
    await evaluate("document.querySelector('#reviewClose').focus();document.querySelector('#reviewClose').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    const closedReview=await evaluate("({closed:!document.querySelector('#reviewOverlay').classList.contains('open'),focus:document.activeElement.id,hasActor:[...document.querySelector('#characterSelect').options].some(option=>option.value==='TESTE NOVO'),points:document.querySelector('#points').textContent,hits:document.querySelector('#hits').textContent,streak:document.querySelector('#streak').textContent})");
    report('Esc fecha revisão e devolve foco ao botão de origem',closedReview.closed&&closedReview.focus==='reviewScriptButton',closedReview.focus);
    report('personagem editado aparece no seletor e mantém placar',closedReview.hasActor&&closedReview.points===reviewBalanceBefore.points&&closedReview.hits===reviewBalanceBefore.hits&&closedReview.streak===reviewBalanceBefore.streak,JSON.stringify(closedReview));
    await evaluate("document.querySelector('#reviewScriptButton').click();window.__confirmMessage='';window.confirm=message=>{window.__confirmMessage=message;return true};localStorage.setItem('deixa-script-edits',JSON.stringify({...JSON.parse(localStorage.getItem('deixa-script-edits')||'{}'),'outro-baralho:7:0':{text:'manter'}}));document.querySelector('#restoreOriginalScript').click()");
    const restored=await evaluate("(()=>{const line=[...document.querySelectorAll('.review-text')].find(input=>input.value==='Vi você olhando pra ele.');const edits=JSON.parse(localStorage.getItem('deixa-script-edits')||'{}');return {line:!!line,confirm:window.__confirmMessage.includes('serão descartadas'),ours:Object.keys(edits).some(key=>key.startsWith('sample-default:')||key.startsWith('Dramaturgia Lab 08:')),other:edits['outro-baralho:7:0']?.text==='manter'}})()");
    report('restaurar devolve fala original e remove só as edições deste baralho',restored.line&&restored.confirm&&!restored.ours&&restored.other,JSON.stringify(restored));
    await evaluate("document.querySelector('#reviewStart').click()");

    for (const label of ['ALGUÉM QUE IA PASSANDO', 'A ROSA', 'A VELHA', 'MALDOROR']) {
      await chooseCharacter(label);
      const snapshot = await roundSnapshot();
      report(`${label}: três textos distintos e uma correta`, snapshot.count === 3 && new Set(snapshot.texts).size === 3 && snapshot.correct === 1, `${snapshot.count} cartas, ${new Set(snapshot.texts).size} textos, ${snapshot.correct} correta`);
      if (label === 'ALGUÉM QUE IA PASSANDO') {
        const othersAreReal = snapshot.speakersValid && snapshot.labels.filter(name => normalize(name) !== normalize(label)).length === 2;
        report('distratoras usam o falante real na carta e no áudio', othersAreReal, snapshot.labels.join(' / '));
        const before = await evaluate("({points:Number(document.querySelector('#points').textContent),hits:Number(document.querySelector('#hits').textContent)})");
        await evaluate("document.querySelector('#cards .answer-card[data-answer=wrong]').click()");
        const afterWrong = await evaluate("({points:Number(document.querySelector('#points').textContent),hits:Number(document.querySelector('#hits').textContent),button:document.querySelector('#reveal').textContent.trim()})");
        report('clicar na distratora não pontua e oferece próxima rodada', afterWrong.points === before.points && afterWrong.hits === before.hits && afterWrong.button === 'Próxima rodada', JSON.stringify(afterWrong));
        await evaluate("document.querySelector('#reveal').click()");
        await chooseCharacter(label);
        const beforeCorrect = await evaluate("({points:Number(document.querySelector('#points').textContent),hits:Number(document.querySelector('#hits').textContent),tokens:Number(document.querySelector('#shopBadge').textContent)})");
        await evaluate("document.querySelector('#cards .answer-card[data-answer=correct]').click()");
        const afterCorrect = await evaluate("({points:Number(document.querySelector('#points').textContent),hits:Number(document.querySelector('#hits').textContent),tokens:Number(document.querySelector('#shopBadge').textContent)})");
        const scoreGap=await evaluate("getComputedStyle(document.querySelector('.score-items>span')).gap");
        report('acerto soma 20 pontos e 20 fichas', afterCorrect.points === beforeCorrect.points + 20 && afterCorrect.tokens === beforeCorrect.tokens + 20 && afterCorrect.hits === beforeCorrect.hits + 1 && scoreGap==='4px', `${afterCorrect.points} pontos, ${afterCorrect.tokens} fichas, ${afterCorrect.hits} acertos; espaço ${scoreGap}`);
      }
    }

    await evaluate("document.querySelector('#shopButton').click()");
    const shop = await evaluate(`(()=>{const dialog=document.querySelector('#themeShop'),style=getComputedStyle(dialog),parse=s=>s.match(/[\\d.]+/g).map(Number),rgb=parse(style.color),bg=parse(style.backgroundColor),lin=v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4},l=c=>.2126*lin(c[0])+.7152*lin(c[1])+.0722*lin(c[2]),a=l(rgb),b=l(bg);return {open:dialog.open,items:dialog.querySelectorAll('.theme-option').length,contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)}})()`);
    report('loja abre, lista seis temas e tem contraste legível', shop.open && shop.items === 6 && shop.contrast >= 4.5, `${shop.items} temas, contraste ${shop.contrast.toFixed(2)}:1`);
    const shopLabels=await evaluate("({heading:document.querySelector('.theme-shop-balance').textContent.trim(),light:document.querySelector('[data-theme-id=light-green]').textContent.trim(),badge:document.querySelector('#shopButton').getAttribute('aria-label'),swatch:document.querySelector('#shopBadge').textContent})");
    report('loja comunica fichas e estado do tema em português',shopLabels.heading.includes('Suas fichas')&&shopLabels.light.includes('Faltam 180 fichas')&&shopLabels.badge.includes('20 fichas'),JSON.stringify(shopLabels));
    await screenshot('theme-shop.png');
    const noirOption=await evaluate("({present:!!document.querySelector('[data-theme-id=premium-noir]'),price:document.querySelector('[data-theme-id=premium-noir]')?.closest('.theme-option')?.textContent.includes('1.500 fichas')})");
    report('tema Premium Noir aparece na loja pelo preço combinado',noirOption.present&&noirOption.price,JSON.stringify(noirOption));
    await evaluate("document.querySelector('#themeShop').close()");

    await chooseCharacter('A MÃE');
    await evaluate("document.querySelector('#toast')?.style.setProperty('display','none')");
    await setViewport(390, 844); await screenshot('mobile-390x844.png');
    const width = await evaluate('({scroll:document.documentElement.scrollWidth,inner:window.innerWidth})');
    report('tela mobile 390px sem overflow horizontal', width.scroll <= width.inner + 1, `scrollWidth ${width.scroll}, innerWidth ${width.inner}`);

    await evaluate("localStorage.setItem('deixa-earned-v1','200');localStorage.setItem('deixa-spent-v1','0')");
    await reloadPage();
    await evaluate("document.querySelector('#shopButton').click()");
    let purchase=await evaluate("({points:document.querySelector('#points').textContent,tokens:document.querySelector('#shopPoints').textContent,button:document.querySelector('[data-theme-id=light-green]').textContent.trim()})");
    report('200 fichas deixam o tema de 200 disponível para compra',purchase.points==='200'&&purchase.tokens==='200'&&purchase.button==='Desbloquear · 200 fichas',JSON.stringify(purchase));
    await evaluate("document.querySelector('[data-theme-id=light-green]').click()");
    purchase=await evaluate("document.querySelector('[data-theme-id=light-green]').textContent.trim()");
    report('primeiro toque pede confirmação por quatro segundos',purchase==='Confirmar · 200 fichas',purchase);
    await new Promise(resolve=>setTimeout(resolve,4200));
    purchase=await evaluate("document.querySelector('[data-theme-id=light-green]').textContent.trim()");
    report('confirmação expira e volta ao estado inicial',purchase==='Desbloquear · 200 fichas',purchase);
    await evaluate("document.querySelector('[data-theme-id=light-green]').click();document.querySelector('#themeShopClose').click();document.querySelector('#shopButton').click()");
    purchase=await evaluate("document.querySelector('[data-theme-id=light-green]').textContent.trim()");
    report('outro toque cancela a compra pendente',purchase==='Desbloquear · 200 fichas',purchase);
    await evaluate("document.querySelector('[data-theme-id=light-green]').click()");
    await evaluate("document.querySelector('[data-theme-id=light-green]').click()");
    purchase=await evaluate("({points:document.querySelector('#points').textContent,tokens:document.querySelector('#shopPoints').textContent,badge:document.querySelector('#shopBadge').textContent,theme:document.documentElement.dataset.theme,unlocked:JSON.parse(localStorage.getItem('deixa-unlocked-themes-v1')||'[]').includes('light-green')})");
    report('compra reduz fichas, mantém pontos e aplica tema',purchase.points==='200'&&purchase.tokens==='0'&&purchase.badge==='0'&&purchase.theme==='light-green'&&purchase.unlocked,JSON.stringify(purchase));
    await reloadPage();
    const persistedPurchase=await evaluate("({points:document.querySelector('#points').textContent,tokens:document.querySelector('#shopBadge').textContent,theme:document.documentElement.dataset.theme,unlocked:JSON.parse(localStorage.getItem('deixa-unlocked-themes-v1')||'[]').includes('light-green')})");
    report('saldo e tema comprado persistem após recarregar',persistedPurchase.points==='200'&&persistedPurchase.tokens==='0'&&persistedPurchase.theme==='light-green'&&persistedPurchase.unlocked,JSON.stringify(persistedPurchase));
    const migrationBaseline=await evaluate("({unlocked:localStorage.getItem('deixa-unlocked-themes-v1'),appearance:localStorage.getItem('deixa-appearance')})");
    await evaluate("localStorage.setItem('deixa-points-v1','350');localStorage.removeItem('deixa-earned-v1');localStorage.removeItem('deixa-spent-v1')");
    await reloadPage();
    const migration=await evaluate("({points:document.querySelector('#points').textContent,tokens:document.querySelector('#shopBadge').textContent,earned:localStorage.getItem('deixa-earned-v1'),spent:localStorage.getItem('deixa-spent-v1'),legacy:localStorage.getItem('deixa-points-v1'),unlocked:localStorage.getItem('deixa-unlocked-themes-v1'),appearance:localStorage.getItem('deixa-appearance')})");
    report('migração antiga preserva placar, fichas e tema',migration.points==='350'&&migration.tokens==='350'&&migration.earned==='350'&&migration.spent==='0'&&migration.legacy==='350'&&migration.unlocked===migrationBaseline.unlocked&&migration.appearance===migrationBaseline.appearance,JSON.stringify(migration));
    await evaluate("localStorage.setItem('deixa-earned-v1','100');localStorage.setItem('deixa-spent-v1','250')");
    await reloadPage();
    const corruptBalance=await evaluate("({points:document.querySelector('#points').textContent,tokens:document.querySelector('#shopBadge').textContent,spent:localStorage.getItem('deixa-spent-v1')})");
    report('saldo gasto corrompido é limitado ao total ganho',corruptBalance.points==='100'&&corruptBalance.tokens==='0'&&corruptBalance.spent==='100',JSON.stringify(corruptBalance));
    await setViewport(360,844);
    const narrowHeader=await evaluate("({scroll:document.documentElement.scrollWidth,inner:window.innerWidth,badge:getComputedStyle(document.querySelector('#shopBadge')).fontSize})");
    report('selo de fichas cabe no cabeçalho a 360px',narrowHeader.scroll<=narrowHeader.inner+1&&Number.parseFloat(narrowHeader.badge)>=11,JSON.stringify(narrowHeader));
    await setViewport(1440,1000);

    await chooseCharacter('ALGUÉM QUE IA PASSANDO');
    const scarcity = await evaluate(`(()=>{const deck=window.SCRIPT_DATA.scenes,sceneNo=Number(document.querySelector('#sceneSelect').value),scene=deck.find(item=>Number(item.number)===sceneNo),player=document.querySelector('#characterSelect').value,norm=v=>String(v||'').replace(/\\s+/g,' ').trim().toLocaleLowerCase('pt-BR'),isPlayer=line=>String(line.speaker||'').normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').toLocaleUpperCase('pt-BR')===player.normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').toLocaleUpperCase('pt-BR'),target=scene.lines.find(line=>line.type==='dialogue'&&isPlayer(line)),other=scene.lines.find(line=>line.type==='dialogue'&&!isPlayer(line)&&norm(line.text)!==norm(target?.text));if(!target||!other)return false;for(const item of deck)if(item!==scene)item.lines.splice(0,item.lines.length);scene.lines.splice(0,scene.lines.length,target,other);document.querySelector('#sceneSelect').dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    if (!scarcity) throw new Error('Não foi possível construir o cenário de baralho curto para o smoke test.');
    await waitFor(() => evaluate("document.querySelector('#reveal').disabled"));
    const blocked = await evaluate("({cards:document.querySelectorAll('#cards .answer-card').length,disabled:document.querySelector('#reveal').disabled,message:document.querySelector('#cueText').textContent.trim()})");
    report('baralho curto não monta rodada nem permite revelar', blocked.cards === 0 && blocked.disabled && blocked.message.includes('poucas falas distintas'), `${blocked.cards} cartas; botão ${blocked.disabled?'desabilitado':'habilitado'}`);
    const importedDeck={schemaVersion:1,id:'pdf-review-smoke',reviewKey:'pdf-review-smoke',title:'Roteiro de teste',sourceLabel:'Roteiro de teste.pdf',characters:['ATOR TESTE'],parser:{engine:'legacy-import',engineVersion:'1.1.0',profileId:'test',profileVersion:1},scenes:[{number:1,title:'Cena teste',lines:[{type:'dialogue',speaker:'ATOR TESTE',text:'Texto original para revisar.'}]}]};
    await evaluate(`(()=>{localStorage.setItem('deixa-imported-decks',${JSON.stringify(JSON.stringify([importedDeck]))});localStorage.setItem('deixa-active-deck','sample-default')})()`);
    await reloadPage();
    await evaluate("document.querySelector('#cards .answer-card[data-answer=correct]')?.click()");
    const scoreBeforeDeckReview=await evaluate("({points:document.querySelector('#points').textContent,tokens:document.querySelector('#shopBadge').textContent,hits:document.querySelector('#hits').textContent,streak:document.querySelector('#streak').textContent})");
    await evaluate("document.querySelector('#homeButton').click()");
    const reviewTile=await evaluate("document.querySelector('.home-deck-review[aria-label=\"Revisar roteiro de Roteiro de teste\"]')!==null");
    report('baralho importado ganha botão próprio de revisão',reviewTile);
    await evaluate("document.querySelector('.home-deck-review[aria-label=\"Revisar roteiro de Roteiro de teste\"]').click()");
    await waitFor(()=>evaluate("document.querySelector('#reviewOverlay').classList.contains('open')"));
    const deckReview=await evaluate("({active:localStorage.getItem('deixa-active-deck'),meta:document.querySelector('#reviewDeckMeta').textContent,selected:document.querySelector('.review-speaker').value,points:document.querySelector('#points').textContent,tokens:document.querySelector('#shopBadge').textContent,hits:document.querySelector('#hits').textContent,streak:document.querySelector('#streak').textContent})");
    report('revisar outro baralho atualiza seleção e preserva placar',deckReview.active==='pdf-review-smoke'&&deckReview.meta.includes('Roteiro de teste')&&deckReview.meta.includes('Cena 1 de 1')&&deckReview.points===scoreBeforeDeckReview.points&&deckReview.tokens===scoreBeforeDeckReview.tokens&&deckReview.hits===scoreBeforeDeckReview.hits&&deckReview.streak===scoreBeforeDeckReview.streak,JSON.stringify(deckReview));
    await evaluate("window.prompt=message=>{window.__importPrompt=message;return 'TESTE NOVO'};const speaker=document.querySelector('.review-speaker');speaker.value='__NEW_SPEAKER__';speaker.dispatchEvent(new Event('change',{bubbles:true}))");
    await evaluate("document.querySelector('#reviewClose').focus();document.querySelector('#reviewClose').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    const sourcePreserved=await evaluate("(()=>{const decks=JSON.parse(localStorage.getItem('deixa-imported-decks')||'[]'),deck=decks.find(item=>item.id==='pdf-review-smoke'),edits=JSON.parse(localStorage.getItem('deixa-script-edits')||'{}');return {sourceSpeaker:deck?.scenes[0]?.lines[0]?.speaker,sourceText:deck?.scenes[0]?.lines[0]?.text,stableEdit:edits['pdf-review-smoke:1:0']?.speaker}})()");
    report('edições persistem sem alterar a cópia original importada',sourcePreserved.sourceSpeaker==='ATOR TESTE'&&sourcePreserved.sourceText==='Texto original para revisar.'&&sourcePreserved.stableEdit==='TESTE NOVO',JSON.stringify(sourcePreserved));
    await reloadPage();
    const importedAfterReload=await evaluate("({active:localStorage.getItem('deixa-active-deck'),reviewEnabled:!document.querySelector('#reviewScriptButton').disabled,hasNewSpeaker:[...document.querySelector('#characterSelect').options].some(option=>option.value==='TESTE NOVO'),activeTitle:document.querySelector('#deckScene').textContent})");
    report('baralho importado continua revisável após recarregar',importedAfterReload.active==='pdf-review-smoke'&&importedAfterReload.reviewEnabled&&importedAfterReload.hasNewSpeaker&&importedAfterReload.activeTitle==='ROTEIRO DE TESTE',JSON.stringify(importedAfterReload));
    await evaluate("document.querySelector('#homeButton').click();document.querySelector('#reviewScriptButton').click()");
    await waitFor(()=>evaluate("document.querySelector('#reviewOverlay').classList.contains('open')"));
    const persistedEdit=await evaluate("({title:document.querySelector('#reviewDeckMeta').textContent,speaker:document.querySelector('.review-speaker').value,text:document.querySelector('.review-text').value})");
    report('menu reabre a revisão importada com correção persistida',persistedEdit.title.includes('Roteiro de teste')&&persistedEdit.speaker==='TESTE NOVO'&&persistedEdit.text==='Texto original para revisar.',JSON.stringify(persistedEdit));
    await evaluate("document.querySelector('#reviewStart').click()");
    report('nenhum erro de página ou console nos cenários', pageErrors.length === 0 && logErrors.length === 0, pageErrors[0] || logErrors[0] || 'sem erros');
    await evaluate("localStorage.setItem('deixa-active-deck','sample-default')");
    await reloadPage();
    const normalLogErrorCount=logErrors.length;
    await call('Network.setBlockedURLs',{urls:['*assets/fonts/*']});
    await call('Page.reload',{ignoreCache:true});
    await waitFor(()=>evaluate("document.readyState==='complete'&&!!document.querySelector('#characterSelect option')"));
    const degraded=await evaluate(`(async()=>{await document.fonts.ready;const title=document.querySelector('.mode-title'),family=getComputedStyle(title).fontFamily;return {fontSize:document.fonts.size,stack:family,usesSans:family.includes('ui-sans-serif'),serifOnly:/^\\s*(?:"?Space Grotesk"?)\\s*$/i.test(family),cards:document.querySelectorAll('#cards .answer-card').length}})()`);
    report('bloquear as fontes mantém o app em sans-serif', degraded.usesSans && !degraded.serifOnly && degraded.cards===3, `${degraded.cards} cartas, fallback ${degraded.stack}`);
    for(const widthValue of [360,390,768,1440]){await setViewport(widthValue,widthValue<600?844:900);const measured=await evaluate('({scroll:document.documentElement.scrollWidth,inner:window.innerWidth})');report(`sem overflow com fallback a ${widthValue}px`,measured.scroll<=measured.inner+1,`scrollWidth ${measured.scroll}, viewport ${measured.inner}`)}
    const blockedErrors=logErrors.slice(normalLogErrorCount);
    report('fallback não causa exceções; bloqueios esperados registrados', pageErrors.length===0 && blockedErrors.every(error=>/blocked|ERR_BLOCKED_BY_CLIENT/i.test(error)), pageErrors[0]||blockedErrors[0]||'sem erros inesperados');
    await call('Network.setBlockedURLs',{urls:[]});
    await setViewport(1440,1000);
    await evaluate("localStorage.setItem('deixa-earned-v1','1500');localStorage.setItem('deixa-spent-v1','0');localStorage.setItem('deixa-unlocked-themes-v1',JSON.stringify(['verde-padrao']));localStorage.removeItem('deixa-appearance')");
    await reloadPage();
    await evaluate("document.querySelector('#shopButton').click();document.querySelector('[data-theme-id=premium-noir]').click();document.querySelector('[data-theme-id=premium-noir]').click()");
    const noirState=await evaluate("(()=>{const probes=[0,1,2,3,4,5].map(i=>{const node=document.createElement('div');node.className='card-art';node.dataset.artIndex=String(i);document.body.append(node);const image=getComputedStyle(node).backgroundImage;node.remove();return image});return {theme:document.documentElement.dataset.theme,points:document.querySelector('#points').textContent,tokens:document.querySelector('#shopBadge').textContent,unlocked:JSON.parse(localStorage.getItem('deixa-unlocked-themes-v1')||'[]').includes('premium-noir'),probes}})()");
    const allNoirArt=noirState.probes.every((image,index)=>image.includes(['noir-presenca.jpg','noir-enigma.jpg','noir-ritmo.jpg','noir-vigia.jpg','noir-rosa.jpg','noir-dueto.jpg'][index]));
    report('Premium Noir compra por 1.500 fichas, preserva placar e carrega as seis artes',noirState.theme==='premium-noir'&&noirState.points==='1500'&&noirState.tokens==='0'&&noirState.unlocked&&allNoirArt,JSON.stringify({...noirState,probes:noirState.probes.map(image=>image.split('/').pop())}));
    await screenshot('premium-noir.png');

  } finally {
    try { ws?.close(); } catch {}
    child.kill();
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 1200))]);
    for (let attempt = 0; attempt < 4; attempt++) {
      try { fs.rmSync(profile, { recursive: true, force: true }); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 300)); }
    }
  }
  if (failures) {
    console.error(`\n${failures} verificação(ões) falharam.`);
    if (pageErrors.length) console.error('Runtime.exceptionThrown:', pageErrors.join('\n'));
    if (logErrors.length) console.error('Log.entryAdded (error):', logErrors.join('\n'));
    process.exitCode = 1;
  } else console.log(`\nTodas as ${checks.length} verificações passaram.`);
}

main().catch(error => { console.error('FAIL smoke setup —', error.stack || error); process.exitCode = 1; });
