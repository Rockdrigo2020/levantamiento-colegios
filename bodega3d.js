// bodega3d.js — Mapa 3D de Bodega (gemelo digital) para LevantApp.
// Se carga solo al abrir la sub-pestaña Bodega → "Mapa 3D" (import dinámico desde index.html), así el
// resto de la app no paga su peso. Usa Three.js guardado en vendor/three/ (sin CDN, sin build).
// Los datos son las mismas filas de la hoja MATERIAL (con las columnas de ubicación al final):
// no hay otra base de datos. Si el equipo no soporta WebGL (o Three.js no carga), se muestra el plano 2D.
//
// Interfaz con la app (adaptador A, definido en index.html):
//   A.items()            filas MATERIAL: id_material, nombre, stock, minimo, categoria, sector, pasillo, rack, nivel, posicion, fecha_ingreso, estado…
//   A.layout()           dimensiones guardadas de la bodega (o null)
//   A.puedeEditar()      true para Bodega e Infraestructura
//   A.guardarItems(rows) upsert de filas (cola con reintentos) → {ok, enviado}
//   A.guardarLayout(l)   guarda dimensiones → {ok, enviado}
//   A.XLSX()             SheetJS (lectura de Excel/CSV)
//   A.toast(msg, tipo)

const ESTADOS_OK = ['disponible', 'ok', 'activo'];
export const LAYOUT_DEFAULT = {sectores: 2, pasillos: 2, racks: 4, niveles: 3, posiciones: 4,
  rackAncho: 2.4, rackFondo: 1.1, nivelAlto: 1.3, pasilloAncho: 3.2, sepRack: 0.3, sepSector: 5};
const LIM = {sectores: [1, 6], pasillos: [1, 6], racks: [1, 12], niveles: [1, 6], posiciones: [1, 8],
  rackAncho: [1, 6], rackFondo: [0.6, 2], nivelAlto: [0.6, 2.5], pasilloAncho: [2, 6], sepRack: [0, 1], sepSector: [2, 10]};
export const MAX_UBICACIONES = 6000;   // tope para no ahogar tablets de gama baja
const COLOR = {ok: 0x22c55e, bajo: 0xfacc15, critico: 0xef4444, libre: 0x94a3b8, sel: 0x38bdf8, dim: 0x3b4658};
const hex = c => '#' + c.toString(16).padStart(6, '0');
const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const norm = s => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
const letra = i => String.fromCharCode(65 + i);
const ETIQ = {ok: 'Stock adecuado', bajo: 'Stock bajo', critico: 'Crítico / sin stock', libre: 'Disponible'};

// ============================================================ LAYOUT Y UBICACIONES
const acotar = (v, [a, b], def) => { v = +v; return isFinite(v) ? Math.min(b, Math.max(a, v)) : def; };
export function normalizarLayout(l) {
  l = l || {}; const o = {};
  ['sectores', 'pasillos', 'racks', 'niveles', 'posiciones'].forEach(k => o[k] = Math.round(acotar(l[k], LIM[k], LAYOUT_DEFAULT[k])));
  ['rackAncho', 'rackFondo', 'nivelAlto', 'pasilloAncho', 'sepRack', 'sepSector'].forEach(k => o[k] = Math.round(acotar(l[k], LIM[k], LAYOUT_DEFAULT[k]) * 100) / 100);
  return o;
}
export const capacidad = L => L.sectores * L.pasillos * L.racks * L.niveles * L.posiciones;
export const claveUbic = (sector, p, r, n, q) => `${sector}-${p}-${r}-${n}-${q}`;

// Cada ubicación: sector (A, B…) · pasillo · rack · nivel (1 = piso) · posición (hueco dentro del nivel).
export function generarSlots(L) {
  const slots = [], sectorW = L.racks * L.rackAncho + (L.racks - 1) * L.sepRack, bay = L.rackAncho / L.posiciones;
  for (let s = 0; s < L.sectores; s++) {
    const x0 = s * (sectorW + L.sepSector), sector = letra(s);
    for (let p = 1; p <= L.pasillos; p++) {
      const z0 = (p - 1) * (L.rackFondo + L.pasilloAncho);
      for (let r = 1; r <= L.racks; r++) {
        const xr = x0 + (r - 1) * (L.rackAncho + L.sepRack);
        for (let n = 1; n <= L.niveles; n++) {
          const y = 0.14 + (n - 1) * L.nivelAlto;
          for (let q = 1; q <= L.posiciones; q++) {
            slots.push({key: claveUbic(sector, p, r, n, q), sector, p, r, n, q, x: xr + (q - 0.5) * bay, y, z: z0 + L.rackFondo / 2,
              bw: bay, nh: L.nivelAlto, d: L.rackFondo, i: slots.length});
          }
        }
      }
    }
  }
  return slots;
}
export function extension(L) {
  const sectorW = L.racks * L.rackAncho + (L.racks - 1) * L.sepRack;
  const ancho = L.sectores * sectorW + (L.sectores - 1) * L.sepSector, fondo = L.pasillos * (L.rackFondo + L.pasilloAncho);
  return {ancho, fondo, alto: L.niveles * L.nivelAlto + 0.3, sectorW, cx: ancho / 2, cz: fondo / 2 - L.pasilloAncho / 2};
}

// ============================================================ ITEMS
const aISO = v => {
  if (v == null || v === '') return '';
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  const t = String(v).trim(), m = t.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  const d = new Date(t); return isNaN(d) ? '' : d.toISOString().slice(0, 10);
};
const entero = v => { const m = String(v == null ? '' : v).match(/\d+/); return m ? parseInt(m[0], 10) : 0; };
const sectorDe = v => { const t = String(v == null ? '' : v).trim().toUpperCase().replace(/^SECTOR\s*/, ''); return /^\d+$/.test(t) ? letra(parseInt(t, 10) - 1) : t.slice(0, 2); };
export function canonizar(row) {
  const it = {sku: String(row.id_material == null ? '' : row.id_material), desc: row.nombre || '', categoria: row.categoria || '',
    cantidad: +row.stock || 0, minimo: +row.minimo || 0, sector: sectorDe(row.sector), p: entero(row.pasillo), r: entero(row.rack),
    n: entero(row.nivel), q: entero(row.posicion), fecha: aISO(row.fecha_ingreso), estado: row.estado || '', unidad: row.unidad || '', costo: +row.costo_referencial || 0};
  it.key = (it.sector && it.p && it.r && it.n && it.q) ? claveUbic(it.sector, it.p, it.r, it.n, it.q) : '';
  return it;
}
export function semaforo(it) {
  const e = norm(it.estado);
  if (it.cantidad <= 0 || e === 'critico' || e === 'agotado' || (it.minimo > 0 && it.cantidad < it.minimo * 0.5)) return 'critico';
  if (it.minimo > 0 && it.cantidad < it.minimo) return 'bajo';
  return 'ok';
}
// Cruza items con ubicaciones: ocupación por clave, SKU sin ubicación, fuera de la bodega y ubicaciones repetidas.
export function mapear(items, slotsPorKey) {
  const ocupa = new Map(), sinUbicar = [], fuera = [], duplicados = [];
  items.forEach(it => {
    if (!it.key) { sinUbicar.push(it); return; }
    if (!slotsPorKey.has(it.key)) { fuera.push(it); return; }
    if (ocupa.has(it.key)) { duplicados.push(it); return; }
    ocupa.set(it.key, it);
  });
  return {ocupa, sinUbicar, fuera, duplicados};
}

