// Renderiza UNA escena de un sketch con Three.js + Chromium headless (SwiftShader)
// y la codifica a MP4 parcial con FFmpeg.
//
// Uso:
//   node motor/render.mjs --sketch sketches/prueba --escena escena1 \
//        --res 540x960 --out out/escena1.mp4
//
// Contrato de la página de escena (HTML):
//   - window.ready === true cuando la escena está lista
//   - window.renderFrame(t) -> dataURL PNG del fotograma en el tiempo t (segundos,
//     tiempo local de la escena, 0..duracion). Puede ser async.
//   - La página recibe ?w=<ancho>&h=<alto> y debe crear el canvas a ese tamaño.
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import puppeteer from 'puppeteer-core';

// Anotaciones de GitHub Actions: el log completo pide auth, pero las
// anotaciones ::error::/::notice:: se leen por la API pública del check-run.
const esc = s => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const anotar = (nivel, titulo, msg) => { if (process.env.GITHUB_ACTIONS) console.log(`::${nivel} title=${titulo}::${esc(msg)}`); };
process.on('uncaughtException', e => { anotar('error', 'uncaught', (e && e.stack) || e); console.error(e); process.exit(1); });
process.on('unhandledRejection', e => { anotar('error', 'render', (e && e.stack) || e); console.error(e); process.exit(1); });
anotar('notice', 'render-inicio', `node ${process.version} argv=${process.argv.slice(2).join(' ')}`);

const repoDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];

const sketchDir = path.resolve(repoDir, args.sketch || 'sketches/prueba');
const escenaId = args.escena;
const [W, H] = (args.res || '540x960').split('x').map(Number);
const outFile = path.resolve(repoDir, args.out || `out/${escenaId}.mp4`);

const manifiesto = JSON.parse(fs.readFileSync(path.join(sketchDir, 'escenas.json'), 'utf8'));
const escenas = manifiesto.escenas || manifiesto;
const escena = escenas.find(e => e.id === escenaId);
if (!escena) { console.error(`Escena no encontrada: ${escenaId}`); process.exit(1); }
const fps = escena.fps || 24;
const duracion = escena.duracion;
const totalFrames = Math.round(fps * duracion);

// Servidor estático del repo (la escena importa three desde /node_modules)
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = http.createServer((req, res) => {
  const p = path.join(repoDir, decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(repoDir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = path.join(process.env.HOME || '', '.cache/puppeteer/chrome-headless-shell');
  if (fs.existsSync(cache)) {
    for (const v of fs.readdirSync(cache)) {
      const p = path.join(cache, v, 'chrome-headless-shell-linux64/chrome-headless-shell');
      if (fs.existsSync(p)) return p;
    }
  }
  return undefined; // puppeteer-core buscará en el PATH
}

// El workflow instala chrome-headless-shell: ese binario solo soporta el
// headless clásico ('shell'), no '--headless=new'. Con Chrome completo va
// headless:true. Se prueban variantes en orden y se imprime el error real
// de cada intento para que el log de Actions diga la causa, no un genérico.
const exe = chromePath();
const esShell = !!exe && exe.includes('headless-shell');
const baseArgs = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
  '--disable-gpu', '--use-gl=angle', '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader', `--window-size=${W + 40},${H + 60}`, '--hide-scrollbars'];
const intentos = esShell
  ? [{ headless: 'shell', args: baseArgs },
     { headless: true, args: baseArgs },
     { headless: 'shell', args: baseArgs.filter(a => a !== '--disable-gpu') }]
  : [{ headless: true, args: baseArgs },
     { headless: 'shell', args: baseArgs }];
console.log(`Chromium: ${exe || '(PATH)'} shell=${esShell}`);
anotar('notice', 'chromium', `exe=${exe} shell=${esShell} existe=${exe ? fs.existsSync(exe) : '?'}`);
if (exe && process.env.GITHUB_ACTIONS) {
  const { execFileSync } = await import('child_process');
  for (const [cmd, a] of [[exe, ['--version']], ['ldd', [exe]]]) {
    try { anotar('notice', cmd, execFileSync(cmd, a, { encoding: 'utf8' }).split('\n').filter(l => /not found|Chrome|Chromium/.test(l)).join(' | ') || 'sin faltantes'); }
    catch (e) { anotar('error', cmd, e.message); }
  }
}
let browser = null, ultimoError = null;
for (const intento of intentos) {
  try {
    browser = await puppeteer.launch({ executablePath: exe, dumpio: true, ...intento });
    console.log(`Lanzado con headless=${JSON.stringify(intento.headless)}`);
    break;
  } catch (e) {
    ultimoError = e;
    console.error(`Fallo lanzando con headless=${JSON.stringify(intento.headless)}: ${e.message}`);
    anotar('error', 'launch', `headless=${JSON.stringify(intento.headless)} exe=${exe} :: ${e.message}`);
  }
}
if (!browser) {
  console.error('No se pudo lanzar Chromium. Último error:', ultimoError && ultimoError.stack);
  process.exit(1);
}
anotar('notice', 'etapa', 'lanzado, creando pagina');
const page = await browser.newPage();
await page.setViewport({ width: W, height: H });
page.on('pageerror', e => { console.error('[pageerror]', e.message); anotar('error', 'pageerror', e.message); });
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.error(`[console.${m.type()}]`, m.text()); });
page.on('requestfailed', r => console.error('[requestfailed]', r.url(), r.failure() && r.failure().errorText));

const relHtml = path.relative(repoDir, path.join(sketchDir, escena.html.split('?')[0]));
const query = escena.html.includes('?') ? escena.html.split('?')[1] + '&' : '';
anotar('notice', 'etapa', 'goto ' + relHtml);
await page.goto(`http://127.0.0.1:${port}/${relHtml}?${query}w=${W}&h=${H}`, { waitUntil: 'load', timeout: 60000 });
await page.waitForFunction('window.ready === true', { timeout: 30000 });
anotar('notice', 'etapa', 'escena lista');

fs.mkdirSync(path.dirname(outFile), { recursive: true });
// El runner de Actions no trae ffmpeg y el paso «Asegurar FFmpeg» del
// workflow enmascara el fallo (ffmpeg -version | head siempre sale 0),
// así que aquí se instala si falta. Cuando el workflow se corrija,
// esto queda como red de seguridad y no se ejecuta.
{
  const { execFileSync, execSync } = await import('child_process');
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); }
  catch {
    anotar('notice', 'ffmpeg', 'no encontrado, instalando con apt');
    console.log('ffmpeg no encontrado, instalando...');
    execSync('sudo apt-get update -qq && sudo apt-get install -y -qq ffmpeg', { stdio: 'inherit' });
  }
}
const ff = spawn('ffmpeg', ['-y', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-r', String(fps), outFile],
  { stdio: ['pipe', 'inherit', 'inherit'] });

const t0 = Date.now();
for (let i = 0; i < totalFrames; i++) {
  const dataUrl = await page.evaluate(t => window.renderFrame(t), i / fps);
  const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
  if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r));
  if (i % 24 === 0) console.log(`frame ${i + 1}/${totalFrames}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
ff.stdin.end();
await new Promise((res, rej) => ff.on('close', c => c === 0 ? res() : rej(new Error(`ffmpeg salió con ${c}`))));
await browser.close();
server.close();
const el = (Date.now() - t0) / 1000;
console.log(`LISTO ${escenaId}: ${totalFrames} frames (${duracion}s a ${fps}fps, ${W}x${H}) en ${el.toFixed(1)}s -> ${outFile}`);
