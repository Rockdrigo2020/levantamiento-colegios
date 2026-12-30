// Prueba e2e del Mapa 3D de Bodega: abre la sub-pestaña, mira los indicadores de la demostración, busca un SKU
// (la cámara viaja hasta él), hace clic en el lienzo 3D (raycast real), cambia de vista, camina en primera persona,
// importa CSV y Excel, edita/mueve/libera, cambia las dimensiones y verifica el plano 2D de respaldo sin WebGL.
// Uso:  node bodega3d.js   (levanta solo el servidor estático y el mock del backend; requiere playwright)
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), { spawn } = require('child_process');

const RAIZ = path.resolve(__dirname, '..'), PUERTO_APP = 8941, PUERTO_MOCK = 8934, MOCK_URL = 'http://localhost:' + PUERTO_MOCK;
const MIME = {'.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.png': 'image/png', '.css': 'text/css', '.xlsx': 'application/octet-stream'};
const CHROMIUM = process.env.CHROMIUM_PATH || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const assert = (c, m) => { if (!c) throw new Error('ASSERT FALLÓ: ' + m); console.log('  ✅ ' + m); };
const esperar = ms => new Promise(r => setTimeout(r, ms));
const errores = [];

async function pedirMock(body) { return (await fetch(MOCK_URL, {method: 'POST', body: JSON.stringify(body)})).json(); }