// ============================================================ DEMOSTRACIÓN (100 SKU ficticios, solo en memoria)
const DEMO = {
  'Eléctrico': ['Tubo LED 18W', 'Enchufe doble', 'Interruptor simple', 'Cable 2,5 mm rollo', 'Automático 16A', 'Portalámpara E27', 'Caja de paso', 'Tablero 12 módulos', 'Canaleta 20x10', 'Foco exterior LED'],
  'Gasfitería': ['Llave de lavamanos', 'Sifón botella', 'Flexible 40 cm', 'Estanque WC', 'Cañería PVC 110', 'Codo PVC 90°', 'Cinta teflón', 'Válvula de paso', 'Grifería ducha', 'Pegamento PVC'],
  'Ferretería': ['Tornillo 6x1" caja', 'Clavo 3" kg', 'Taco Fischer 8', 'Bisagra 3"', 'Candado 40 mm', 'Escuadra metálica', 'Cinta métrica 5 m', 'Disco de corte', 'Broca 8 mm', 'Silicona neutra'],
  'Pintura': ['Látex blanco 1 gl', 'Esmalte al agua 1 gl', 'Antióxido 1 gl', 'Rodillo 23 cm', 'Brocha 3"', 'Lija grano 120', 'Masilla 1 kg', 'Diluyente 1 L', 'Cinta enmascarar', 'Bandeja pintura'],
  'Cerrajería': ['Chapa de embutir', 'Cerradura de pomo', 'Cilindro 60 mm', 'Pestillo', 'Cierrapuerta', 'Manilla palanca', 'Tirador', 'Bisagra pivotante', 'Cerrojo 4"', 'Llaves copias'],
  'Seguridad': ['Extintor PQS 6 kg', 'Luz de emergencia', 'Señalética salida', 'Guantes de cuero', 'Casco de seguridad', 'Lentes de seguridad', 'Arnés', 'Cinta de peligro', 'Botiquín', 'Mascarilla FFP2'],
  'Carpintería': ['Plancha OSB', 'Madera 2x4', 'Terciado 15 mm', 'Clavos 2"', 'Cola fría 1 L', 'Barniz 1 gl', 'Moldura pino', 'Bisagra puerta', 'Tablero melamina', 'Escuadra carpintero'],
  'Climatización': ['Filtro aire split', 'Gas R410A', 'Control remoto', 'Soporte split', 'Cañería cobre 1/4"', 'Aislante térmico', 'Cañón de estufa', 'Termostato', 'Capacitor 35 µF', 'Cinta aluminio'],
  'Techumbre': ['Plancha zinc 3 m', 'Canaleta PVC 3 m', 'Bajada aguas lluvia', 'Sellador techo', 'Tornillo techo', 'Cumbrera', 'Membrana asfáltica', 'Gancho canaleta', 'Remache pop', 'Pintura techo'],
  'Aseo': ['Cloro 5 L', 'Desengrasante', 'Escobillón', 'Mopa', 'Bolsas basura', 'Papel higiénico', 'Jabón líquido', 'Balde 10 L', 'Guantes goma', 'Pala de basura']
};
function semilla(n) { let a = n >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
export function generarDemo(L) {
  const rnd = semilla(2026), slots = generarSlots(L), orden = slots.map((_, i) => i);
  for (let i = orden.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [orden[i], orden[j]] = [orden[j], orden[i]]; }
  const items = []; let k = 0;
  Object.keys(DEMO).forEach(cat => DEMO[cat].forEach(nombre => {
    k++;
    const minimo = 5 + Math.floor(rnd() * 56), t = rnd(); let cantidad, estado = 'Disponible';
    if (t < 0.06) { cantidad = 0; estado = 'Agotado'; }
    else if (t < 0.15) { cantidad = Math.max(1, Math.floor(minimo * 0.4 * rnd())); estado = 'Crítico'; }
    else if (t < 0.35) cantidad = Math.max(minimo * 0.5, Math.floor(minimo * (0.55 + rnd() * 0.4)));
    else cantidad = Math.floor(minimo * (1.1 + rnd() * 3));
    if (estado === 'Disponible' && rnd() < 0.08) estado = 'Reservado'; else if (estado === 'Disponible' && rnd() < 0.05) estado = 'En revisión';
    const s = slots[orden[k - 1]], mes = 1 + Math.floor(rnd() * 11), dia = 1 + Math.floor(rnd() * 27);
    const it = {sku: 'DEMO-' + String(k).padStart(3, '0'), desc: nombre, categoria: cat, cantidad: Math.round(cantidad), minimo, unidad: 'unidad',
      fecha: `2026-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`, estado, costo: 0, demo: true,
      sector: s ? s.sector : '', p: s ? s.p : 0, r: s ? s.r : 0, n: s ? s.n : 0, q: s ? s.q : 0};
    it.key = s ? s.key : ''; items.push(it);
  }));
  return items;
}

// ============================================================ IMPORTACIÓN (Excel / CSV)
const COLS = {sku: ['sku', 'codigosku', 'codigo', 'idmaterial', 'id'], desc: ['descripcion', 'descripcionproducto', 'producto', 'nombre', 'detalle'],
  categoria: ['categoria', 'rubro', 'familia'], cantidad: ['cantidad', 'cantidaddisponible', 'stock', 'existencia'],
  minimo: ['stockminimo', 'minimo', 'stockmin', 'min'], sector: ['sector', 'zona'], pasillo: ['pasillo'], rack: ['rack', 'estanteria', 'estante'],
  nivel: ['nivel', 'piso', 'altura'], posicion: ['posicion', 'pos', 'hueco'], fecha: ['fechaingreso', 'fechadeingreso', 'fecha', 'ingreso'],
  estado: ['estado', 'estadoproducto', 'estadodelproducto']};
const colClave = h => { const n = norm(h).replace(/[^a-z0-9]/g, ''); return Object.keys(COLS).find(k => COLS[k].includes(n)) || ''; };
export const PLANTILLA_CSV = 'SKU,Descripción,Categoría,Cantidad disponible,Stock mínimo,Sector,Pasillo,Rack,Nivel,Posición,Fecha de ingreso,Estado\n' +
  'SKU-0001,Tubo LED 18W,Eléctrico,40,10,A,1,1,1,1,2026-03-15,Disponible\nSKU-0002,Llave de lavamanos,Gasfitería,6,8,A,1,1,1,2,2026-04-02,Disponible\n';

// Devuelve {filas, faltantes}: cada fila ya validada contra el layout. Estados: ok | aviso | error.
export function validarFilas(matriz, L) {
  if (!matriz.length) return {filas: [], faltantes: ['sin datos']};
  let iH = matriz.findIndex(r => r.some(c => colClave(c) === 'sku') && r.some(c => colClave(c) === 'desc'));
  if (iH < 0) return {filas: [], faltantes: ['SKU', 'Descripción']};
  const col = {}; matriz[iH].forEach((h, i) => { const k = colClave(h); if (k && !(k in col)) col[k] = i; });
  const faltantes = ['cantidad'].filter(k => !(k in col));
  const filas = [], porSku = new Map(), porUbic = new Map(), v = (r, k) => (k in col ? r[col[k]] : '');
  matriz.slice(iH + 1).forEach((r, idx) => {
    if (!r.some(c => String(c).trim() !== '')) return;
    const f = {linea: iH + idx + 2, sku: String(v(r, 'sku')).trim(), desc: String(v(r, 'desc')).trim(), categoria: String(v(r, 'categoria')).trim(),
      cantidad: Number(String(v(r, 'cantidad')).replace(',', '.')), minimo: Number(String(v(r, 'minimo')).replace(',', '.')),
      sector: sectorDe(v(r, 'sector')), p: entero(v(r, 'pasillo')), r: entero(v(r, 'rack')), n: entero(v(r, 'nivel')), q: entero(v(r, 'posicion')),
      fecha: aISO(v(r, 'fecha')), estado: String(v(r, 'estado')).trim(), avisos: [], errores: []};
    if (!f.sku) f.errores.push('falta el SKU');
    if (!f.desc) f.errores.push('falta la descripción');
    if (!isFinite(f.cantidad) || f.cantidad < 0) { f.errores.push('cantidad inválida'); f.cantidad = 0; }
    if (!isFinite(f.minimo) || f.minimo < 0) { f.avisos.push('stock mínimo inválido (queda en 0)'); f.minimo = 0; }
    const hayUbic = f.sector || f.p || f.r || f.n || f.q;
    f.key = '';
    if (!hayUbic) f.avisos.push('sin ubicación: quedará "sin ubicar"');
    else if (!(f.sector && f.p && f.r && f.n && f.q)) f.avisos.push('ubicación incompleta: quedará "sin ubicar"');
    else {
      f.key = claveUbic(f.sector, f.p, f.r, f.n, f.q);
      const idxS = f.sector.length === 1 ? f.sector.charCodeAt(0) - 65 : -1;
      if (idxS < 0 || idxS >= L.sectores || f.p > L.pasillos || f.r > L.racks || f.n > L.niveles || f.q > L.posiciones) f.avisos.push('ubicación fuera de las dimensiones actuales de la bodega');
    }
    if (f.sku) {
      if (porSku.has(f.sku)) { const a = porSku.get(f.sku); a.errores.push('SKU repetido: se usa la fila ' + f.linea); }
      porSku.set(f.sku, f);
    }
    if (f.key && !f.errores.length) {
      if (porUbic.has(f.key)) f.errores.push('la ubicación ' + f.key + ' ya la usa la fila ' + porUbic.get(f.key).linea);
      else porUbic.set(f.key, f);
    }
    filas.push(f);
  });
  filas.forEach(f => { f.estadoFila = f.errores.length ? 'error' : (f.avisos.length ? 'aviso' : 'ok'); });
  return {filas, faltantes};
}
// Dimensiones mínimas para que todas las ubicaciones del archivo quepan.
export function layoutNecesario(filas, L) {
  const o = Object.assign({}, L);
  filas.filter(f => f.key && !f.errores.length).forEach(f => {
    o.sectores = Math.max(o.sectores, f.sector.length === 1 ? f.sector.charCodeAt(0) - 64 : 0);
    o.pasillos = Math.max(o.pasillos, f.p); o.racks = Math.max(o.racks, f.r); o.niveles = Math.max(o.niveles, f.n); o.posiciones = Math.max(o.posiciones, f.q);
  });
  return o;
}
export const filaAItem = f => ({id_material: f.sku, nombre: f.desc, categoria: f.categoria, stock: f.cantidad, minimo: f.minimo,
  sector: f.sector, pasillo: f.p || '', rack: f.r || '', nivel: f.n || '', posicion: f.q || '', fecha_ingreso: f.fecha, estado: f.estado});

// ============================================================ ESTILOS
const CSS = `
.b3d{display:flex;flex-direction:column;gap:12px}
.b3d [hidden]{display:none !important}
.b3d-banner{background:#7c2d12;color:#ffedd5;border-radius:10px;padding:10px 14px;font-size:13px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.b3d-banner b{color:#fff}.b3d-banner button{margin-left:auto}
.b3d-kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px}
.b3d-kpi{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:10px 12px;min-width:0}
.b3d-kpi .v{font-size:22px;font-weight:800;line-height:1.1}.b3d-kpi .l{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-top:2px}
.b3d-kpi.crit .v{color:#ef4444}.b3d-kpi.ok .v{color:#22c55e}
.b3d-main{display:grid;grid-template-columns:250px minmax(0,1fr) 290px;gap:12px;align-items:start}
.b3d-side,.b3d-info{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:12px;font-size:13px}
.b3d-side h4,.b3d-info h4{margin:0 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.b3d-side .b3d-blk{margin-bottom:14px}
.b3d-side input[type=text],.b3d-side select,.b3d-info select,.b3d-info input,.b3d-cfg input{width:100%;padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg);color:var(--text);font-size:13px}
.b3d-side label,.b3d-info label,.b3d-cfg label{font-size:11px;color:var(--muted);display:block;margin:6px 0 2px}
.b3d-res{max-height:210px;overflow:auto;margin-top:6px;border:1px solid var(--border);border-radius:8px}
.b3d-res button{display:block;width:100%;text-align:left;padding:7px 9px;background:none;border:0;border-bottom:1px solid var(--border);color:var(--text);font-size:12px;cursor:pointer}
.b3d-res button:last-child{border-bottom:0}.b3d-res button:hover,.b3d-res button.on{background:var(--surface2)}
.b3d-res small{color:var(--muted);display:block}
.b3d-chk{display:flex;align-items:center;gap:7px;margin:4px 0;font-size:12px;cursor:pointer}.b3d-chk input{width:auto}
.b3d-dot{width:12px;height:12px;border-radius:3px;display:inline-block;flex:none}
.b3d-btn{padding:8px 12px;border-radius:8px;border:1px solid var(--border);background:var(--surface2);color:var(--text);font-size:12px;font-weight:700;cursor:pointer}
.b3d-btn:hover{border-color:var(--accent)}.b3d-btn.pri{background:var(--accent);color:#000;border-color:var(--accent)}.b3d-btn.on{background:var(--accent);color:#000;border-color:var(--accent)}
.b3d-btn.peligro{border-color:#ef4444;color:#ef4444}.b3d-btn:disabled{opacity:.5;cursor:not-allowed}
.b3d-acc{display:grid;gap:6px}
.b3d-stage{background:#0b1220;border:1px solid var(--border);border-radius:12px;position:relative;overflow:hidden;min-width:0}
.b3d-bar{display:flex;gap:6px;flex-wrap:wrap;padding:8px;background:var(--surface);border-bottom:1px solid var(--border)}
.b3d-view{position:relative;height:clamp(380px,62vh,720px);outline:none}
.b3d-view canvas{display:block;width:100%;height:100%;touch-action:none}
.b3d-tip{position:absolute;pointer-events:none;background:rgba(15,23,42,.94);color:#f1f5f9;border:1px solid #334155;border-radius:8px;padding:6px 9px;font-size:12px;z-index:3;max-width:240px;display:none}
.b3d-vacio{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;color:#cbd5e1;padding:20px;pointer-events:none;font-size:13px}
.b3d-vacio>div{background:rgba(15,23,42,.88);border:1px solid #334155;border-radius:12px;padding:14px 18px;max-width:380px;pointer-events:auto}
.b3d-pad{position:absolute;left:10px;bottom:10px;display:none;grid-template-columns:repeat(3,42px);grid-template-rows:repeat(2,42px);gap:4px;z-index:3}
.b3d-pad.on{display:grid}.b3d-pad button{background:rgba(15,23,42,.82);color:#fff;border:1px solid #475569;border-radius:10px;font-size:16px;touch-action:none}
.b3d-ayuda{position:absolute;right:10px;bottom:8px;font-size:11px;color:#94a3b8;background:rgba(15,23,42,.7);padding:3px 8px;border-radius:6px;pointer-events:none;z-index:2}
.b3d-plano{height:100%;overflow:auto;padding:12px;color:#e2e8f0}
.b3d-p-sec{margin-bottom:18px}.b3d-p-sec h5{margin:0 0 8px;font-size:13px;color:#f59e0b}
.b3d-p-fila{display:flex;gap:10px;align-items:flex-start;margin-bottom:8px;flex-wrap:wrap}.b3d-p-fila>span{font-size:11px;color:#94a3b8;width:62px;padding-top:2px}
.b3d-p-rack{display:grid;gap:2px;padding:3px;border:1px solid #475569;border-radius:4px;background:#1e293b}
.b3d-c{width:17px;height:15px;border-radius:2px;border:0;padding:0;cursor:pointer}.b3d-c.sel{outline:2px solid #38bdf8;outline-offset:1px}
.b3d-fich dl{margin:0;display:grid;grid-template-columns:auto 1fr;gap:4px 10px;font-size:12px}.b3d-fich dt{color:var(--muted)}.b3d-fich dd{margin:0;font-weight:600;word-break:break-word}
.b3d-chip{display:inline-block;padding:2px 9px;border-radius:99px;font-size:11px;font-weight:800;color:#000}
.b3d-barra{height:8px;background:var(--bg);border-radius:4px;overflow:hidden;margin:4px 0 8px}.b3d-barra>div{height:100%}
.b3d-cfg{display:grid;grid-template-columns:repeat(2,1fr);gap:4px 8px}
.b3d-modal{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:80;display:flex;align-items:center;justify-content:center;padding:16px}
.b3d-modal>div{background:var(--surface);border:1px solid var(--border);border-radius:14px;max-width:880px;width:100%;max-height:90vh;overflow:auto;padding:16px}
.b3d-tbl{width:100%;border-collapse:collapse;font-size:12px}.b3d-tbl th,.b3d-tbl td{padding:4px 6px;border-bottom:1px solid var(--border);text-align:left}
.b3d-tbl tr.error td{color:#ef4444}.b3d-tbl tr.aviso td{color:#f59e0b}
@media (max-width:1180px){.b3d-main{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.b3d-stage{grid-column:1 / -1;order:-1}.b3d-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media (max-width:760px){.b3d-main{grid-template-columns:minmax(0,1fr)}.b3d-view{height:clamp(320px,56vh,520px)}}
`;

// ============================================================ ESCENA 3D (Three.js)
async function cargarThree() {
  const T = await import('./vendor/three/three.module.min.js');
  const {OrbitControls} = await import('./vendor/three/OrbitControls.js');   // resuelve 'three' con el import map de index.html
  return {T, OC: OrbitControls};
}
function hayWebGL() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; }
}

