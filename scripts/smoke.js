'use strict';
// Drives the real app against the local test server and takes screenshots.
// Never uses the "tun" mode (except on a Linux of GitHub, at the end), and "system proxy" writes to a registry key (on Linux a file) made for this run, so the
// machine's own network settings stay untouched. The clock and country it may change are those in a file.
// Usage: node scripts/smoke.js <output-dir> [path-to-exe]
const fs = require('fs'); const path = require('path'); const http = require('http');
const { spawn, execFile } = require('child_process');
const fx = require('../test/fixture');
const startXray = require('../test/xray-server');
const { SystemProxy, ps } = require('../src/lib/sysproxy');
const { DeskProxy } = require('../src/lib/desk');

const { LINUX } = fx;
const key = LINUX ? path.join(fx.dir, `RahaSmoke-${process.pid}.json`) : `HKCU:\\Software\\RahaSmoke-${process.pid}`;

const out = path.resolve(process.argv[2]);
const packed = process.argv[3];
const root = path.join(__dirname, '..');
fs.mkdirSync(out, { recursive: true });
const problems = [];
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${extra}`); if (!ok) problems.push(name); };

(async () => {
  await fx.setup();
  if (!LINUX) await ps(`New-Item -Path '${key}' -Force|Out-Null;Set-ItemProperty '${key}' ProxyEnable 0 -Type DWord`);
  const winProxy = () => new (LINUX ? DeskProxy : SystemProxy)({ key }).read();
  const xr = await startXray();
  const PICK = ['xtls', 'xreality', 'kcpvmess']; // by way of Xray
  let published = '99.1.0';
  const sub = http.createServer((q, r) => {
    if (q.url.startsWith('/latest/')) { r.end(['Setup-#.exe', 'Portable-#.exe', 'Linux-#.AppImage', 'Linux-#.deb'].map((k) => `${'0'.repeat(64)}  Raha-${k.replace('#', published)}\n`).join('')); return; }
    if (q.url.startsWith('/download/')) { r.setHeader('content-length', 150e6); if (q.method === 'HEAD') r.end(); else r.write(Buffer.alloc(30e6)); return; }
    r.setHeader('subscription-userinfo', `upload=1073741824; download=21474836480; total=107374182400; expire=${Math.floor(Date.now() / 1000) + 23 * 86400}`);
    r.setHeader('profile-title', `base64:${Buffer.from('ساب آزمایشی').toString('base64')}`);
    r.end(Buffer.from(`${[...fx.servers, ...xr.servers.filter((s) => PICK.includes(s.id))].map((s) => s.raw).join('\n')}\nvless://bf000d23-0752-40b4-affe-68f7707a9661@h.example:80?type=xhttp#xhttp-open`).toString('base64'));
  });
  await new Promise((r) => sub.listen(0, '127.0.0.1', r));
  const port = await fx.freePort();
  const data = path.join(fx.dir, 'app');
  // Whatever this computer speaks, the checks below read Persian.
  fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(path.join(data, 'data.json'), JSON.stringify({ settings: { language: 'fa' } }));
  const pc = path.join(fx.dir, 'pc.json'); const HOME = { zone: 'Tonga Standard Time', nation: '231' };
  fs.writeFileSync(pc, JSON.stringify({ ...HOME, automatic: true })); const computer = () => { const { zone, nation } = JSON.parse(fs.readFileSync(pc, 'utf8')); return { zone, nation }; };
  const exe = packed || path.join(root, 'node_modules', 'electron', 'dist', LINUX ? 'electron' : 'electron.exe');
  // The app pauses its live lists while another window covers it; the flag keeps that out of the test.
  const child = spawn(exe, [...(packed ? [] : [root]), `--data=${data}`, `--proxy-key=${key}`, `--computer=${pc}`, `--remote-debugging-port=${port}`,
    // Without the graphics card: where its process cannot start, taking a picture may wait forever.
    '--disable-features=CalculateNativeWinOcclusion', '--disable-gpu', ...(LINUX ? [] : ['--offscreen']), `--releases=http://127.0.0.1:${sub.address().port}`, `--speed-url=http://${fx.HIDDEN}:${fx.webPort}/file`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = ''; child.stderr.on('data', (d) => { stderr += d; });
  let ws; let n = 0; const wait = new Map();
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++n; wait.set(id, [resolve, reject]);
    setTimeout(() => reject(new Error(`no answer to ${method} ${params.expression || ''}`.slice(0, 160))), 45000).unref();
    ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const shot = async (name) => { await fx.sleep(250); const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(r.data, 'base64')); };
  const until = async (expr, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(expr)) return true; await fx.sleep(150); } return false; };
  try {
    let target;
    for (let i = 0; i < 100 && !target; i++) {
      await fx.sleep(200);
      target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null);
    }
    if (!target) throw new Error(`window did not open\n${stderr}`);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id) { const [a, b] = wait.get(m.id); wait.delete(m.id); if (m.error) b(new Error(m.error.message)); else a(m.result); }
      if (m.method === 'Runtime.exceptionThrown') problems.push(`exception: ${m.params.exceptionDetails.exception?.description}`);
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push(`console: ${m.params.entry.text}`);
    };
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
    check('window renders', await until("!!document.querySelector('.power')"));
    await shot('1-empty');
    const mixed = await fx.freePort();
    await js(`raha.call('settings',{mode:'proxy',mixedPort:${mixed},testUrl:'http://${fx.HIDDEN}:${fx.webPort}/generate_204',bypassIran:false,autoReconnect:false})`);
    await js("go('servers')"); await shot('1-servers-empty');
    await js("(()=>{const b=$('addBox');b.value='vless://a@b:1\\nhttps://c.d/sub';b.dispatchEvent(new Event('input'))})()");
    check('the add box says what was pasted', await js("/۱ لینک ساب و ۱ کانفیگ/.test($('addHint').textContent)"), await js("$('addHint').textContent"));
    await js(`(()=>{const b=$('addBox');b.value='http://127.0.0.1:${sub.address().port}/sub';b.dispatchEvent(new Event('input'));addText()})()`);
    check('subscription added from the UI', await until('S.servers.length===15'), await js('S.servers.length'));
    check('subscription title and quota', await js("S.subs[0].name==='ساب آزمایشی'&&S.subs[0].info.total>0"));
    check('unencrypted xhttp explains itself', await js("S.servers.filter(s=>!s.ok).length===1&&/رمزنگاری/.test(S.servers.find(s=>!s.ok).unsupported)"));
    await js("[...document.querySelectorAll('.btn')].find(b=>b.textContent.includes('تست پینگ')).click()");
    check('latency test from the UI', await until('S.servers.filter(s=>s.delay>0).length===14', 25000), await js('S.servers.filter(s=>s.delay>0).length'));
    await until("document.querySelector('[data-speed]')?.disabled===false", 60000); await js("document.querySelector('[data-speed]').click()");
    check('the speed test says what it costs', await until("$('dlg').open") && await js("/مگابایت/.test($('dlg').textContent)"), await js("$('dlg').textContent")); await shot('2-speed-ask');
    await js("document.querySelector('#dlg .btn.main').click()");
    check('it shows how far it is', await until("S.speeding?.total===14&&/توقف/.test(document.querySelector('[data-speed]').textContent)&&!!document.querySelector('.rate.wait')", 25000), await js('JSON.stringify(S.speeding)')); await shot('2-speed-now');
    check('every server gets its speed', await until("!S.speeding&&S.servers.filter(s=>s.speed>0).length===14&&document.querySelectorAll('.rate.g').length===14", 90000), await js("document.querySelectorAll('.rate.g').length"));
    await until("document.querySelector('[data-speed]')?.disabled===false", 60000); await js("document.querySelector('[data-speed]').click()"); await until("$('dlg').open"); await js("document.querySelector('#dlg .btn.main').click()"); await until('!!S.speeding');
    await js("document.querySelector('[data-speed]').click()"); check('and it can be stopped', await until("!S.speeding&&/تست سرعت/.test(document.querySelector('[data-speed]').textContent)"));
    await js("[...document.querySelectorAll('.btn')].find(b=>b.textContent.includes('سریع‌ترها')).click()");
    check('fastest first goes by the measured speed', await js("(()=>{const l=[...document.querySelectorAll('[data-rate]')].map(x=>S.servers.find(s=>s.id===x.dataset.rate).speed||0);return l.every((v,i)=>!i||l[i-1]>=v)})()"));
    await shot('2-servers'); await js("[...document.querySelectorAll('.btn')].find(b=>b.textContent.includes('سریع‌ترها')).click()");
    await fx.sleep(3500); await js("[...document.querySelectorAll('.srv')].at(-1).scrollIntoView()"); await shot('2-servers-end');
    await js("raha.call('select',S.servers.find(s=>s.name==='xreality').id)");
    // The app itself keeps the port open while "off".
    const hidden = `http://${fx.HIDDEN}:${fx.webPort}/`;
    check('the proxy section starts empty and closed', await js("S.pool.status==='off'&&!proxyList().length") && await fx.curl(mixed, hidden) === null);
    await js("go('proxy')"); await shot('9-proxy-empty');
    await js("[...document.querySelectorAll('.btn')].find(b=>b.textContent.includes('آوردن')).click()");
    check('servers of the VPN can be brought over', await until('proxyList().length===15&&vpnList().length===15&&S.subs.length===2'));
    check('the proxy opens by itself, the VPN is off', await until("S.state.status==='off'&&S.pool.status==='on'"), await js('JSON.stringify(S.pool)'));
    check('every server is measured', await until('S.stats.filter(x=>x.alive).length===14', 25000), await js('JSON.stringify(S.stats.filter(x=>!x.alive))'));
    check('the proxy passes traffic', await fx.curl(mixed, hidden) === 'through-the-tunnel');
    check('lowest ping uses one server', await js('S.stats.filter(x=>x.used).length===1'));
    await js("[...document.querySelectorAll('.opt')].find(b=>b.textContent.includes('پخش مساوی')).click()");
    check('even spread uses them all', await until('S.stats.filter(x=>x.used).length===14'), await js('S.stats.filter(x=>x.used).length'));
    const flow = Array.from({ length: 12 }, () => fx.curl(mixed, `${hidden}slow`));
    check('rows show live connections', await until("[...document.querySelectorAll('.now')].filter(x=>/اتصال/.test(x.textContent)).length>3"));
    await shot('9-proxy-spread'); await js("$('page').scrollTop=360"); await shot('9-proxy-list');
    await js("go('conns')"); await until("conns?.list.some(c=>c.server)"); await fx.sleep(200); await shot('9-proxy-conns'); await Promise.all(flow);
    await js("go('proxy')"); await js("[...document.querySelectorAll('.opt')].find(b=>b.textContent.includes('ثابت')).click()");
    check('a fixed server is preset', await until("S.settings.poolMain&&S.stats.filter(x=>x.used).length===1"));
    await js("raha.call('poolServer',S.settings.poolMain,false)");
    check('a server left out is not used', await until("S.stats.find(x=>x.used)&&S.stats.find(x=>x.used).id!==S.settings.poolMain"));
    await js("raha.call('poolServer',S.settings.poolMain,true)");
    check('and used again when put back', await until("S.stats.find(x=>x.used)?.id===S.settings.poolMain"));
    await js("$('page').scrollTop=360"); check('the proxy section has its own speed test', await js("document.querySelector('[data-speed=proxy]')?.disabled===false")); await shot('9-proxy-main');
    check('a proxy server cannot become the VPN server', await js("raha.call('select',proxyList()[0].id).then(()=>false,()=>true)"));
    await js("raha.call('settings',{poolMode:'load'})");
    await js("document.querySelector('.power').click()");
    check('the switch on top turns the proxy off', await until("S.pool.status==='off'&&!S.settings.keepAlive") && await fx.curl(mixed, hidden) === null); await shot('9-proxy-off');
    await js("document.querySelector('.power').click()");
    check('and on again', await until("S.pool.status==='on'&&document.querySelector('.hero.on')") && await fx.curl(mixed, hidden) === 'through-the-tunnel');
    await js("[...document.querySelectorAll('.btn')].find(b=>b.textContent.includes('افزودن کانفیگ')).click()");
    check('adding opens a window', await js("$('dlg').open&&document.activeElement.id==='addBox'"));
    await js("(()=>{const b=$('addBox');b.value='nonsense';b.dispatchEvent(new Event('input'));addText()})()");
    check('a mistake is shown above it and the text stays', await until("$('toast').matches(':popover-open.err')&&$('dlg').open&&$('addBox').value==='nonsense'")); await shot('9-add');
    await js("(()=>{const b=$('addBox');b.value='trojan://pw@example.com:443#'+encodeURIComponent('🇩🇪 Berlin');b.dispatchEvent(new Event('input'));addText()})()");
    check('an added server closes it and shows its country', await until("!$('dlg').open&&[...document.querySelectorAll('.srv')].some(r=>r.querySelector('.tile.flag')?.textContent==='🇩🇪'&&r.querySelector('.tile').title==='آلمان'&&r.querySelector('.name .cut').textContent==='Berlin')"));
    await js("[...document.querySelectorAll('.srv')].at(-1).scrollIntoView()"); await shot('9-country');
    check('flags are pictures', await until("[...document.fonts].some(f=>f.family==='Flags'&&f.status==='loaded')"));
    check('no second box stays behind', await js("document.querySelectorAll('#addBox').length===0"));
    await js("raha.call('removeServer',S.servers.find(s=>/Berlin/.test(s.name)).id)"); await until("!S.servers.some(s=>/Berlin/.test(s.name))"); await until("S.pool.status==='on'");
    await js("(()=>{const b=document.querySelector('.find input');b.value='trojan';b.dispatchEvent(new Event('input'))})()");
    check('search works in the proxy list', await js("[...document.querySelectorAll('.srv')].length>0&&[...document.querySelectorAll('.srv')].every(r=>/trojan/i.test(r.textContent))"));
    await js("ui.search='';render(true)");
    await js("go('home')"); await shot('2-port-only');
    await js("raha.call('connect')");
    check('connects through Xray', await until("S.state.status==='on'&&S.state.delay>0"), await js('JSON.stringify(S.state)'));
    let sys = Number((await winProxy()).server?.split(':').pop());
    check('the Windows proxy points at the VPN, not at the proxy section', sys > 0 && sys !== mixed, sys);
    check('traffic passes through Xray', await fx.curl(sys, `http://${fx.HIDDEN}:${fx.webPort}/`) === 'through-the-tunnel');
    await js("raha.call('disconnect')"); await until("S.state.status==='off'");
    check('the Windows proxy is put back', (await winProxy()).enable === 0);
    check('both core versions are known', await js("/^1\\./.test(S.cores['sing-box'])&&/^26\\./.test(S.cores.xray)"), await js('JSON.stringify(S.cores)'));
    await js("raha.call('select',S.servers.find(s=>s.name==='vless-reality').id)");
    await js("go('home')"); await js("document.querySelector('.power').click()");
    check('connects from the power button', await until("S.state.status==='on'"), await js('JSON.stringify(S.state)'));
    sys = Number((await winProxy()).server.split(':').pop());
    const load = setInterval(() => fx.curl(sys, `http://${fx.HIDDEN}:${fx.webPort}/`), 250);
    check('traffic passes', await fx.curl(sys, `http://${fx.HIDDEN}:${fx.webPort}/`) === 'through-the-tunnel');
    await until('ips.tunnel&&ips.direct', 12000);
    console.log('     ip answers:', await js("JSON.stringify([ips.tunnel,ips.direct].map(x=>x&&(x.error?'error':x.country)))"));
    await fx.sleep(2500);
    check('traffic counter moves', await js('S.traffic.total>0'));
    await shot('3-connected');
    await js("go('settings')"); await js("$('disguise').scrollIntoView();document.querySelector('#disguise .sw').click()");
    if (await until('S.disguise.on', 25000)) {
      check('incognito takes the clock and country of the server', computer().zone !== HOME.zone && computer().nation !== HOME.nation, JSON.stringify(computer()));
      check('and says so', await until("document.querySelectorAll('#disguise .note').length===2"), await js("$('disguise').textContent"));
      await js("$('disguise').scrollIntoView()"); await shot('7-disguise'); await js("document.querySelector('#disguise .info').click()"); await shot('7-disguise-help'); await js("$('dlg').close()");
      await js("go('home')"); check('the home page shows it', await until("/ناشناس در/.test(document.querySelector('main').textContent)")); await shot('3-connected-disguise'); await js("go('settings')");
    } else check('without an answer from the internet, incognito changes nothing', await js('!!S.disguise.error') && computer().zone === HOME.zone);
    await js("document.querySelector('#disguise .sw').click()");
    check('switched off, everything is as before', await until('!S.disguise.on&&!S.settings.disguise') && (await fx.sleep(300), JSON.stringify(computer()) === JSON.stringify(HOME)), JSON.stringify(computer()));
    await js("raha.call('settings',{disguise:true})");
    clearInterval(load);
    await js("go('apps')");
    check('with no split there is nothing to pick', await js("!document.querySelector('.side .add')&&!$('splitStatus')")); await shot('4-apps-all');
    check('nothing about Google Play on top of the page', await js("!$('page').textContent.includes('گوگل پلی')"));
    await js("document.querySelector('.head .info').click()");
    check('the "!" explains the page', await js("$('dlg').open&&$('dlg').querySelectorAll('li').length===4")); await shot('4-apps-help');
    await js("$('dlg').querySelector('.btn.main').click()");
    await js("[...document.querySelectorAll('.opt')].find(b=>b.textContent.includes('فقط برنامه')).click()");
    check('an empty list says so', await until("$('splitStatus')?.textContent.includes('انتخاب نکرده')")); await shot('4-apps-empty');
    await js("document.querySelector('.side.t .add').click()");
    check('app list loads', await until("appList&&$('picker').querySelectorAll('.app').length>3", 20000), await js('appList?.length'));
    await fx.sleep(700); await shot('4-apps-pick');
    for (const i of [0, 1]) { await js(`$('picker').querySelectorAll('.app .btn')[${i}].click()`); await until(`S.settings.apps.length>${i}&&!ui.busy.has('addApp')`); }
    check('picked apps can be put back from the same list', await until("[...$('picker').querySelectorAll('.btn')].filter(b=>b.textContent==='برداشتن').length>=2"));
    check('the list keeps icons between redraws', await until("$('picker').querySelectorAll('img').length>2"));
    await js("$('dlg').close()");
    check('picked apps are on the VPN side', await until("document.querySelectorAll('.side.t .app').length===S.settings.apps.length&&S.settings.appMode==='only'"));
    check('the page says the tunnel mode is missing', await js("$('splitStatus').classList.contains('need')&&/تونل/.test($('splitStatus').querySelector('.btn.main').textContent)"));
    check('only one bar asks for the next step', await until("S.dirty&&$('apply').hidden"));
    check('Raha is not offered as an app', await js("!appList.some(a=>/\\\\(electron|raha)\\.exe$/i.test(a.path)&&a.path.toLowerCase()==="+JSON.stringify(exe.toLowerCase())+")&&!appList.some(a=>S.linux&&a.path.startsWith('/opt/Raha'))"));
    await js("go('home')"); check('change asks for a reconnect', await until("S.dirty&&!$('apply').hidden")); await js("go('apps')");
    await shot('4-apps');
    await js("[...document.querySelectorAll('.opt')].find(b=>b.textContent.includes('به‌جز')).click()");
    check('the other way round they move to the direct side', await until("document.querySelectorAll('.side.d .app').length===S.settings.apps.length")); await shot('4-apps-except');
    await js("raha.call('settings',{appMode:'only'})"); await until("S.settings.appMode==='only'");
    await js("go('home')"); await shot('5-home-split');
    await js("$('applyBtn').click()"); await fx.sleep(300);
    check('reconnects', await until("S.state.status==='on'&&!S.dirty"));
    sys = Number((await winProxy()).server.split(':').pop());
    fx.curl(mixed, `http://${fx.HIDDEN}:${fx.webPort}/slow`); // the proxy section: tunnelled although curl is not on the app list
    fx.curl(sys, 'http://127.0.0.1:' + fx.webPort + '/slow');
    await js("go('conns')");
    check('live connection shows app and path', await until("conns?.list.some(c=>/curl/i.test(c.app)&&c.via==='tunnel')", 6000), await js('`hidden=${document.hidden} `+JSON.stringify(conns?.list.map(c=>[c.app,c.via]))'));
    await fx.sleep(300); await shot('6-conns');
    for (const p of ['rules', 'dns', 'warp', 'settings', 'logs']) { await js(`go('${p}')`); await shot(`7-${p}`); const over = await js("[...document.querySelectorAll('main .btn,main .seg button,main .opt,main .tabs button')].filter(b=>{const r=b.getBoundingClientRect(),q=b.parentElement.getBoundingClientRect();return b.scrollWidth>b.clientWidth+1||r.left<q.left-1||r.right>q.right+1}).map(b=>b.textContent).join()"); check(`buttons stay inside on ${p}`, !over, over); }
    const small = [];
    for (const p of ['home', 'proxy', 'servers', 'apps', 'rules', 'dns', 'warp', 'settings', 'conns']) {
      await js(`go('${p}')`);
      const b = await js("(()=>{const b=document.querySelector('.head .info,.info');if(!b)return false;b.click();const ok=$('dlg').open&&$('dlg').textContent.length>80;$('dlg').close();return ok})()");
      if (!b && p !== 'settings') small.push(p);
    }
    check('every page explains itself', !small.length, small.join());
    check('ping on every page is a plain number', await js("go('servers')") === undefined && await js("[...document.querySelectorAll('.ms')].some(x=>/^\\d+ ms$/.test(x.textContent))"));
    await js("go('settings');raha.call('updateCheck')");
    check('a new version of Raha is announced', await until("S.update.state==='ready'&&S.update.version==='99.1.0'&&!$('updBtn').hidden&&$('updText').textContent.includes('99.1.0')")); await shot('7-update');
    if (await js('S.update.kind')) {
      await js("$('updBtn').click()"); check('it asks before it closes the program', await until("$('dlg').open")); await shot('7-update-ask');
      await js("document.querySelector('#dlg .btn.main').click()");
      check('the download shows its progress', await until("S.update.state==='downloading'&&$('updBar')?.value>=10")); await shot('7-update-download');
      await js("[...document.querySelectorAll('#updateCard .btn')].at(-1).click()"); check('and can be cancelled', await until("S.update.state==='ready'") && !fs.existsSync(`${exe}.new`));
    }
    published = '1.0.0'; await js("raha.call('updateCheck')"); check('an older one is not offered', await until("S.update.state==='none'&&$('updBtn').hidden"));
    await js("go('settings')"); await js("[...document.querySelectorAll('.card')].at(-1).scrollIntoView()"); await shot('7-settings-end');
    await js("raha.call('settings',{rules:[{type:'domain_suffix',value:'example.com',action:'direct',enabled:true},{type:'port',value:'25',action:'block',enabled:true}]})");
    // The VPN holds the (test) Windows proxy here, so the sites have to wait for it.
    await js("go('rules')");
    await js("$('rv').value='https://www.instagram.com/';$('ra').value='proxy';document.querySelector('.addform .btn').click()");
    check('a pasted link becomes a domain', await until("S.settings.rules.some(r=>r.value==='instagram.com')"), await js('JSON.stringify(S.settings.rules)'));
    check('sites leave a taken Windows proxy alone', await until("S.sites.state==='busy'") && /^127/.test((await winProxy()).server));
    check('nonsense is refused as a site', await js("raha.call('settings',{rules:[{type:'domain_suffix',value:'???',action:'proxy'}]}).then(()=>false,()=>true)"));
    check('bad settings are refused', await js("raha.call('settings',{mixedPort:1}).then(()=>false,()=>true)") && await js("raha.call('nope').then(()=>false,()=>true)"));
    await js("raha.call('settings',{allowLan:true})");
    check('sharing on the network makes a password', await js("S.settings.lanPassword.length>=8") && await js("raha.call('settings',{lanPassword:'abc'}).then(()=>false,()=>true)"));
    await js("ui.tab='more';go('proxy')"); await shot('7-settings-lan');
    await js("raha.call('settings',{allowLan:false})");
    await js("$('themeBtn').click()"); check('one press changes to the light look', await until("document.documentElement.dataset.theme==='light'&&S.settings.theme==='light'")); await js("go('home')"); await shot('8-light');
    await js("ui.tab='servers';go('proxy')"); await shot('8-light-proxy'); await js("go('servers')"); await shot('8-light-servers'); await js("openAdder(false)"); await shot('8-light-add'); await js("$('dlg').close()");
    check('the Persian font is in use', await js("document.fonts.check('15px Vazirmatn')&&[...document.fonts].some(f=>f.family==='Vazirmatn'&&f.status==='loaded')"));
    await js("go('rules')"); await shot('8-light-rules'); await js("go('apps')"); await shot('8-light-apps');
    await send('Emulation.setDeviceMetricsOverride', { width: 780, height: 560, deviceScaleFactor: 1, mobile: false });
    for (const p of ['home', 'apps', 'proxy', 'servers', 'rules', 'settings']) { await js(`go('${p}')`); check(`${p} fits the smallest window`, await js("$('page').scrollWidth<=$('page').clientWidth&&document.documentElement.scrollWidth<=innerWidth")); await shot(`8-small-${p}`); }
    await send('Emulation.clearDeviceMetricsOverride');
    await js("raha.call('disconnect')");
    check('disconnects', await until("S.state.status==='off'"));
    check('the clock and country came back with it', await until('!S.disguise.on') && (await fx.sleep(300), JSON.stringify(computer()) === JSON.stringify(HOME)), JSON.stringify(computer()));
    check('chosen sites go to the proxy without the VPN', await until("S.sites.state==='on'") && (await fetch((await winProxy()).pac).then((r) => r.text())).includes(`127.0.0.1:${mixed}`), JSON.stringify(await winProxy()));
    await js("go('rules')"); check('and the page says so', await until("$('sitesStatus')?.classList.contains('ok')")); await js("$('sitesStatus').scrollIntoView({block:'center'})"); await shot('9-sites');
    await js("raha.call('settings',{sitesViaProxy:false})"); check('it can be switched off', await until("S.sites.state==='off'") && (await winProxy()).pac === ''); await shot('9-sites-off');
    await js("raha.call('settings',{sitesViaProxy:true})"); await until("S.sites.state==='on'");
    await js("ui.tab='apps';go('proxy')"); await js("document.querySelector('[data-known=discord]').click()");
    check('a well-known program is switched on', await until("S.settings.proxyApps.join()==='discord'") && await until("S.sites.state==='on'"));
    let plain = await winProxy(); for (let i = 0; i < 16 && (LINUX ? !(await fetch(plain.pac).then((r) => r.text(), () => '')).includes('discord.gg') : plain.enable !== 1); i++) { await fx.sleep(500); plain = await winProxy(); }
    check(LINUX ? 'its addresses are in the script' : 'and gets the plain setting too', (LINUX ? plain.enable === 0 : plain.enable === 1 && /^127\.20\.80\.1:/.test(plain.server)) && (await fetch(plain.pac).then((r) => r.text())).includes('discord.gg'), JSON.stringify(plain));
    await shot('9-known');
    check('every known program has its logo', await until("(()=>{const l=[...document.querySelectorAll('.kapp')];return l.length===S.sites.apps.length&&l.every(k=>k.querySelector('.logo img')?.naturalWidth>0)})()"));
    await js("$('page').scrollTop=400"); await shot('9-known-end');
    // The real Telegram of whoever runs this must not be asked anything.
    await js("window.realAct=act;act=(k,...a)=>k==='tg'?(window.tg=(window.tg||0)+1):realAct(k,...a);document.querySelector('[data-known=telegram]').click()");
    check('Telegram: its pages go along and its own setting is filled in', await until("window.tg===1&&S.settings.proxyApps.join()==='discord,telegram'&&!!document.querySelector('.kapp:has([data-known=telegram]) button')"));
    await shot('9-known-telegram'); await js("document.querySelector('[data-known=telegram]').click()"); await until("S.settings.proxyApps.join()==='discord'"); await js('act=realAct;0');
    await js("document.querySelector('[data-known=discord]').click()"); await until("!S.settings.proxyApps.length"); await fx.sleep(1200);
    check('and back', (await winProxy()).enable === 0);
    check('an unknown program is refused', await js("raha.call('settings',{proxyApps:['constructor']}).then(()=>false,()=>true)"));
    check('the proxy outlives the VPN', await until("S.pool.status==='on'") && await fx.curl(mixed, `http://${fx.HIDDEN}:${fx.webPort}/`) === 'through-the-tunnel', await js('JSON.stringify(S.state)'));
    await js("raha.call('settings',{keepAlive:false})");
    check('port can be switched off', await until("S.pool.status==='off'"));
    check('port is closed afterwards', await fx.curl(mixed, `http://${fx.HIDDEN}:${fx.webPort}/`) === null);
    // The real thing, with the real question for permission: only on a computer that is thrown away afterwards.
    if (LINUX && process.env.CI) {
      const plainCurl = () => new Promise((r) => { execFile('curl', ['-s', '-f', '-m', '4', '--noproxy', '*', hidden], (e, o) => r(e ? null : o)); });
      check('without the tunnel the address is out of reach', await plainCurl() === null);
      await js("raha.call('settings',{mode:'tun',appMode:'all'})"); await js("raha.call('select',S.servers.find(s=>s.name==='vmess-tcp').id)"); await js("go('home')"); await shot('10-tunnel-before');
      check('nothing is allowed before it is asked for', await js('!S.admin'));
      await js("document.querySelector('.power').click()");
      check('the tunnel connects', await until("S.state.status==='on'&&S.admin", 30000), await js('JSON.stringify(S.state)'));
      check('every program goes through it', await plainCurl() === 'through-the-tunnel'); await shot('10-tunnel');
      await js("raha.call('disconnect')"); await until("S.state.status==='off'"); check('and is free again', await plainCurl() === null && !fs.existsSync('/sys/class/net/Raha'));
      await js("raha.call('connect').then(()=>0)"); check('the second time nobody is asked', await until("S.state.status==='on'"));
      await js('close()').catch(() => {}); child.kill(); for (let i = 0; i < 60 && fs.existsSync('/sys/class/net/Raha'); i++) await fx.sleep(100);
      check('closing Raha takes the tunnel down', !fs.existsSync('/sys/class/net/Raha'));
    }
  } catch (e) { problems.push(e.message); console.log('FAIL', e.message); } finally {
    // The portable exe only starts the real one, which would stay behind.
    if (LINUX) await new Promise((r) => { execFile('pkill', ['-f', path.basename(key)], r); });
    else await ps(`Get-CimInstance Win32_Process | ? { $_.CommandLine -like '*${path.basename(key)}*' -and $_.ProcessId -ne $PID -and $_.Name -match '^(raha|electron)' } | % { Stop-Process -Id $_.ProcessId -Force -EA 0 }`).catch(() => {});
    child.kill(); ws?.close(); sub.closeAllConnections(); sub.close(); await xr.stop();
    await fx.sleep(500);
    if (!LINUX) await ps(`Remove-Item -Path '${key}' -Recurse -Force`).catch(() => {});
    await fx.cleanup().catch((e) => console.log('cleanup:', e.message));
  }
  console.log(problems.length ? `\nproblems:\n${problems.join('\n')}` : '\nall good');
  process.exit(problems.length ? 1 : 0);
})();