(async () => {
  const srv = http.createServer((req, res) => {
    const f = path.join(RAIZ, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+$/, '/index.html'));
    if (!f.startsWith(RAIZ) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, {'Content-Type': MIME[path.extname(f)] || 'application/octet-stream'}); fs.createReadStream(f).pipe(res);
  }).listen(PUERTO_APP);
  const mock = spawn('node', ['mock-server.js'], {cwd: __dirname, env: Object.assign({}, process.env, {MOCK_PORT: PUERTO_MOCK}), stdio: 'ignore'});
  await esperar(1200);
  const APP = 'http://localhost:' + PUERTO_APP + '/index.html';
  const browser = await chromium.launch({executablePath: CHROMIUM, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']});
  try {
    const page = await browser.newPage({viewport: {width: 1366, height: 900}});
    page.on('pageerror', e => errores.push('PAGEERROR: ' + e.message));
    page.on('response', r => { if (r.status() >= 400 && !/favicon|cdnjs|fonts\./.test(r.url())) errores.push('HTTP ' + r.status() + ' ' + r.url()); });
    page.on('console', m => { if (m.type() === 'error' && !/ERR_TUNNEL|ERR_CERT|ERR_NAME|net::ERR|fonts\.|cdnjs|Failed to load resource|GL Driver|Password field/i.test(m.text())) errores.push(m.text()); });
    await page.addInitScript(u => localStorage.setItem('lev_config', JSON.stringify({url: u})), MOCK_URL);
    await page.goto(APP); await page.fill('#log-user', 'admin'); await page.fill('#log-pass', 'Puelche3281!'); await page.click('#btn-login');
    await page.waitForSelector('#screen-app.on');
    const kpi = async i => (await page.textContent(`.b3d-kpi[data-kpi="${i}"] .v`)).trim();
    const dep = () => page.evaluate(() => b3dInst.depurar());

    console.log('\n== ABRIR EL MAPA 3D ==');
    await page.click('#tab-bodega'); await page.click('#bodega-subtabs [data-sp="bod-3d"]');
    await page.waitForSelector('#b3d-view canvas', {timeout: 20000});
    const box = await page.locator('#b3d-view canvas').boundingBox();
    assert(box.width > 300 && box.height > 300, 'el lienzo 3D se dibuja con tamaño real (' + Math.round(box.width) + '×' + Math.round(box.height) + ')');
    assert(await page.isVisible('#b3d-banner') && /DEMOSTRACI/.test(await page.textContent('#b3d-banner')), 'sin inventario con ubicación se abre la demostración, con el aviso visible');
    assert((await page.locator('main.wide3d').count()) === 1, 'la pestaña se ensancha para el mapa');

    console.log('\n== INDICADORES (100 SKU de demostración) ==');
    assert(await kpi(0) === '100', 'Total de SKU = 100');
    assert(await kpi(3) === '100', 'Ubicaciones ocupadas = 100');
    assert(await kpi(2) === '92', 'Ubicaciones disponibles = 92');
    assert(await kpi(5) === '192 ubic.', 'Capacidad total = 192 ubicaciones (2 sectores × 2 pasillos × 4 racks × 3 niveles × 4 posiciones)');
    assert(await kpi(1) === '52,1%', 'Ocupación = 52,1%');
    assert(+(await kpi(4)) >= 5, 'hay productos con stock crítico (' + await kpi(4) + ')');
    let d = await dep(); assert(d.escena.ocupadas === 100 && d.escena.libres === 92, '3D: 100 cajas con carga y 92 ubicaciones libres dibujadas');

    console.log('\n== BUSCAR → LA CÁMARA VA HASTA EL PRODUCTO ==');
    await page.fill('#b3d-q', 'DEMO-007'); await page.waitForSelector('#b3d-res button');
    const antes = (await dep()).escena.pos;
    await page.press('#b3d-q', 'Enter');
    await page.waitForFunction(() => b3dInst.depurar().estado.selKey && !b3dInst.depurar().escena.animando, null, {timeout: 8000});
    d = await dep(); const key = d.estado.selKey;
    assert(/^[AB]-\d-\d-\d-\d$/.test(key), 'se seleccionó la ubicación ' + key);
    assert(JSON.stringify(antes) !== JSON.stringify(d.escena.pos), 'la cámara se desplazó');
    assert(/DEMO-007/.test(await page.textContent('#b3d-info')) && new RegExp(key).test(await page.textContent('#b3d-info')), 'la ficha muestra el SKU y su ubicación');
    const [, sx, , , ] = key.split('-'); void sx;

    console.log('\n== CLIC EN EL LIENZO (raycast) ==');
    await page.fill('#b3d-q', ''); await page.evaluate(() => b3dInst.depurar()); await page.click('[data-act="limpiar"]');
    await page.click('#b3d-view [data-act="reset"], [data-act="reset"]'); await page.waitForFunction(() => !b3dInst.depurar().escena.animando, null, {timeout: 8000});
    const objetivo = await page.evaluate(() => { const o = [...document.querySelectorAll('#b3d-info')]; void o; return null; });
    void objetivo;
    let clic = null;
    for (const k of ['A-1-1-1-1', 'A-1-2-2-2', 'A-2-1-1-2', 'B-1-1-1-1', 'B-2-4-3-4', 'A-1-4-1-4']) { const p = await page.evaluate(k => b3dInst.puntoPantalla(k), k); if (p && p.delante && p.x > 100 && p.y > 100) { clic = {k, p}; break; } }
    await page.click('[data-v="aerea"]'); await page.waitForFunction(() => !b3dInst.depurar().escena.animando, null, {timeout: 8000});
    d = await dep(); assert(d.escena.vista === 'aerea' && d.escena.pos[1] > 15, 'vista aérea: la cámara está alta (y=' + d.escena.pos[1] + ')');
    let acierto = 0;
    for (const k of ['A-1-1-1-1', 'A-1-2-1-2', 'B-1-3-1-3', 'B-2-2-1-1']) {
      const p = await page.evaluate(k => b3dInst.puntoPantalla(k), k); if (!p || !p.delante) continue;
      await page.mouse.click(p.x, p.y); await esperar(120);
      const sel = (await dep()).estado.selKey; if (sel.split('-').slice(0, 3).join('-') === k.split('-').slice(0, 3).join('-')) acierto++;
    }
    assert(acierto >= 3, 'el clic en el lienzo selecciona la ubicación correcta del rack (' + acierto + ' de 4)');
    void clic;

    console.log('\n== VISTAS ==');
    await page.click('[data-v="iso"]'); await page.waitForFunction(() => !b3dInst.depurar().escena.animando, null, {timeout: 8000});
    d = await dep(); assert(d.escena.vista === 'iso', 'vista isométrica');
    await page.click('[data-v="fp"]'); await esperar(300); d = await dep();
    assert(d.escena.vista === 'fp' && Math.abs(d.escena.pos[1] - 1.65) < 0.01, 'primera persona: altura de ojos 1,65 m');
    assert(await page.isVisible('#b3d-pad'), 'aparecen los botones táctiles para tablet');
    const p0 = d.escena.pos; await page.focus('#b3d-view canvas'); await page.keyboard.down('w'); await esperar(600); await page.keyboard.up('w');
    const p1 = (await dep()).escena.pos; assert(Math.hypot(p1[0] - p0[0], p1[2] - p0[2]) > 0.8, 'la tecla W camina (' + Math.hypot(p1[0] - p0[0], p1[2] - p0[2]).toFixed(1) + ' m)');
    await page.click('[data-v="plano"]'); assert(await page.isVisible('#b3d-plano .b3d-c'), 'plano 2D con las ubicaciones');
    assert((await page.locator('#b3d-plano .b3d-c').count()) === 192, 'el plano dibuja las 192 ubicaciones');
    await page.click('#b3d-plano .b3d-c >> nth=5'); assert(/A-1-1-1-6|A-1-1/.test(await page.textContent('#b3d-info')) || (await dep()).estado.selKey !== '', 'clic en el plano abre la ficha');
    await page.click('[data-v="libre"]');

    console.log('\n== FILTROS ==');
    await page.selectOption('#b3d-fc', 'Eléctrico'); await esperar(100);
    await page.click('[data-act="limpiar"]');
    await page.uncheck('input[data-ver="libre"]'); d = await dep(); assert(d.escena.libres === 0, 'sin «Disponible» no se dibujan las ubicaciones libres');
    await page.check('input[data-ver="libre"]');

    console.log('\n== QUITAR LA DEMOSTRACIÓN → INVENTARIO REAL ==');
    await page.click('#b3d-acc [data-act="demo"]'); await esperar(200);
    assert(!(await page.isVisible('#b3d-banner')), 'sin demostración desaparece el aviso');
    assert(await page.isVisible('#b3d-vacio'), 'bodega real sin ubicaciones: se invita a importar o ver la demostración');
    d = await dep(); assert(d.datos.ocupadas === 0, 'ninguna ubicación ocupada con datos reales');
    const reales = d.datos.items; assert(reales >= 1, 'los materiales reales de la bodega aparecen como SKU sin ubicación (' + reales + ')');

    console.log('\n== IMPORTAR CSV ==');
    const csv = 'SKU;Descripción;Categoría;Cantidad disponible;Stock mínimo;Sector;Pasillo;Rack;Nivel;Posición;Fecha de ingreso;Estado\n' +
      'T-001;Tubo LED 18W;Eléctrico;40;10;A;1;1;1;1;15-03-2026;Disponible\nT-002;Llave de lavamanos;Gasfitería;6;8;A;1;1;1;2;2026-04-02;Disponible\n' +
      'T-003;Cemento 25 kg;Construcción;0;20;C;1;1;1;1;2026-05-01;Agotado\nT-004;Duplicada;Prueba;5;1;A;1;1;1;1;2026-05-01;Disponible\n;Sin SKU;Prueba;5;1;A;1;1;1;3;2026-05-01;Disponible\n';
    const tmp = path.join(__dirname, '_tmp_inventario.csv'); fs.writeFileSync(tmp, csv);
    await page.setInputFiles('#b3d-file', tmp); await page.waitForSelector('#b3d-modal');
    const prev = await page.textContent('#b3d-modal');
    assert(/2 correctas/.test(prev) && /1 con aviso/.test(prev) && /2 con error/.test(prev), 'vista previa: 2 correctas, 1 con aviso (fuera de la bodega), 2 con error (ubicación repetida y falta SKU)');
    assert(await page.isChecked('#b3d-ajustar'), 'ofrece ampliar la bodega para el sector C');
    await page.click('#b3d-m-ok'); await page.waitForSelector('#b3d-modal', {state: 'detached'}); await esperar(700);
    const srv1 = await pedirMock({action: 'bodega_pull', id_usuario: 'U001'});
    const m1 = srv1.materiales.find(m => m.id_material === 'T-001'), m3 = srv1.materiales.find(m => m.id_material === 'T-003');
    assert(m1 && m1.sector === 'A' && +m1.stock === 40 && m1.fecha_ingreso === '2026-03-15', 'T-001 quedó en la hoja con su ubicación y la fecha en formato ISO');
    assert(m3 && m3.sector === 'C' && m3.estado === 'Agotado', 'T-003 quedó en la hoja (sector C)');
    assert(srv1.layout && srv1.layout.sectores === 3, 'las dimensiones se ampliaron a 3 sectores y quedaron guardadas en el servidor');
    assert(!srv1.materiales.some(m => /DEMO-/.test(m.id_material)), 'ningún SKU de demostración llegó al servidor');
    d = await dep(); assert(d.datos.ocupadas === 3, 'el mapa muestra las 3 ubicaciones importadas ocupadas');
    assert(await kpi(5) === '288 ubic.', 'capacidad con 3 sectores = 288');

    console.log('\n== EDITAR · MOVER · LIBERAR ==');
    await page.fill('#b3d-q', 'T-003'); await page.waitForSelector('#b3d-res button'); await page.click('#b3d-res button');
    await page.waitForFunction(() => b3dInst.depurar().estado.selKey === 'C-1-1-1-1', null, {timeout: 8000});
    assert(/Crítico/.test(await page.textContent('#b3d-info')), 'T-003 sin stock aparece como crítico (rojo)');
    await page.click('[data-act="editar"]'); await page.fill('#b3d-e-cant', '50'); await page.selectOption('#b3d-e-est', 'Disponible'); await page.click('[data-act="guardar-edicion"]'); await esperar(700);
    assert(+(await pedirMock({action: 'bodega_pull', id_usuario: 'U001'})).materiales.find(m => m.id_material === 'T-003').stock === 50, 'la cantidad editada llegó al servidor');
    assert(/Stock adecuado/.test(await page.textContent('#b3d-info')), 'con 50 unidades pasa a verde');
    await page.click('[data-act="mover"]'); await page.click('[data-v="plano"]'); await page.click('#b3d-plano [data-k="B-2-3-2-2"]'); await esperar(800);
    assert((await pedirMock({action: 'bodega_pull', id_usuario: 'U001'})).materiales.find(m => m.id_material === 'T-003').sector === 'B', 'al mover, la nueva ubicación (B-2-3-2-2) quedó en el servidor');
    page.once('dialog', dlg => dlg.accept()); await page.click('[data-act="liberar"]'); await esperar(800);
    assert((await pedirMock({action: 'bodega_pull', id_usuario: 'U001'})).materiales.find(m => m.id_material === 'T-003').sector === '', 'al liberar, el producto queda sin ubicación');

    console.log('\n== IMPORTAR EXCEL ==');
    const b64 = await page.evaluate(() => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['SKU', 'Descripción', 'Categoría', 'Cantidad', 'Stock mínimo', 'Sector', 'Pasillo', 'Rack', 'Nivel', 'Posición', 'Fecha de ingreso', 'Estado'], ['X-100', 'Cable 2,5 mm', 'Eléctrico', 12, 5, 'B', 1, 2, 1, 1, 46100, 'Disponible']]), 'Inventario'); return XLSX.write(wb, {type: 'base64', bookType: 'xlsx'}); });
    await page.setInputFiles('#b3d-file', {name: 'inv.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from(b64, 'base64')}); await page.waitForSelector('#b3d-modal');
    assert(/1 correctas/.test(await page.textContent('#b3d-modal')), 'el Excel se lee igual que el CSV');
    await page.click('#b3d-m-ok'); await page.waitForSelector('#b3d-modal', {state: 'detached'}); await esperar(600);
    assert((await pedirMock({action: 'bodega_pull', id_usuario: 'U001'})).materiales.some(m => m.id_material === 'X-100' && m.sector === 'B'), 'X-100 quedó en la hoja');

    console.log('\n== DIMENSIONES ==');
    await page.click('#b3d-acc [data-act="config"]'); await page.waitForSelector('#b3d-c-racks'); await page.fill('#b3d-c-racks', '6'); await page.click('[data-act="aplicar-cfg"]'); await esperar(800);
    assert((await pedirMock({action: 'bodega_pull', id_usuario: 'U001'})).layout.racks === 6, 'el layout guardado en el servidor tiene 6 racks');
    assert(await kpi(5) === '432 ubic.', 'capacidad con 3 sectores × 2 pasillos × 6 racks × 3 niveles × 4 posiciones = 432');
    await page.fill('#b3d-c-racks', '12'); await page.fill('#b3d-c-sectores', '6'); await page.fill('#b3d-c-pasillos', '6'); await page.fill('#b3d-c-niveles', '6'); await page.fill('#b3d-c-posiciones', '8'); await page.click('[data-act="aplicar-cfg"]'); await esperar(300);
    assert(await kpi(5) === '432 ubic.', 'más de 6.000 ubicaciones (20.736) se rechaza y no cambia nada');

    console.log('\n== SIN WEBGL → PLANO 2D ==');
    const b2 = await chromium.launch({executablePath: CHROMIUM, args: ['--disable-gpu', '--disable-3d-apis', '--disable-webgl', '--disable-webgl2']});
    try {
      const p2 = await b2.newPage({viewport: {width: 1024, height: 768}});
      p2.on('pageerror', e => errores.push('PAGEERROR(sinGL): ' + e.message));
      await p2.addInitScript(u => localStorage.setItem('lev_config', JSON.stringify({url: u})), MOCK_URL);
      await p2.goto(APP); await p2.fill('#log-user', 'admin'); await p2.fill('#log-pass', 'Puelche3281!'); await p2.click('#btn-login'); await p2.waitForSelector('#screen-app.on');
      await p2.click('#tab-bodega'); await p2.click('#bodega-subtabs [data-sp="bod-3d"]'); await p2.waitForSelector('#b3d-plano .b3d-c', {timeout: 20000});
      assert((await p2.locator('#b3d-view canvas').count()) === 0, 'sin WebGL no se crea el lienzo 3D');
      assert(/no disponible/.test(await p2.textContent('#b3d-bar')) && (await p2.locator('#b3d-bar [data-v]').count()) === 1, 'solo queda la vista Plano 2D, con aviso');
      await p2.click('#b3d-plano .b3d-c >> nth=0'); assert(/Ubicación|Producto/.test(await p2.textContent('#b3d-info')), 'el plano 2D sigue siendo clicable');
    } finally { await b2.close(); }

    console.log('\n== SALIR DE LA SUB-PESTAÑA ==');
    await page.click('#bodega-subtabs [data-sp="bod-inventario"]'); await esperar(200);
    assert((await page.locator('main.wide3d').count()) === 0, 'al salir del mapa el ancho vuelve a la normalidad');
    assert(errores.length === 0, 'sin errores de aplicación en la consola' + (errores.length ? ': ' + errores.join(' | ') : ''));
    console.log('\n✅ MAPA 3D: TODO EL RECORRIDO PASÓ');
  } catch (e) {
    console.error('\n💥 ' + e.message); if (errores.length) console.error('Errores de consola:\n  ' + errores.join('\n  ')); process.exitCode = 1;
  } finally { await browser.close(); mock.kill(); srv.close(); try { fs.unlinkSync(path.join(__dirname, '_tmp_inventario.csv')); } catch (e) {} }
})();