class Escena {
  constructor(T, OC, host, cb) {
    this.T = T; this.cb = cb; this.host = host; this.vistaActual = 'libre'; this.dirty = true; this.tween = null; this.keys = new Set(); this.pad = new Set();
    this.yaw = 0; this.pitch = 0; this.raf = 0; this.slotsOcc = []; this.slotsFree = []; this.ext = null; this.L = null;
    const r = this.renderer = new T.WebGLRenderer({antialias: true, powerPreference: 'low-power'});
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); r.setClearColor(0x0b1220);
    this.canvas = r.domElement; this.canvas.tabIndex = 0; host.appendChild(this.canvas);
    this.scene = new T.Scene(); this.camera = new T.PerspectiveCamera(50, 1, 0.1, 600);
    this.scene.add(new T.HemisphereLight(0xdbeafe, 0x1e293b, 1.15));
    const sol = new T.DirectionalLight(0xffffff, 1.1); sol.position.set(40, 80, 30); this.scene.add(sol);
    const c = this.controls = new OC(this.camera, this.canvas);
    c.enableDamping = true; c.dampingFactor = 0.09; c.minDistance = 1.2; c.maxPolarAngle = Math.PI * 0.485; c.screenSpacePanning = true;
    if (c.listenToKeyEvents) c.listenToKeyEvents(this.canvas);
    c.addEventListener('change', () => { this.dirty = true; });
    this.ray = new T.Raycaster(); this.mundo = new T.Group(); this.scene.add(this.mundo); this.dinamico = new T.Group(); this.scene.add(this.dinamico);
    this._eventos();
    this.ro = new ResizeObserver(() => this.ajustar()); this.ro.observe(host);
  }
  _eventos() {
    const cv = this.canvas;
    cv.addEventListener('pointerdown', e => { this._down = {x: e.clientX, y: e.clientY, t: performance.now()}; this._last = {x: e.clientX, y: e.clientY}; cv.focus({preventScroll: true}); });
    cv.addEventListener('pointermove', e => {
      if (this.vistaActual === 'fp' && e.buttons && this._last) {
        this.yaw -= (e.clientX - this._last.x) * 0.005; this.pitch = Math.max(-1.2, Math.min(1.2, this.pitch - (e.clientY - this._last.y) * 0.004));
        this._last = {x: e.clientX, y: e.clientY}; this._aplicarFP(); return;
      }
      if (e.pointerType === 'mouse' && !e.buttons) this._hover(e);
    });
    cv.addEventListener('pointerup', e => {
      const d = this._down; this._down = null;
      if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6 && performance.now() - d.t < 600) this.cb.onPick(this._golpe(e));
    });
    cv.addEventListener('pointerleave', () => this.cb.onHover(null));
    cv.addEventListener('keydown', e => { const k = e.key.toLowerCase(); if (this.vistaActual === 'fp' && ['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(k)) { this.keys.add(k); e.preventDefault(); } });
    cv.addEventListener('keyup', e => this.keys.delete(e.key.toLowerCase()));
    cv.addEventListener('blur', () => this.keys.clear());
  }
  _golpe(e) {
    const T = this.T, r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    const objs = [this.meshOcc, this.meshFree].filter(Boolean), hit = this.ray.intersectObjects(objs, false)[0];
    if (!hit || hit.instanceId == null) return null;
    return (hit.object === this.meshOcc ? this.slotsOcc : this.slotsFree)[hit.instanceId] || null;
  }
  _hover(e) {
    const t = performance.now(); if (t - (this._hv || 0) < 70) return; this._hv = t;
    const r = this.canvas.getBoundingClientRect(); this.cb.onHover(this._golpe(e), e.clientX - r.left, e.clientY - r.top);
  }
  ajustar() {
    const w = this.host.clientWidth, h = this.host.clientHeight; if (!w || !h) return;
    this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.dirty = true;
  }
  _limpiar(grupo) {
    for (let i = grupo.children.length - 1; i >= 0; i--) {
      const o = grupo.children[i]; grupo.remove(o);
      o.traverse(n => { if (n.geometry) n.geometry.dispose(); if (n.material) { (n.material.map) && n.material.map.dispose(); n.material.dispose(); } });
    }
  }
  _etiqueta(texto, {px = 56, color = '#f1f5f9', escala = 2, y = 0}) {
    const T = this.T, c = document.createElement('canvas'), g = c.getContext('2d'); g.font = `bold ${px}px system-ui,sans-serif`;
    const w = Math.ceil(g.measureText(texto).width) + 24; c.width = w; c.height = px + 20; g.font = `bold ${px}px system-ui,sans-serif`;
    g.fillStyle = 'rgba(15,23,42,.72)'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = color; g.textBaseline = 'middle'; g.fillText(texto, 12, c.height / 2 + 2);
    const s = new T.Sprite(new T.SpriteMaterial({map: new T.CanvasTexture(c), depthWrite: false})); s.scale.set(escala * c.width / c.height, escala, 1); s.position.y = y; return s;
  }
  // Estructura fija: piso, pasillos, parantes y vigas de cada rack, etiquetas. Se rehace solo si cambian las dimensiones.
  construir(L) {
    const T = this.T; this.L = L; this._limpiar(this.mundo); this._limpiar(this.dinamico); this.meshOcc = this.meshFree = null;
    const ext = this.ext = extension(L), tam = Math.max(ext.ancho, ext.fondo) + 40;
    const piso = new T.Mesh(new T.PlaneGeometry(tam, tam), new T.MeshStandardMaterial({color: 0x182234, roughness: 1})); piso.rotation.x = -Math.PI / 2; piso.position.set(ext.cx, 0, ext.cz); this.mundo.add(piso);
    const grid = new T.GridHelper(tam, Math.round(tam / 2), 0x2a374d, 0x1d2839); grid.position.set(ext.cx, 0.01, ext.cz); this.mundo.add(grid);
    const matPas = new T.MeshStandardMaterial({color: 0x26354b, roughness: 1});
    const racks = L.sectores * L.pasillos * L.racks, perRack = 4 + 2 * (L.niveles + 1);
    const est = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial({roughness: 0.6, metalness: 0.3}), racks * perRack);
    const m = new T.Matrix4(), col = new T.Color(); let k = 0;
    const poner = (x, y, z, sx, sy, sz, c) => { m.compose(new T.Vector3(x, y, z), new T.Quaternion(), new T.Vector3(sx, sy, sz)); est.setMatrixAt(k, m); est.setColorAt(k, col.setHex(c)); k++; };
    const H = L.niveles * L.nivelAlto + 0.2;
    for (let s = 0; s < L.sectores; s++) {
      const x0 = s * (ext.sectorW + L.sepSector);
      for (let p = 0; p < L.pasillos; p++) {
        const z0 = p * (L.rackFondo + L.pasilloAncho);
        const pas = new T.Mesh(new T.PlaneGeometry(ext.sectorW + 1, L.pasilloAncho - 0.4), matPas); pas.rotation.x = -Math.PI / 2; pas.position.set(x0 + ext.sectorW / 2, 0.02, z0 + L.rackFondo + L.pasilloAncho / 2); this.mundo.add(pas);
        { const et = this._etiqueta('Pasillo ' + (p + 1), {px: 44, escala: 0.9, color: '#fbbf24', y: 0.7}); et.position.x = x0 - 1.3; et.position.z = z0 + L.rackFondo + L.pasilloAncho / 2; this.mundo.add(et); }
        for (let r = 0; r < L.racks; r++) {
          const xr = x0 + r * (L.rackAncho + L.sepRack);
          [[0.04, 0.04], [L.rackAncho - 0.04, 0.04], [0.04, L.rackFondo - 0.04], [L.rackAncho - 0.04, L.rackFondo - 0.04]].forEach(([dx, dz]) => poner(xr + dx, H / 2, z0 + dz, 0.08, H, 0.08, 0x475569));
          for (let n = 0; n <= L.niveles; n++) { const y = 0.14 + n * L.nivelAlto; poner(xr + L.rackAncho / 2, y, z0 + 0.04, L.rackAncho, 0.08, 0.07, 0xf59e0b); poner(xr + L.rackAncho / 2, y, z0 + L.rackFondo - 0.04, L.rackAncho, 0.08, 0.07, 0xf59e0b); }
          if (racks <= 96) { const et = this._etiqueta('R' + (r + 1), {px: 40, escala: 0.55, color: '#94a3b8', y: H + 0.45}); et.position.x = xr + L.rackAncho / 2; et.position.z = z0 + L.rackFondo / 2; this.mundo.add(et); }
        }
      }
      const sec = this._etiqueta('Sector ' + letra(s), {px: 64, escala: 1.5, color: '#f59e0b', y: H + 1.6}); sec.position.x = x0 + ext.sectorW / 2; sec.position.z = ext.fondo / 2 - L.pasilloAncho / 2; this.mundo.add(sec);
    }
    est.instanceMatrix.needsUpdate = true; est.instanceColor.needsUpdate = true; est.frustumCulled = false; this.mundo.add(est);
    this.dirty = true;
  }
  // Cajas de carga (color semáforo), pallets, ubicaciones libres y marco de selección. Se rehace al cambiar datos, filtros o selección.
  pintar({slots, ocupa, colorOcc, mostrarLibre, selKey}) {
    const T = this.T; this._limpiar(this.dinamico);
    const occ = [], libres = [];
    slots.forEach(s => { if (ocupa.has(s.key)) occ.push(s); else if (mostrarLibre(s) || s.key === selKey) libres.push(s); });
    this.slotsOcc = occ; this.slotsFree = libres;
    const m = new T.Matrix4(), col = new T.Color(), q = new T.Quaternion();
    const caja = (n, mat) => { const i = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), mat, Math.max(1, n)); i.count = n; i.frustumCulled = false; return i; };
    const mo = this.meshOcc = caja(occ.length, new T.MeshStandardMaterial({roughness: 0.65, metalness: 0.05}));
    const mp = caja(occ.length, new T.MeshStandardMaterial({color: 0x8a6a3b, roughness: 0.9}));
    occ.forEach((s, i) => {
      m.compose(new T.Vector3(s.x, s.y + 0.1 + s.nh * 0.31, s.z), q, new T.Vector3(s.bw * 0.8, s.nh * 0.62, s.d * 0.82)); mo.setMatrixAt(i, m); mo.setColorAt(i, col.setHex(colorOcc(s, ocupa.get(s.key))));
      m.compose(new T.Vector3(s.x, s.y + 0.05, s.z), q, new T.Vector3(s.bw * 0.88, 0.1, s.d * 0.9)); mp.setMatrixAt(i, m);
    });
    if (occ.length) { mo.instanceMatrix.needsUpdate = true; mo.instanceColor.needsUpdate = true; } this.dinamico.add(mp); this.dinamico.add(mo);
    const mf = this.meshFree = caja(libres.length, new T.MeshBasicMaterial({transparent: true, opacity: 0.17, depthWrite: false}));
    libres.forEach((s, i) => { m.compose(new T.Vector3(s.x, s.y + s.nh / 2, s.z), q, new T.Vector3(s.bw * 0.92, s.nh * 0.92, s.d * 0.94)); mf.setMatrixAt(i, m); mf.setColorAt(i, col.setHex(s.key === selKey ? COLOR.sel : COLOR.libre)); });
    if (libres.length) { mf.instanceMatrix.needsUpdate = true; mf.instanceColor.needsUpdate = true; } this.dinamico.add(mf);
    const sel = selKey && slots.find(s => s.key === selKey);
    if (sel) {
      const e = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(1, 1, 1)), new T.LineBasicMaterial({color: COLOR.sel, depthTest: false}));
      e.scale.set(sel.bw * 0.98, sel.nh * 0.98, sel.d * 1.0); e.position.set(sel.x, sel.y + sel.nh / 2, sel.z); e.renderOrder = 20; this.dinamico.add(e);
    }
    this.dirty = true;
  }
  // ---- cámara
  _fit(vista) {
    const T = this.T, e = this.ext, L = this.L, a = this.camera.aspect || 1.6, diag = Math.hypot(e.ancho, e.fondo), c = new T.Vector3(e.cx, e.alto / 3, e.cz);
    const dist = (fov, w, h) => { const t = Math.tan(fov * Math.PI / 360); return Math.max(h / 2 / t, w / 2 / (t * a)) * 1.18; };
    if (vista === 'aerea') { const fov = 45; return {fov, target: new T.Vector3(e.cx, 0, e.cz), pos: new T.Vector3(e.cx, dist(fov, e.ancho, e.fondo + 2) + e.alto, e.cz + 0.001)}; }
    const az = vista === 'iso' ? Math.PI / 4 : 0.5, el = vista === 'iso' ? 0.615 : 0.52, fov = vista === 'iso' ? 26 : 48, d = dist(fov, diag, e.alto * 2 + diag * 0.35);
    return {fov, target: c, pos: new T.Vector3(c.x + Math.sin(az) * Math.cos(el) * d, c.y + Math.sin(el) * d, c.z + Math.cos(az) * Math.cos(el) * d)};
  }
  _ir(p, ms = 650) {
    if (!ms) { this.camera.position.copy(p.pos); this.controls.target.copy(p.target); this.camera.fov = p.fov; this.camera.updateProjectionMatrix(); this.controls.update(); this.dirty = true; return; }
    this.tween = {t: 0, ms, p0: this.camera.position.clone(), t0: this.controls.target.clone(), f0: this.camera.fov, p};
  }
  vista(nombre, instantaneo) {
    const T = this.T, antes = this.vistaActual; this.vistaActual = nombre; this.tween = null;
    const fp = nombre === 'fp'; this.controls.enabled = !fp;
    if (fp) {
      const L = this.L; this.yaw = 0; this.pitch = 0; this.camera.fov = 70; this.camera.updateProjectionMatrix();
      this.camera.position.set(1.2, 1.65, L.rackFondo + L.pasilloAncho / 2); this._aplicarFP(); return;
    }
    if (antes === 'fp') { this.camera.rotation.set(0, 0, 0); }
    this._ir(this._fit(nombre), instantaneo ? 0 : 700);
  }
  enfocar(slot) {
    if (this.vistaActual === 'fp') { this.vistaActual = 'libre'; this.controls.enabled = true; }
    const T = this.T, t = new T.Vector3(slot.x, slot.y + slot.nh / 2, slot.z);
    this._ir({fov: 45, target: t, pos: new T.Vector3(slot.x + 1.6, t.y + 1.4, slot.z + slot.d / 2 + 5.5)}, 800);
  }
  _aplicarFP() { this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ'); this.dirty = true; }
  paso(dt) {
    const T = this.T;
    if (this.tween) {
      const w = this.tween; w.t += dt * 1000 / w.ms; const k = Math.min(1, w.t), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.camera.position.lerpVectors(w.p0, w.p.pos, e); this.controls.target.lerpVectors(w.t0, w.p.target, e);
      this.camera.fov = w.f0 + (w.p.fov - w.f0) * e; this.camera.updateProjectionMatrix(); this.controls.update(); this.dirty = true; if (k >= 1) this.tween = null;
    }
    if (this.vistaActual === 'fp') {
      const has = k => this.keys.has(k) || this.pad.has(k), correr = this.keys.has('shift') ? 2 : 1;
      const fw = (has('w') || has('arrowup') ? 1 : 0) - (has('s') || has('arrowdown') ? 1 : 0), st = (has('d') ? 1 : 0) - (has('a') ? 1 : 0), giro = (has('q') || has('arrowleft') || has('giroizq') ? 1 : 0) - (has('e') || has('arrowright') || has('girodch') ? 1 : 0);
      if (giro) { this.yaw += giro * 1.6 * dt; this._aplicarFP(); }
      if (fw || st) {
        const v = 3 * correr * dt, sy = Math.sin(this.yaw), cy = Math.cos(this.yaw), p = this.camera.position, e = this.ext;
        p.x += (-sy * fw + cy * st) * v; p.z += (-cy * fw - sy * st) * v;
        p.x = Math.max(-3, Math.min(e.ancho + 3, p.x)); p.z = Math.max(-2, Math.min(e.fondo + 2, p.z)); this.dirty = true;
      }
    } else if (this.controls.enabled && this.controls.update()) this.dirty = true;
  }
  iniciar() {
    if (this.raf) return; let last = performance.now(); this.ajustar();
    const f = t => { this.raf = requestAnimationFrame(f); const dt = Math.min(0.1, (t - last) / 1000); last = t; this.paso(dt); if (this.dirty) { this.renderer.render(this.scene, this.camera); this.dirty = false; } };
    this.raf = requestAnimationFrame(f);
  }
  detener() { cancelAnimationFrame(this.raf); this.raf = 0; this.keys.clear(); this.pad.clear(); }
  destruir() { this.detener(); this.ro.disconnect(); this._limpiar(this.mundo); this._limpiar(this.dinamico); this.renderer.dispose(); this.canvas.remove(); }
  pantalla(s) {
    const T = this.T, v = new T.Vector3(s.x, s.y + s.nh / 2, s.z).project(this.camera), r = this.canvas.getBoundingClientRect();
    return {x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height, delante: v.z < 1};
  }
  depurar() { const p = this.camera.position, t = this.controls.target; return {vista: this.vistaActual, pos: [p.x, p.y, p.z].map(n => +n.toFixed(2)), target: [t.x, t.y, t.z].map(n => +n.toFixed(2)), animando: !!this.tween, ocupadas: this.slotsOcc.length, libres: this.slotsFree.length}; }
}

// ============================================================ CSV
function parseCSV(texto) {
  texto = texto.replace(/^\uFEFF/, '');
  const primera = texto.split(/\r?\n/)[0] || '', sep = [';', ',', '\t'].map(c => [c, primera.split(c).length - 1]).sort((a, b) => b[1] - a[1])[0][0];
  const filas = []; let fila = [], campo = '', q = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (q) { if (c === '"') { if (texto[i + 1] === '"') { campo += '"'; i++; } else q = false; } else campo += c; }
    else if (c === '"') q = true;
    else if (c === sep) { fila.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && texto[i + 1] === '\n') i++; fila.push(campo); filas.push(fila); fila = []; campo = ''; }
    else campo += c;
  }
  if (campo !== '' || fila.length) { fila.push(campo); filas.push(fila); }
  return filas.filter(f => f.some(c => String(c).trim() !== ''));
}
async function leerMatriz(file, A) {
  const nombre = file.name.toLowerCase(), buf = await file.arrayBuffer();
  if (nombre.endsWith('.csv') || nombre.endsWith('.txt')) {
    let txt = new TextDecoder('utf-8').decode(buf); if (txt.includes('\uFFFD')) txt = new TextDecoder('windows-1252').decode(buf);
    return parseCSV(txt);
  }
  const X = A.XLSX(); if (!X) throw new Error('El lector de Excel no está disponible (se necesita conexión la primera vez)');
  const wb = X.read(buf, {type: 'array'}); return X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {header: 1, raw: true, defval: ''});
}

// ============================================================ CONTROLADOR (interfaz, filtros, ficha, importación)
const ESQUELETO = `
<div class="b3d">
  <div class="b3d-banner" id="b3d-banner" hidden></div>
  <div class="b3d-kpis" id="b3d-kpis"></div>
  <div class="b3d-main">
    <aside class="b3d-side" id="b3d-side">
      <div class="b3d-blk"><h4>Buscar producto</h4><input type="text" id="b3d-q" placeholder="SKU o descripción…" autocomplete="off"><div class="b3d-res" id="b3d-res" hidden></div></div>
      <div class="b3d-blk"><h4>Filtros</h4>
        <label>Sector</label><select id="b3d-fs"></select><label>Pasillo</label><select id="b3d-fp"></select><label>Categoría</label><select id="b3d-fc"></select>
        <div id="b3d-sem" style="margin-top:8px"></div><button class="b3d-btn" data-act="limpiar" style="margin-top:4px;width:100%">Limpiar filtros</button></div>
      <div class="b3d-blk" id="b3d-aviso"></div>
      <div class="b3d-blk b3d-acc" id="b3d-acc"></div>
      <div class="b3d-blk" id="b3d-cfg" hidden></div>
      <input type="file" id="b3d-file" accept=".xlsx,.xls,.csv,.txt" hidden>
    </aside>
    <section class="b3d-stage"><div class="b3d-bar" id="b3d-bar"></div>
      <div class="b3d-view" id="b3d-view"><div class="b3d-tip" id="b3d-tip"></div>
        <div class="b3d-pad" id="b3d-pad"><button data-p="giroizq">↶</button><button data-p="w">▲</button><button data-p="girodch">↷</button><button data-p="a">◀</button><button data-p="s">▼</button><button data-p="d">▶</button></div>
        <div class="b3d-ayuda" id="b3d-ayuda"></div><div class="b3d-vacio" id="b3d-vacio" hidden></div><div class="b3d-plano" id="b3d-plano" hidden></div></div></section>
    <aside class="b3d-info b3d-fich" id="b3d-info"></aside>
  </div>
</div>`;
const VISTAS = [['aerea', '🛰 Aérea'], ['iso', '◇ Isométrica'], ['libre', '🖱 Libre'], ['fp', '🚶 Primera persona'], ['plano', '▦ Plano 2D']];
const AYUDA = {libre: 'Arrastra: girar · Rueda: zoom · Clic derecho: mover · Flechas: mover', aerea: 'Arrastra: girar · Rueda: zoom · Clic derecho: mover', iso: 'Arrastra: girar · Rueda: zoom · Clic derecho: mover',
  fp: 'W A S D / flechas: caminar · Q E: girar · Arrastra: mirar · Shift: correr', plano: ''};
const ESTADOS_PROD = ['Disponible', 'Reservado', 'En revisión', 'Dañado', 'Crítico', 'Agotado'];
const fmtNum = n => (Math.round(n * 10) / 10).toLocaleString('es-CL');

export async function montar(host, A) {
  if (!document.getElementById('b3d-css')) { const st = document.createElement('style'); st.id = 'b3d-css'; st.textContent = CSS; document.head.appendChild(st); }
  const est = {demo: false, demoItems: [], demoLayout: null, filtros: {q: '', sector: '', pasillo: '', categoria: '', ver: {ok: true, bajo: true, critico: true, libre: true}},
    selKey: '', selSku: '', mover: '', editando: false, vista: 'libre', modo3d: false, reales: [], iniciado: false, visible: false, cfgAbierta: false};
  const datos = {L: LAYOUT_DEFAULT, slots: [], porKey: new Map(), items: [], ocupa: new Map(), sinUbicar: [], fuera: [], duplicados: [], cap: 0, claveL: ''};
  host.innerHTML = ESQUELETO;
  const $ = id => host.querySelector('#' + id), editar = () => !!A.puedeEditar();
  let escena = null;

  // ---------- datos
  const layoutActivo = () => est.demo ? (est.demoLayout || LAYOUT_DEFAULT) : normalizarLayout(A.layout());
  function recalcular() {
    const L = layoutActivo(), clave = JSON.stringify(L), cambio = clave !== datos.claveL;
    if (cambio) { datos.L = L; datos.claveL = clave; datos.slots = generarSlots(L); datos.porKey = new Map(datos.slots.map(s => [s.key, s])); datos.cap = capacidad(L); }
    datos.items = est.demo ? est.demoItems : est.reales;
    Object.assign(datos, mapear(datos.items, datos.porKey));
    return cambio;
  }
  function refrescar() {
    est.reales = (A.items() || []).map(canonizar).filter(i => i.sku);
    if (!est.iniciado) { est.iniciado = true; if (!est.reales.some(i => i.key)) { est.demo = true; est.demoLayout = Object.assign({}, LAYOUT_DEFAULT); est.demoItems = generarDemo(est.demoLayout); } }
    const cambio = recalcular(); if (cambio && escena) escena.construir(datos.L);
    if (cambio && escena) escena.vista(est.vista === 'plano' ? 'libre' : est.vista, true);
    actualizar();
  }
  function activarDemo(on) {
    est.demo = on; est.selKey = est.selSku = est.mover = ''; est.editando = false;
    if (on) { est.demoLayout = est.demoLayout || Object.assign({}, LAYOUT_DEFAULT); est.demoItems = generarDemo(est.demoLayout); } else est.demoItems = [];
    const cambio = recalcular(); if (escena) { escena.construir(datos.L); escena.vista(est.vista === 'plano' ? 'libre' : est.vista, true); } void cambio; actualizar();
  }

  // ---------- visibilidad según filtros
  const coincide = (it, q) => norm(it.sku + ' ' + it.desc + ' ' + it.categoria).includes(norm(q));
  function pasa(s, it) {
    const f = est.filtros; if (f.sector && s.sector !== f.sector) return false; if (f.pasillo && String(s.p) !== f.pasillo) return false;
    if (!it) return f.ver.libre && !f.q && !f.categoria;
    if (!f.ver[semaforo(it)]) return false; if (f.categoria && it.categoria !== f.categoria) return false; if (f.q && !coincide(it, f.q)) return false; return true;
  }
  const colorDe = (s, it) => s.key === est.selKey ? COLOR.sel : (pasa(s, it) ? COLOR[semaforo(it)] : COLOR.dim);

  // ---------- pintado
  function kpis() {
    const ocup = datos.ocupa.size, crit = datos.items.filter(i => semaforo(i) === 'critico').length, pct = datos.cap ? 100 * ocup / datos.cap : 0;
    const k = [['Total de SKU', fmtNum(datos.items.length), ''], ['Ocupación', fmtNum(pct) + '%', ''], ['Ubicaciones disponibles', fmtNum(datos.cap - ocup), 'ok'],
      ['Ubicaciones ocupadas', fmtNum(ocup), ''], ['Stock crítico', fmtNum(crit), crit ? 'crit' : ''], ['Capacidad total', fmtNum(datos.cap) + ' ubic.', '']];
    $('b3d-kpis').innerHTML = k.map(([l, v, c], i) => `<div class="b3d-kpi ${c}" data-kpi="${i}"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('');
  }
  function lateral() {
    const L = datos.L, sel = (id, vals, act, todos) => { const el = $(id), cur = act; el.innerHTML = `<option value="">${todos}</option>` + vals.map(v => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(v)}</option>`).join(''); };
    sel('b3d-fs', Array.from({length: L.sectores}, (_, i) => letra(i)), est.filtros.sector, 'Todos');
    sel('b3d-fp', Array.from({length: L.pasillos}, (_, i) => String(i + 1)), est.filtros.pasillo, 'Todos');
    sel('b3d-fc', [...new Set(datos.items.map(i => i.categoria).filter(Boolean))].sort((a, b) => a.localeCompare(b)), est.filtros.categoria, 'Todas');
    const cuenta = {ok: 0, bajo: 0, critico: 0}; datos.ocupa.forEach(it => cuenta[semaforo(it)]++); cuenta.libre = datos.cap - datos.ocupa.size;
    $('b3d-sem').innerHTML = ['ok', 'bajo', 'critico', 'libre'].map(k => `<label class="b3d-chk"><input type="checkbox" data-ver="${k}"${est.filtros.ver[k] ? ' checked' : ''}><span class="b3d-dot" style="background:${hex(COLOR[k])}"></span>${ETIQ[k]} <small style="color:var(--muted)">(${cuenta[k]})</small></label>`).join('') +
      `<div class="b3d-chk"><span class="b3d-dot" style="background:${hex(COLOR.sel)}"></span>Seleccionado</div>`;
    const av = [];
    if (datos.sinUbicar.length) av.push(`<div style="margin-bottom:6px">📦 <b>${datos.sinUbicar.length}</b> SKU sin ubicación <button class="b3d-btn" data-act="ver-sin" style="padding:3px 8px">ver</button></div>`);
    if (datos.fuera.length) av.push(`<div style="margin-bottom:6px;color:#f59e0b">⚠️ <b>${datos.fuera.length}</b> SKU con ubicación fuera de la bodega ${editar() && !est.demo ? '<button class="b3d-btn" data-act="ajustar-fuera" style="padding:3px 8px">ampliar bodega</button>' : ''}</div>`);
    if (datos.duplicados.length) av.push(`<div style="margin-bottom:6px;color:#f59e0b">⚠️ <b>${datos.duplicados.length}</b> SKU comparten ubicación con otro</div>`);
    $('b3d-aviso').innerHTML = av.join('');
    $('b3d-acc').innerHTML = (editar() ? `<button class="b3d-btn pri" data-act="importar">📥 Importar Excel / CSV</button><button class="b3d-btn" data-act="plantilla">📄 Descargar plantilla CSV</button><button class="b3d-btn${est.cfgAbierta ? ' on' : ''}" data-act="config">⚙️ Dimensiones de la bodega</button>` : '') +
      `<button class="b3d-btn${est.demo ? ' on' : ''}" data-act="demo">🧪 ${est.demo ? 'Quitar demostración' : 'Cargar demostración (100 SKU)'}</button>`;
    const cfg = $('b3d-cfg'); cfg.hidden = !(est.cfgAbierta && editar());
    if (!cfg.hidden && !cfg.dataset.listo) {
      const c = (k, l, paso) => `<div><label>${l}</label><input type="number" id="b3d-c-${k}" step="${paso}" min="${LIM[k][0]}" max="${LIM[k][1]}"></div>`;
      cfg.dataset.listo = '1';
      cfg.innerHTML = `<h4>Dimensiones de la bodega</h4><div class="b3d-cfg">${c('sectores', 'Sectores', 1)}${c('pasillos', 'Pasillos por sector', 1)}${c('racks', 'Racks por pasillo', 1)}${c('niveles', 'Niveles', 1)}${c('posiciones', 'Posiciones por nivel', 1)}${c('rackAncho', 'Ancho rack (m)', 0.1)}${c('rackFondo', 'Fondo rack (m)', 0.1)}${c('nivelAlto', 'Alto nivel (m)', 0.1)}${c('pasilloAncho', 'Ancho pasillo (m)', 0.1)}</div>
        <div id="b3d-cfg-info" style="font-size:12px;color:var(--muted);margin:6px 0"></div><button class="b3d-btn pri" data-act="aplicar-cfg" style="width:100%">Aplicar dimensiones</button>`;
    }
    if (!cfg.hidden) { Object.keys(datos.L).forEach(k => { const i = $('b3d-c-' + k); if (i && document.activeElement !== i) i.value = datos.L[k]; }); $('b3d-cfg-info').textContent = `Capacidad: ${fmtNum(datos.cap)} ubicaciones (máximo ${MAX_UBICACIONES}).${est.demo ? ' En la demostración los cambios no se guardan.' : ''}`; }
  }
  function banner() {
    const b = $('b3d-banner'); b.hidden = !est.demo; if (!est.demo) return;
    const loc = est.reales.filter(i => i.key).length;
    b.innerHTML = `<span>🧪 <b>DATOS DE DEMOSTRACIÓN</b> — ${est.demoItems.length} productos ficticios. Nada de esto se guarda ni se envía al servidor.${est.reales.length ? ` Tu inventario real tiene ${est.reales.length} SKU (${loc} con ubicación).` : ''}</span><button class="b3d-btn pri" data-act="demo-off">Ver mi inventario real</button>`;
  }
  function barra() {
    $('b3d-bar').innerHTML = VISTAS.filter(([v]) => est.modo3d || v === 'plano').map(([v, l]) => `<button class="b3d-btn${est.vista === v ? ' on' : ''}" data-v="${v}">${l}</button>`).join('') +
      (est.modo3d ? '<button class="b3d-btn" data-act="reset" title="Volver a la vista inicial">⟲ Restablecer</button>' : '<span style="font-size:12px;color:var(--muted);align-self:center">Vista 3D no disponible en este equipo: se muestra el plano 2D.</span>');
  }
  function plano() {
    const L = datos.L; let h = '';
    for (let s = 0; s < L.sectores; s++) {
      h += `<div class="b3d-p-sec"><h5>Sector ${letra(s)}</h5>`;
      for (let p = 1; p <= L.pasillos; p++) {
        h += `<div class="b3d-p-fila"><span>Pasillo ${p}</span>`;
        for (let r = 1; r <= L.racks; r++) {
          h += `<div class="b3d-p-rack" style="grid-template-columns:repeat(${L.posiciones},17px)" title="Rack ${r}">`;
          for (let n = L.niveles; n >= 1; n--) for (let q = 1; q <= L.posiciones; q++) {
            const k = claveUbic(letra(s), p, r, n, q), it = datos.ocupa.get(k), sl = datos.porKey.get(k);
            const vis = it ? true : pasa(sl, null), c = it ? colorDe(sl, it) : (k === est.selKey ? COLOR.sel : (vis ? COLOR.libre : COLOR.dim));
            h += `<button class="b3d-c${k === est.selKey ? ' sel' : ''}" data-k="${k}" style="background:${hex(c)};${!it && !vis ? 'opacity:.25' : (!it ? 'opacity:.5' : '')}" title="${esc(k + (it ? ' · ' + it.sku + ' ' + it.desc : ' · disponible'))}"></button>`;
          }
          h += '</div>';
        }
        h += '</div>';
      }
      h += '</div>';
    }
    $('b3d-plano').innerHTML = h;
  }
  function escenaPintar() {
    if (escena) escena.pintar({slots: datos.slots, ocupa: datos.ocupa, colorOcc: colorDe, mostrarLibre: s => pasa(s, null), selKey: est.selKey});
  }
  function vacio() {
    const v = $('b3d-vacio'), sinNada = !est.demo && !datos.ocupa.size;
    v.hidden = !sinNada; if (sinNada) v.innerHTML = `<div><b>Tu bodega aún no tiene ubicaciones</b><p style="margin:6px 0 10px;color:#94a3b8">${editar() ? 'Importa tu inventario con sus ubicaciones (sector, pasillo, rack, nivel y posición) o mira cómo funciona con datos de demostración.' : 'Todavía no hay productos con ubicación.'}</p>${editar() ? '<button class="b3d-btn pri" data-act="importar">📥 Importar Excel / CSV</button> ' : ''}<button class="b3d-btn" data-act="demo">🧪 Cargar demostración</button></div>`;
  }
  function ficha() {
    const el = $('b3d-info'), L = datos.L;
    if (est.mover) { const it = datos.items.find(i => i.sku === est.mover); el.innerHTML = `<h4>Mover producto</h4><p style="margin:0 0 8px"><b>${esc(it ? it.desc : est.mover)}</b></p><p style="color:var(--muted);margin:0 0 10px">Haz clic en una ubicación <b>disponible</b> (gris) para dejarlo ahí.</p><button class="b3d-btn" data-act="cancelar-mover" style="width:100%">Cancelar</button>`; return; }
    const slot = est.selKey ? datos.porKey.get(est.selKey) : null, it = slot ? datos.ocupa.get(slot.key) : datos.items.find(i => i.sku === est.selSku);
    if (!slot && !it) { el.innerHTML = '<h4>Ficha</h4><p style="color:var(--muted);margin:0">Haz clic en una ubicación del mapa o busca un producto: la cámara irá hasta él.</p><p style="color:var(--muted);margin:10px 0 0;font-size:12px">Verde: stock adecuado · Amarillo: stock bajo · Rojo: crítico o sin stock · Gris: disponible · Azul: seleccionado.</p>'; return; }
    if (!it) {   // ubicación libre
      const sinU = datos.sinUbicar.slice(0, 300);
      el.innerHTML = `<h4>Ubicación disponible</h4><div style="font-size:18px;font-weight:800">${esc(slot.key)}</div><span class="b3d-chip" style="background:${hex(COLOR.libre)}">Disponible</span>
        <dl style="margin-top:10px"><dt>Sector</dt><dd>${slot.sector}</dd><dt>Pasillo</dt><dd>${slot.p}</dd><dt>Rack</dt><dd>${slot.r}</dd><dt>Nivel</dt><dd>${slot.n}</dd><dt>Posición</dt><dd>${slot.q}</dd></dl>
        ${editar() ? (sinU.length ? `<label>Asignar un producto sin ubicación</label><select id="b3d-asig">${sinU.map(i => `<option value="${esc(i.sku)}">${esc(i.sku)} · ${esc(i.desc)}</option>`).join('')}</select><button class="b3d-btn pri" data-act="asignar" style="width:100%;margin-top:8px">📍 Asignar aquí</button>` : '<p style="color:var(--muted);font-size:12px;margin-top:10px">No hay productos sin ubicación. Para llenar este espacio selecciona un producto y usa «Mover».</p>') : ''}`;
      return;
    }
    const sem = semaforo(it), pct = it.minimo > 0 ? Math.min(100, it.cantidad / (it.minimo * 2) * 100) : (it.cantidad > 0 ? 100 : 0);
    const dl = (k, v) => `<dt>${k}</dt><dd>${v === '' || v == null ? '—' : esc(v)}</dd>`;
    if (est.editando && editar()) {
      el.innerHTML = `<h4>Editar producto</h4><b>${esc(it.desc)}</b><div style="color:var(--muted);margin-bottom:6px">${esc(it.sku)}</div><label>Cantidad disponible</label><input type="number" id="b3d-e-cant" min="0" value="${it.cantidad}"><label>Stock mínimo</label><input type="number" id="b3d-e-min" min="0" value="${it.minimo}">
        <label>Estado</label><select id="b3d-e-est">${[...new Set([it.estado || 'Disponible', ...ESTADOS_PROD])].map(e => `<option${e === (it.estado || 'Disponible') ? ' selected' : ''}>${esc(e)}</option>`).join('')}</select><label>Categoría</label><input type="text" id="b3d-e-cat" value="${esc(it.categoria)}">
        <div class="b3d-acc" style="margin-top:10px"><button class="b3d-btn pri" data-act="guardar-edicion">💾 Guardar</button><button class="b3d-btn" data-act="cancelar-edicion">Cancelar</button></div>`; return;
    }
    el.innerHTML = `<h4>Producto</h4><div style="font-weight:800;font-size:15px">${esc(it.desc)}</div><div style="color:var(--muted);margin-bottom:6px">${esc(it.sku)}${it.demo ? ' · <b style="color:#f59e0b">DEMO</b>' : ''}</div>
      <span class="b3d-chip" style="background:${hex(COLOR[sem])}">${ETIQ[sem]}</span><div class="b3d-barra" style="margin-top:8px"><div style="width:${pct}%;background:${hex(COLOR[sem])}"></div></div>
      <dl>${dl('Ubicación', slot ? slot.key : 'Sin ubicación')}${slot ? dl('Sector', slot.sector) + dl('Pasillo', slot.p) + dl('Rack', slot.r) + dl('Nivel', slot.n) + dl('Posición', slot.q) : ''}${dl('Categoría', it.categoria)}${dl('Cantidad', it.cantidad + (it.unidad ? ' ' + it.unidad : ''))}${dl('Stock mínimo', it.minimo)}${dl('Fecha de ingreso', it.fecha)}${dl('Estado', it.estado)}</dl>
      ${editar() ? `<div class="b3d-acc" style="margin-top:12px"><button class="b3d-btn" data-act="editar">✏️ Editar cantidad / estado</button><button class="b3d-btn" data-act="mover">${slot ? '↔ Mover a otra ubicación' : '📍 Asignar ubicación'}</button>${slot ? '<button class="b3d-btn peligro" data-act="liberar">⭕ Liberar ubicación</button>' : ''}</div>` : ''}`;
  }
  function actualizar() {
    banner(); kpis(); lateral(); barra(); vacio(); ficha();
    if (est.vista === 'plano' || !est.modo3d) plano(); else escenaPintar();
  }

  // ---------- acciones
  function vista(v) {
    est.vista = v; const esPlano = v === 'plano' || !escena;
    $('b3d-plano').hidden = !esPlano; if (escena) escena.canvas.style.visibility = esPlano ? 'hidden' : 'visible';
    $('b3d-pad').classList.toggle('on', v === 'fp'); $('b3d-ayuda').textContent = AYUDA[v] || '';
    if (escena) { if (esPlano) escena.detener(); else { escena.iniciar(); escena.vista(v); escenaPintar(); } }
    barra(); if (esPlano) plano();
  }
  function seleccionarSlot(key, camara) {
    est.selKey = key; est.selSku = ''; est.editando = false; const s = datos.porKey.get(key);
    ficha(); if (est.vista === 'plano' || !escena) plano(); else { escenaPintar(); if (camara && s) escena.enfocar(s); }
    if (est.vista === 'fp' && camara) { est.vista = 'libre'; barra(); $('b3d-pad').classList.remove('on'); }
  }
  function seleccionarItem(it) {
    $('b3d-res').hidden = true;
    if (it.key && datos.porKey.has(it.key)) seleccionarSlot(it.key, true);
    else { est.selKey = ''; est.selSku = it.sku; est.editando = false; ficha(); if (est.vista === 'plano' || !escena) plano(); else escenaPintar(); }
  }
  async function guardarItem(it, cambios, msg) {
    const n = Object.assign({}, it, cambios); n.key = (n.sector && n.p && n.r && n.n && n.q) ? claveUbic(n.sector, n.p, n.r, n.n, n.q) : '';
    if (est.demo) { const i = est.demoItems.findIndex(x => x.sku === it.sku); if (i >= 0) est.demoItems[i] = n; recalcular(); return true; }
    const r = await A.guardarItems([{id_material: n.sku, nombre: n.desc, categoria: n.categoria, stock: n.cantidad, minimo: n.minimo, sector: n.sector, pasillo: n.p || '', rack: n.r || '', nivel: n.n || '', posicion: n.q || '', fecha_ingreso: n.fecha, estado: n.estado, unidad: n.unidad, costo_referencial: n.costo}]);
    est.reales = (A.items() || []).map(canonizar).filter(i => i.sku); recalcular();
    A.toast(r && r.enviado ? (msg || '✅ Guardado') : '💾 Guardado en este equipo; se enviará solo al volver la conexión', r && r.enviado ? 'ok' : 'err'); return true;
  }
  async function moverA(key) {
    const it = datos.items.find(i => i.sku === est.mover), s = datos.porKey.get(key); est.mover = '';
    if (it && s) { await guardarItem(it, {sector: s.sector, p: s.p, r: s.r, n: s.n, q: s.q}, '✅ Producto movido a ' + key); est.selKey = key; est.selSku = ''; }
    actualizar();
    if (escena && s) escena.enfocar(s);
  }
  function manejarPick(slot) {
    if (est.mover) { if (!slot) return; if (datos.ocupa.has(slot.key)) { A.toast('⚠️ Esa ubicación ya está ocupada', 'err'); return; } moverA(slot.key); return; }
    if (!slot) { est.selKey = est.selSku = ''; ficha(); escenaPintar(); return; }
    seleccionarSlot(slot.key, false);
  }
  function buscar() {
    const q = est.filtros.q.trim(), res = $('b3d-res');
    if (!q) { res.hidden = true; return; }
    const lista = datos.items.filter(i => coincide(i, q)).slice(0, 14);
    res.hidden = false;
    res.innerHTML = lista.length ? lista.map(i => `<button data-sku="${esc(i.sku)}"><b>${esc(i.sku)}</b> · ${esc(i.desc)}<small>${i.key && datos.porKey.has(i.key) ? esc(i.key) : 'sin ubicación'} · ${i.cantidad} ${esc(i.unidad || 'un.')}</small></button>`).join('') : '<div style="padding:8px;color:var(--muted)">Sin resultados</div>';
    actualizarFiltros();
  }
  function actualizarFiltros() { if (est.vista === 'plano' || !escena) plano(); else escenaPintar(); }

  // ---------- importación
  async function abrirImportacion(file) {
    let matriz; try { matriz = await leerMatriz(file, A); } catch (e) { A.toast('⚠️ ' + e.message, 'err'); return; }
    const Lr = normalizarLayout(A.layout()), {filas, faltantes} = validarFilas(matriz, Lr);
    if (!filas.length) { A.toast('⚠️ No encontré las columnas SKU y Descripción en el archivo. Descarga la plantilla para ver el formato.', 'err'); return; }
    const ok = filas.filter(f => f.estadoFila === 'ok').length, av = filas.filter(f => f.estadoFila === 'aviso').length, er = filas.filter(f => f.estadoFila === 'error').length;
    const fueraN = filas.filter(f => f.avisos.some(a => a.includes('fuera'))).length, validas = filas.filter(f => f.estadoFila !== 'error');
    const m = document.createElement('div'); m.className = 'b3d-modal'; m.id = 'b3d-modal';
    m.innerHTML = `<div><h3 style="margin:0 0 8px">Vista previa de la importación</h3><p style="font-size:13px;color:var(--muted);margin:0 0 10px">${esc(file.name)} · ${filas.length} filas. Solo agrega o actualiza productos: no borra nada.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px"><span class="b3d-chip" style="background:#22c55e">${ok} correctas</span><span class="b3d-chip" style="background:#facc15">${av} con aviso</span><span class="b3d-chip" style="background:#ef4444">${er} con error (no se importan)</span></div>
      ${faltantes.length ? `<p style="color:#f59e0b;font-size:12px">No encontré la columna: ${esc(faltantes.join(', '))}.</p>` : ''}
      ${fueraN ? `<label class="b3d-chk"><input type="checkbox" id="b3d-ajustar" checked> Ampliar las dimensiones de la bodega para que quepan las ${fueraN} ubicaciones fuera de rango</label>` : ''}
      <div style="max-height:34vh;overflow:auto;margin:8px 0"><table class="b3d-tbl"><thead><tr><th>#</th><th>SKU</th><th>Descripción</th><th>Cant.</th><th>Ubicación</th><th>Observación</th></tr></thead><tbody>${filas.slice(0, 80).map(f => `<tr class="${f.estadoFila}"><td>${f.linea}</td><td>${esc(f.sku)}</td><td>${esc(f.desc)}</td><td>${isFinite(f.cantidad) ? f.cantidad : ''}</td><td>${esc(f.key)}</td><td>${esc(f.errores.concat(f.avisos).join('; '))}</td></tr>`).join('')}</tbody></table>${filas.length > 80 ? `<p style="font-size:12px;color:var(--muted)">Se muestran las primeras 80 filas.</p>` : ''}</div>
      <div style="display:flex;gap:8px;justify-content:flex-end"><button class="b3d-btn" id="b3d-m-cancel">Cancelar</button><button class="b3d-btn pri" id="b3d-m-ok"${validas.length ? '' : ' disabled'}>Importar ${validas.length} productos</button></div></div>`;
    document.body.appendChild(m);
    m.querySelector('#b3d-m-cancel').onclick = () => m.remove();
    m.querySelector('#b3d-m-ok').onclick = async () => {
      const btn = m.querySelector('#b3d-m-ok'); btn.disabled = true; btn.textContent = 'Importando…';
      try {
        if (est.demo) { est.demo = false; est.demoItems = []; }
        if (m.querySelector('#b3d-ajustar')?.checked) {
          const nl = normalizarLayout(layoutNecesario(filas, Lr)); if (capacidad(nl) > MAX_UBICACIONES) A.toast('⚠️ Las ubicaciones del archivo superan el máximo de ' + MAX_UBICACIONES, 'err'); else await A.guardarLayout(nl);
        }
        const r = await A.guardarItems(validas.map(filaAItem));
        A.toast(r && r.enviado ? `✅ Importados ${validas.length} productos` : `💾 ${validas.length} productos guardados en este equipo; se enviarán solos`, r && r.enviado ? 'ok' : 'err');
      } catch (e) { A.toast('⚠️ No se pudo importar: ' + e.message, 'err'); }
      m.remove(); est.selKey = est.selSku = ''; refrescar();
    };
  }
  function descargarPlantilla() {
    const url = URL.createObjectURL(new Blob(['\uFEFF' + PLANTILLA_CSV], {type: 'text/csv;charset=utf-8'})), a = document.createElement('a');
    a.href = url; a.download = 'plantilla_inventario_bodega.csv'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  async function aplicarDimensiones(nuevo) {
    const nl = normalizarLayout(nuevo);
    if (capacidad(nl) > MAX_UBICACIONES) { A.toast(`⚠️ Son ${capacidad(nl)} ubicaciones; el máximo es ${MAX_UBICACIONES}`, 'err'); return; }
    if (est.demo) { est.demoLayout = nl; est.demoItems = generarDemo(nl); est.selKey = est.selSku = ''; }
    else { const r = await A.guardarLayout(nl); A.toast(r && r.enviado ? '✅ Dimensiones guardadas' : '💾 Guardadas en este equipo; se enviarán solas', r && r.enviado ? 'ok' : 'err'); }
    recalcular(); if (escena) { escena.construir(datos.L); escena.vista(est.vista === 'plano' ? 'libre' : est.vista, true); } actualizar();
  }

  // ---------- eventos
  host.addEventListener('click', async e => {
    const t = e.target.closest('[data-act],[data-v],[data-k],[data-sku]'); if (!t || !host.contains(t)) return;
    if (t.dataset.v) { vista(t.dataset.v); return; }
    if (t.dataset.k) { manejarPick(datos.porKey.get(t.dataset.k)); return; }
    if (t.dataset.sku && !t.dataset.act) { const it = datos.items.find(i => i.sku === t.dataset.sku); if (it) seleccionarItem(it); return; }
    const sel = est.selKey ? datos.ocupa.get(est.selKey) : datos.items.find(i => i.sku === est.selSku);
    switch (t.dataset.act) {
      case 'limpiar': est.filtros = {q: '', sector: '', pasillo: '', categoria: '', ver: {ok: true, bajo: true, critico: true, libre: true}}; $('b3d-q').value = ''; $('b3d-res').hidden = true; actualizar(); break;
      case 'ver-sin': { const l = datos.sinUbicar.slice(0, 50), r = $('b3d-res'); r.hidden = false; r.innerHTML = l.map(i => `<button data-sku="${esc(i.sku)}"><b>${esc(i.sku)}</b> · ${esc(i.desc)}<small>sin ubicación · ${i.cantidad} ${esc(i.unidad || 'un.')}</small></button>`).join(''); break; }
      case 'importar': $('b3d-file').click(); break;
      case 'plantilla': descargarPlantilla(); break;
      case 'config': est.cfgAbierta = !est.cfgAbierta; lateral(); break;
      case 'aplicar-cfg': { const v = {}; Object.keys(LIM).forEach(k => { const i = $('b3d-c-' + k); v[k] = i ? i.value : datos.L[k]; }); await aplicarDimensiones(Object.assign({}, datos.L, v)); break; }
      case 'ajustar-fuera': { const nl = layoutNecesario(datos.fuera.map(i => ({key: i.key, sector: i.sector, p: i.p, r: i.r, n: i.n, q: i.q, errores: []})), datos.L); await aplicarDimensiones(nl); break; }
      case 'demo': activarDemo(!est.demo); break;
      case 'demo-off': activarDemo(false); break;
      case 'reset': if (escena) escena.vista(est.vista === 'plano' ? 'libre' : est.vista); break;
      case 'editar': est.editando = true; ficha(); break;
      case 'cancelar-edicion': est.editando = false; ficha(); break;
      case 'guardar-edicion': if (sel) { est.editando = false; await guardarItem(sel, {cantidad: Math.max(0, +$('b3d-e-cant').value || 0), minimo: Math.max(0, +$('b3d-e-min').value || 0), estado: $('b3d-e-est').value, categoria: $('b3d-e-cat').value.trim()}); actualizar(); } break;
      case 'mover': if (sel) { est.mover = sel.sku; ficha(); } break;
      case 'cancelar-mover': est.mover = ''; ficha(); break;
      case 'liberar': if (sel && confirm('¿Liberar la ubicación de ' + sel.desc + '? El producto sigue existiendo, queda "sin ubicación".')) { est.selKey = ''; est.selSku = sel.sku; await guardarItem(sel, {sector: '', p: 0, r: 0, n: 0, q: 0}); actualizar(); } break;
      case 'asignar': { const sku = $('b3d-asig') && $('b3d-asig').value, it = datos.items.find(i => i.sku === sku), s = est.selKey && datos.porKey.get(est.selKey); if (it && s) { await guardarItem(it, {sector: s.sector, p: s.p, r: s.r, n: s.n, q: s.q}, '✅ Producto ubicado en ' + s.key); actualizar(); } break; }
    }
  });
  host.addEventListener('input', e => {
    if (e.target.id === 'b3d-q') { est.filtros.q = e.target.value; buscar(); }
  });
  host.addEventListener('keydown', e => {
    if (e.target.id === 'b3d-q' && e.key === 'Enter') { const it = datos.items.find(i => coincide(i, est.filtros.q)); if (it) seleccionarItem(it); }
    if (e.key === 'Escape' && est.mover) { est.mover = ''; ficha(); }
  });
  host.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'b3d-fs') est.filtros.sector = t.value; else if (t.id === 'b3d-fp') est.filtros.pasillo = t.value; else if (t.id === 'b3d-fc') est.filtros.categoria = t.value;
    else if (t.dataset && t.dataset.ver) est.filtros.ver[t.dataset.ver] = t.checked;
    else if (t.id === 'b3d-file') { const f = t.files && t.files[0]; t.value = ''; if (f) abrirImportacion(f); return; }
    else return;
    actualizarFiltros();
  });
  host.querySelectorAll('#b3d-pad [data-p]').forEach(b => {
    const k = b.dataset.p, on = e => { e.preventDefault(); if (escena) { escena.pad.add(k); } }, off = () => { if (escena) escena.pad.delete(k); };
    b.addEventListener('pointerdown', on); ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => b.addEventListener(ev, off));
  });

  // ---------- 3D (Three.js se carga aquí, la primera vez)
  if (hayWebGL()) {
    try {
      const {T, OC} = await cargarThree();
      escena = new Escena(T, OC, $('b3d-view'), {
        onPick: manejarPick,
        onHover: (s, x, y) => { const tip = $('b3d-tip'); if (!s) { tip.style.display = 'none'; return; } const it = datos.ocupa.get(s.key);
          tip.innerHTML = `<b>${esc(s.key)}</b><br>${it ? esc(it.sku + ' · ' + it.desc) + `<br><span style="color:#94a3b8">${it.cantidad} / mín. ${it.minimo}</span>` : 'Disponible'}`;
          tip.style.left = Math.min(x + 14, $('b3d-view').clientWidth - 250) + 'px'; tip.style.top = (y + 14) + 'px'; tip.style.display = 'block'; }
      });
      est.modo3d = true;
    } catch (e) { console.warn('Mapa 3D: no se pudo cargar Three.js, se usa el plano 2D', e); escena = null; est.vista = 'plano'; }
  } else est.vista = 'plano';
  refrescar();
  if (escena) { escena.construir(datos.L); escena.vista(est.vista, true); }
  vista(est.vista);

  return {
    mostrar() {
      est.visible = true; refrescar();
      if (escena) {
        escena.ajustar();
        if (!est.ajustado && host.clientWidth) { est.ajustado = true; escena.vista(est.vista === 'plano' ? 'libre' : est.vista, true); }   // encuadra con el tamaño real, ya visible
        if (est.vista !== 'plano') escena.iniciar();
        setTimeout(() => escena && escena.ajustar(), 60);
      }
    },
    // Para pruebas: posición en pantalla (px, relativa a la ventana) del centro de una ubicación.
    puntoPantalla(key) { const s = datos.porKey.get(key); return escena && s ? escena.pantalla(s) : null; },
    ocultar() { est.visible = false; if (escena) escena.detener(); },
    refrescar() { if (est.visible) refrescar(); },
    depurar() { return {estado: {demo: est.demo, vista: est.vista, selKey: est.selKey, modo3d: est.modo3d, mover: est.mover}, datos: {cap: datos.cap, ocupadas: datos.ocupa.size, items: datos.items.length, sinUbicar: datos.sinUbicar.length, fuera: datos.fuera.length}, escena: escena ? escena.depurar() : null}; },
    destruir() { if (escena) escena.destruir(); host.innerHTML = ''; }
  };
}
