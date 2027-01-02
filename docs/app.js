// App de comprobantes Nayes (sin librerías). Rutas:
// #/            Resumen del día
// #/cuentas     Lista de cuentas
// #/c/<id>      Comprobantes de una cuenta (o "revisar")
// #/todos       Buscar en todos
// #/v/<hash>    Detalle de un comprobante

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const $badge = document.getElementById('badge');
const $toast = document.getElementById('toast');

const st = { periodo: 'hoy', cuentas: [], timer: null, yo: null };
const PERIODOS = { hoy: 'Hoy', ayer: 'Ayer', semana: 'Semana', mes: 'Este mes', '30d': 'Último mes', todo: 'Todo' };
// Abierta desde el link (GitHub): los datos vienen de la nube. Abierta en la compu: del programa.
const NUBE = location.hostname.endsWith('.github.io') || new URLSearchParams(location.search).has('nube');
const VACIO = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
// Foto o PDF de un comprobante: en la compu es una dirección; en la nube se baja y se pone después
const srcArch = (hash) => (NUBE ? `src="${VACIO}" data-arch="${hash}"` : `src="api/archivo?h=${hash}"`);
const blobArch = async (hash) => (NUBE ? window.nubeArchivo(hash) : (await fetch('api/archivo?h=' + hash, { credentials: 'same-origin' })).blob());
function hidratarArchivos() {
  if (!NUBE) return;
  document.querySelectorAll('[data-arch],[data-boleta]').forEach(async (el) => {
    const h = el.dataset.arch || el.dataset.boleta;
    const esBoleta = Boolean(el.dataset.boleta);
    el.removeAttribute('data-arch');
    el.removeAttribute('data-boleta');
    try {
      const url = URL.createObjectURL(await (esBoleta ? window.nubeBoleta(h) : blobArch(h)));
      if (el.tagName === 'A') el.href = url;
      else el.src = url;
    } catch {
      if (el.tagName === 'IMG') el.replaceWith(Object.assign(document.createElement('span'), { textContent: 'SIN FOTO' }));
    }
  });
}
if (NUBE) new MutationObserver(hidratarArchivos).observe(document.getElementById('app'), { childList: true, subtree: true });
const postJson = (url, body) => api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plata = (n, moneda) =>
  n == null ? 'Sin monto' : (moneda === 'USD' ? 'US$ ' : '$ ') + Number(n).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
// Ocultar los totales (para que no se vea cuánto entró, por ejemplo delante de clientes). Queda guardado en el celu.
let ocultarTotales = (() => {
  try {
    return localStorage.getItem('ocultar-totales') === '1';
  } catch {
    return false;
  }
})();
const totalVisible = (n, moneda) => (ocultarTotales ? '$ ••••••' : plata(n, moneda));
const OJO = (oculto) =>
  oculto
    ? '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9M6.6 6.6C3.9 8.4 2 12 2 12s4 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>'
    : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
function alternarTotales() {
  ocultarTotales = !ocultarTotales;
  try {
    localStorage.setItem('ocultar-totales', ocultarTotales ? '1' : '0');
  } catch {
    /* sin guardar */
  }
}
const hora = (ts) => new Date(ts).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
const fechaCorta = (ts) => {
  const d = new Date(ts);
  const hoy = new Date();
  if (d.toDateString() === hoy.toDateString()) return 'Hoy ' + hora(ts);
  return d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' }) + ' ' + hora(ts);
};
const iniciales = (n) => n.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ ]/g, ' ').split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const ICON = {
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7"/><path d="M12 3v12M7 8l5-5 5 5"/></svg>',
  down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5"/><path d="M5 20h14"/></svg>',
  trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
};

function toast(msg) {
  $toast.textContent = msg;
  $toast.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => ($toast.hidden = true), 2600);
}

// ---------- Sin internet: se muestra lo último guardado, con un aviso arriba ----------
let sinRedDesde = 0;
function avisoSinRed(ts) {
  let el = document.getElementById('sin-red');
  if (!ts) {
    sinRedDesde = 0;
    el?.remove();
    document.body.classList.remove('con-sin-red');
    return;
  }
  sinRedDesde = sinRedDesde ? Math.min(sinRedDesde, ts) : ts;
  if (!el) {
    el = document.createElement('div');
    el.id = 'sin-red';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
    document.body.classList.add('con-sin-red');
  }
  const d = new Date(sinRedDesde);
  const hoy = new Date().toDateString() === d.toDateString();
  const cuando = (hoy ? '' : d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' }) + ' ') + d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  el.textContent = `Sin internet · mostrando lo guardado (${cuando}). Se actualiza sola cuando vuelva la señal.`;
}
window.addEventListener('online', () => {
  avisoSinRed(0);
  router();
});

async function api(url, opts) {
  if (NUBE) return window.nubeApi(url, opts);
  let r;
  try {
    r = await fetch(url.replace(/^\/api\//, 'api/'), { credentials: 'same-origin', ...opts });
  } catch (e) {
    if (!navigator.onLine || e instanceof TypeError) throw new Error(opts?.method && opts.method !== 'GET' ? 'Sin internet: probá de nuevo cuando vuelva la señal' : 'Sin internet, y esta pantalla todavía no estaba guardada');
    throw e;
  }
  if (!opts?.method || opts.method === 'GET') {
    const sr = Number(r.headers.get('x-sin-red'));
    if (sr) avisoSinRed(sr);
    else if (sinRedDesde) avisoSinRed(0);
  }
  if (r.status === 401) throw Object.assign(new Error('login'), { login: true });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Error ' + r.status);
  return r.json();
}

// ---------- Fecha específica (un día, o desde–hasta) ----------
const esFecha = (p) => /^\d{4}-\d{2}-\d{2}(_\d{4}-\d{2}-\d{2})?$/.test(p || '');
const diaCorto = (d) => new Date(d + 'T12:00:00').toLocaleDateString('es-AR', { day: 'numeric', month: 'short' }).replace('.', '');
const etiquetaFecha = (p) => {
  const [a, b] = p.split('_');
  return b ? `${diaCorto(a)} – ${diaCorto(b)}` : diaCorto(a);
};
const chipFecha = (cls, actual) =>
  `<button ${cls ? `class="${cls}"` : ''} data-fecha aria-pressed="${esFecha(actual)}">📅 ${esFecha(actual) ? etiquetaFecha(actual) : 'Fecha'}</button>`;
// Abre el calendario; devuelve el período elegido ("2026-12-03" o "2026-12-01_2026-12-15"), '' para quitar, o null si cancela
function elegirFecha(actual) {
  return new Promise((listo) => {
    const [a, b] = esFecha(actual) ? actual.split('_') : [new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10), ''];
    const hoy = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
    const fondo = document.createElement('div');
    fondo.className = 'hoja-fondo';
    fondo.innerHTML = `<div class="hoja" role="dialog" aria-label="Elegir fecha">
      <h2>Elegir fecha</h2>
      <label>Día<input type="date" id="f-desde" value="${a}" max="${hoy}"></label>
      <label>Hasta <small>(opcional, para ver varios días)</small><input type="date" id="f-hasta" value="${b || ''}" max="${hoy}"></label>
      <div class="hoja-acts">
        ${esFecha(actual) ? '<button class="btn" id="f-quitar">Quitar fecha</button>' : '<button class="btn" id="f-cancelar">Cancelar</button>'}
        <button class="btn pri" id="f-ver">Ver</button>
      </div></div>`;
    document.body.appendChild(fondo);
    const cerrar = (v) => {
      fondo.remove();
      listo(v);
    };
    fondo.addEventListener('click', (e) => e.target === fondo && cerrar(null));
    fondo.querySelector('#f-cancelar')?.addEventListener('click', () => cerrar(null));
    fondo.querySelector('#f-quitar')?.addEventListener('click', () => cerrar(''));
    fondo.querySelector('#f-ver').addEventListener('click', () => {
      let d = fondo.querySelector('#f-desde').value;
      let h = fondo.querySelector('#f-hasta').value;
      if (!d && h) [d, h] = [h, ''];
      if (!d) return toast('Elegí un día');
      if (h && h < d) [d, h] = [h, d];
      cerrar(h && h !== d ? `${d}_${h}` : d);
    });
  });
}
function engancharFecha(actual, alElegir) {
  $app.querySelectorAll('[data-fecha]').forEach((b) =>
    b.addEventListener('click', async () => {
      const v = await elegirFecha(actual());
      if (v !== null) alElegir(v);
    })
  );
}

function marcarTab(tab) {
  $nav.hidden = false;
  for (const a of $nav.querySelectorAll('a')) {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

function auto(fn) {
  clearInterval(st.timer);
  st.timer = setInterval(() => document.visibilityState === 'visible' && fn(true), 30000);
}

// ---------- Facturas (pedidos de factura que detecta el programa Facturas) ----------
const srcBoleta = (f) => (!f.boleta && !f.tiene_boleta ? '' : NUBE ? `src="${VACIO}" data-boleta="${esc(f.id)}"` : `src="api/facturas/boleta?f=${encodeURIComponent(f.boleta)}"`);
const montoF = (m) => {
  const t = String(m ?? '').trim();
  return !t ? 'Sin total' : t.startsWith('$') ? t : '$ ' + t;
};
const fechaF = (iso) => (iso ? new Date(iso).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
async function copiar(texto, que) {
  try {
    await navigator.clipboard.writeText(texto);
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: texto });
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(que + ' copiado');
}
function cuitOk(c) {
  const d = String(c || '').replace(/\D/g, '');
  if (!d) return true;
  if (d.length !== 11) return false;
  const s = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((t, x, i) => t + x * Number(d[i]), 0);
  let v = 11 - (s % 11);
  if (v === 11) v = 0;
  return v !== 10 && v === Number(d[10]);
}
function tarjetaFactura(f) {
  const foto = srcBoleta(f) ? `<img ${srcBoleta(f)} alt="" loading="lazy">` : '<span>SIN FOTO</span>';
  const cuitNum = String(f.cuit || '').replace(/\D/g, '');
  return `<article class="card${f.dudoso && f.estado === 'pendiente' ? ' rev' : ''}">
    <a class="thumb" href="#/f/${encodeURIComponent(f.id)}">${foto}</a>
    <div class="info">
      <div class="r1"><span class="tag${f.estado === 'pendiente' ? ' rev' : ''}">${f.estado === 'pendiente' ? 'Pendiente' : 'Facturada'}</span><span class="t">${esc(fechaF(f.creado_en))}</span></div>
      <div class="m num">${esc(montoF(f.monto))}</div>
      <div class="p">${esc(f.cliente || f.contacto || 'Cliente sin nombre')}</div>
      <div class="p">${f.cuit ? `CUIT ${esc(f.cuit)}${cuitOk(f.cuit) ? '' : ' <b style="color:#b3261e">⚠️ CUIT inválido</b>'}` : 'No pasó CUIT'}${f.condicion_iva && f.condicion_iva !== 'No especificado' ? ' · ' + esc(f.condicion_iva) : ''}</div>
      ${f.dudoso && f.estado === 'pendiente' ? `<div class="why">${/^El CUIT/.test(f.motivo_duda || '') ? '' : 'No es seguro que pida factura. '}${esc(f.motivo_duda || '')}</div>` : ''}
      <div class="acts">
        ${f.estado === 'pendiente' ? `<button class="btn pri" data-fest="facturada" data-fid="${esc(f.id)}">✓ Facturada</button>` : `<button class="btn" data-fest="pendiente" data-fid="${esc(f.id)}">Volver a pendientes</button>`}
        ${cuitNum ? `<button class="btn" data-copiar="${esc(cuitNum)}" data-que="CUIT">Copiar CUIT</button>` : ''}
        <button class="btn peligro" data-fborrar="${esc(f.id)}" aria-label="Descartar">${ICON.trash}</button>
      </div>
    </div>
  </article>`;
}
function engancharFacturas(alCambiar) {
  $app.querySelectorAll('[data-copiar]').forEach((b) => b.addEventListener('click', () => copiar(b.dataset.copiar, b.dataset.que)));
  $app.querySelectorAll('[data-fest]').forEach((b) =>
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        await postJson('/api/facturas/estado', { id: b.dataset.fid, estado: b.dataset.fest });
        toast(b.dataset.fest === 'facturada' ? 'Marcada como facturada' : 'Volvió a pendientes');
        alCambiar();
      } catch (e) {
        toast(e.message);
        b.disabled = false;
      }
    })
  );
  $app.querySelectorAll('[data-fborrar]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('¿Descartar este pedido de factura?')) return;
      try {
        await postJson('/api/facturas/borrar', { id: b.dataset.fborrar });
        toast('Descartado');
        alCambiar();
      } catch (e) {
        toast(e.message);
      }
    })
  );
}
async function vistaFacturas(estado, silencioso) {
  marcarTab('facturas');
  if (!st.yo?.modulos?.facturas) return vistaPro();
  const r = await api('/api/facturas');
  const todos = r.items || [];
  const pend = todos.filter((f) => f.estado === 'pendiente');
  const hechas = todos.filter((f) => f.estado === 'facturada');
  const bf = document.getElementById('badge-f');
  if (bf) {
    bf.hidden = !pend.length;
    bf.textContent = pend.length;
  }
  const q = (st.qFact || '').toLowerCase().trim();
  const qNum = q.replace(/\D/g, '');
  const lista = (estado === 'pendiente' ? pend : hechas).filter((f) => {
    if (!q) return true;
    const t = [f.cliente, f.contacto, f.telefono, f.cuit, f.detalle, f.monto].join(' ').toLowerCase();
    return t.includes(q) || (qNum.length >= 3 && t.replace(/\D/g, '').includes(qNum));
  });
  if (silencioso && document.activeElement?.id === 'qf') return;
  $app.innerHTML = `<div class="top"><h1>Facturas</h1></div>
    <div style="padding:8px 16px 0"><button class="btn big" id="rev-fact" style="width:100%">🔎 Revisar lo que llegó este mes</button>
    <small style="display:block;margin-top:6px;opacity:.7">Busca pedidos de factura que se hayan escapado (mensajes y fotos de tickets). Tarda unos minutos y van apareciendo solos.</small></div>
    <div class="chips" role="group" aria-label="Estado">
      <a class="chip" href="#/facturas" aria-pressed="${estado === 'pendiente'}">Pendientes (${pend.length})</a>
      <a class="chip" href="#/facturas/hechas" aria-pressed="${estado === 'facturada'}">Facturadas (${hechas.length})</a></div>
    ${r.apagado ? '<div class="warn" style="margin:12px 16px">El programa Facturas está apagado en la compu. Abrilo desde su ícono para que lleguen pedidos nuevos.</div>' : ''}
    <div class="search"><input id="qf" type="search" placeholder="Buscar cliente, CUIT, teléfono…" value="${esc(st.qFact || '')}" aria-label="Buscar"></div>
    <div class="list">${lista.map(tarjetaFactura).join('') || `<p class="empty">${q ? 'No hay resultados.' : estado === 'pendiente' ? '✓ No hay facturas pendientes.' : 'Todavía no hay facturas hechas.'}</p>`}</div>`;
  const qf = document.getElementById('qf');
  qf.addEventListener('input', () => {
    st.qFact = qf.value;
    clearTimeout(st.qT);
    st.qT = setTimeout(async () => {
      await vistaFacturas(estado);
      const n = document.getElementById('qf');
      n.focus();
      n.setSelectionRange(n.value.length, n.value.length);
    }, 300);
  });
  document.getElementById('rev-fact').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    b.textContent = 'Revisando… (podés cerrar, sigue solo)';
    try {
      const r = await postJson('/api/facturas/revisar', {});
      b.textContent = r.enCurso ? 'Ya se está revisando…' : '✓ Revisando: los pedidos van a ir apareciendo';
    } catch (err) {
      b.disabled = false;
      b.textContent = '🔎 Revisar lo que llegó este mes';
      alert('No se pudo: ' + (err.message || err));
    }
  });
  engancharFacturas(() => vistaFacturas(estado));
  auto((s) => vistaFacturas(estado, s));
}
function vistaPro() {
  marcarTab('facturas');
  clearInterval(st.timer);
  $app.innerHTML = `<div class="plan-pro">
    <h1>Facturas no está activada</h1>
    <p style="color:var(--tx2);margin:0 0 18px">Esta sección todavía no está disponible en tu cuenta.</p>
    <a class="btn pri big" style="display:inline-flex;align-items:center;justify-content:center;gap:8px;text-decoration:none;width:100%;max-width:340px" href="https://wa.me/5491176527325?text=${encodeURIComponent('Hola! Quiero activar Facturas en la app de comprobantes.')}" target="_blank" rel="noopener">Para activarla, comunicate acá</a>
  </div>`;
}
async function vistaFactura(id) {
  marcarTab('facturas');
  if (!st.yo?.modulos?.facturas) return vistaPro();
  clearInterval(st.timer);
  const f = ((await api('/api/facturas')).items || []).find((x) => x.id === id);
  if (!f) {
    $app.innerHTML = `<div class="top"><a class="icon-btn" href="#/facturas" aria-label="Volver">${ICON.back}</a><h1>Factura</h1></div><p class="empty">Ya no existe.</p>`;
    return;
  }
  const cuitNum = String(f.cuit || '').replace(/\D/g, '');
  const fila = (k, v, copia) => (v ? `<div class="dato"><span>${k}</span><span>${esc(v)}${copia ? ` <button class="lnk" data-copiar="${esc(copia)}" data-que="${k}">Copiar</button>` : ''}</span></div>` : '');
  $app.innerHTML = `<div class="top"><a class="icon-btn" href="#/facturas${f.estado === 'facturada' ? '/hechas' : ''}" aria-label="Volver">${ICON.back}</a><h1>${esc(montoF(f.monto))}</h1></div>
    <div class="det"><div class="det-izq">
    ${f.dudoso && f.estado === 'pendiente' ? `<div class="warn" style="margin:12px 16px 0">${/^El CUIT/.test(f.motivo_duda || '') ? '' : 'No es seguro que pida factura. '}${esc(f.motivo_duda || '')}</div>` : ''}
    ${f.cuit && !cuitOk(f.cuit) ? `<div class="warn" style="margin:12px 16px 0">⚠️ El CUIT ${esc(f.cuit)} no es válido: algún número está mal. Corregilo antes de facturar.</div>` : ''}
    <div class="datos">
      ${fila('Cliente', f.cliente || f.contacto, f.cliente)}
      ${fila('CUIT / CUIL', f.cuit, cuitNum)}
      ${fila('Condición IVA', f.condicion_iva)}
      ${fila('Total', montoF(f.monto), String(f.monto || '').replace(/[^\d,.]/g, ''))}
      ${fila('Detalle', f.detalle)}
      ${fila('Teléfono', f.telefono, f.telefono)}
      ${fila('Recibido', fechaF(f.creado_en))}
      ${f.facturada_en ? fila('Facturada', f.detectada_en_chat ? 'Se vio en el chat que ya le mandaste la factura' : fechaF(f.facturada_en)) : ''}
    </div>
    <div class="bar-acts" style="padding:12px 16px">
      ${f.estado === 'pendiente' ? `<button class="btn pri big" data-fest="facturada" data-fid="${esc(f.id)}">✓ Marcar como facturada</button>` : `<button class="btn big" data-fest="pendiente" data-fid="${esc(f.id)}">Volver a pendientes</button>`}
      <button class="btn big" id="f-editar">✏️ Corregir datos</button>
      <button class="btn peligro big" id="f-noera">No era factura</button>
    </div>
    <form id="f-form" hidden style="padding:0 16px 16px;display:grid;gap:10px">
      <small style="opacity:.75">Lo que corrijas también le sirve a la app para aprender y no repetir el error.</small>
      <label>Cliente / razón social<input name="cliente" value="${esc(f.cliente || '')}" style="width:100%;font-size:16px;padding:8px"></label>
      <label>CUIT<input name="cuit" inputmode="numeric" value="${esc(f.cuit || '')}" style="width:100%;font-size:16px;padding:8px"></label>
      <label>Condición IVA<select name="condicion_iva" style="width:100%;font-size:16px;padding:8px">${['Responsable Inscripto', 'Monotributo', 'Consumidor Final', 'Exento', 'No especificado'].map((c) => `<option${c === (f.condicion_iva || 'No especificado') ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
      <label>Total<input name="monto" inputmode="decimal" value="${esc(f.monto || '')}" style="width:100%;font-size:16px;padding:8px"></label>
      <button class="btn pri big" type="submit">Guardar</button>
    </form>
    ${f.mensajes?.length ? `<details class="chats" style="margin:0 16px 16px"><summary>Ver mensajes del chat</summary><pre style="white-space:pre-wrap;font-size:13px">${esc(f.mensajes.join('\n'))}</pre></details>` : ''}
    </div>
    <div class="viewer">${srcBoleta(f) ? `<img ${srcBoleta(f)} alt="Boleta">` : '<p class="empty">Sin foto de la boleta.</p>'}</div></div>`;
  engancharFacturas(() => (location.hash = f.estado === 'pendiente' ? '#/facturas' : '#/facturas/hechas'));
  const form = document.getElementById('f-form');
  document.getElementById('f-editar').addEventListener('click', () => {
    form.hidden = !form.hidden;
    if (!form.hidden) form.querySelector('input').focus();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    if (d.cuit && !cuitOk(d.cuit) && !confirm('Ese CUIT no parece válido (el último número no cierra). ¿Guardarlo igual?')) return;
    const cambios = {};
    for (const k of ['cliente', 'cuit', 'condicion_iva', 'monto']) if (String(d[k] || '') !== String(f[k] || '')) cambios[k] = d[k];
    if (!Object.keys(cambios).length) return (form.hidden = true);
    try {
      await postJson('/api/facturas/editar', { id: f.id, cambios });
      toast('Guardado. La app lo tiene en cuenta para la próxima');
      setTimeout(() => vistaFactura(id), 600);
    } catch (err) {
      toast(err.message);
    }
  });
  document.getElementById('f-noera').addEventListener('click', async () => {
    if (!confirm('¿No era un pedido de factura? Se borra y la app aprende para no anotar algo así de nuevo.')) return;
    try {
      await postJson('/api/facturas/borrar', { id: f.id, noEra: true });
      toast('Listo, aprendido');
      location.hash = '#/facturas';
    } catch (err) {
      toast(err.message);
    }
  });
}

// ---------- Agregar a la pantalla de inicio (celu) ----------
let pedidoInstalar = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  pedidoInstalar = e;
  if ((location.hash || '#/') === '#/') vistaResumen(true).catch(() => {});
});
const yaInstalada = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const esCelu = () => matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
const esIphone = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
function cerroInstalar() {
  try {
    return localStorage.getItem('instalar-cerrado') === '1';
  } catch {
    return false;
  }
}
function bannerInstalar() {
  if (yaInstalada() || !esCelu() || cerroInstalar()) return '';
  const como = pedidoInstalar
    ? ''
    : esIphone()
      ? '<small>Tocá <b>Compartir</b> (el cuadrito con la flecha) y después <b>Agregar a inicio</b>.</small>'
      : '<small>Tocá <b>⋮</b> arriba a la derecha y después <b>Agregar a pantalla de inicio</b>.</small>';
  return `<div class="aviso-cta" id="instalar"><span><b>Agregá la app a tu inicio</b><br>${como || '<small>Así la abrís con un toque, como cualquier app.</small>'}</span>
    <span style="display:flex;flex-direction:column;gap:6px">${pedidoInstalar ? '<button class="btn pri" id="inst-si">Agregar</button>' : ''}<button class="btn" id="inst-no">Ahora no</button></span></div>`;
}
function engancharInstalar() {
  document.getElementById('inst-si')?.addEventListener('click', async () => {
    const p = pedidoInstalar;
    pedidoInstalar = null;
    if (!p) return;
    p.prompt();
    const r = await p.userChoice.catch(() => null);
    if (r && r.outcome === 'accepted') toast('¡Listo! Ya la tenés en tu pantalla de inicio');
    document.getElementById('instalar')?.remove();
  });
  document.getElementById('inst-no')?.addEventListener('click', () => {
    try {
      localStorage.setItem('instalar-cerrado', '1');
    } catch {
      /* sin guardar */
    }
    document.getElementById('instalar')?.remove();
  });
}

// ---------- Pantallas ----------

async function vistaResumen(silencioso) {
  marcarTab('resumen');
  if (!silencioso) $app.innerHTML = '<div class="skel" style="height:220px;margin:0;border-radius:0 0 28px 28px"></div><div class="skel"></div>';
  const r = await api('/api/resumen?periodo=' + st.periodo);
  $badge.hidden = !r.revisar;
  $badge.textContent = r.revisar;
  const max = Math.max(1, ...r.cuentas.map((c) => c.total));
  const fecha = new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
  const conectado = r.whatsapp === 'conectado';
  const seg = ['hoy', 'ayer', 'semana', 'mes', '30d']
    .map((p) => `<button data-p="${p}" aria-pressed="${p === st.periodo}">${PERIODOS[p]}</button>`)
    .join('') + chipFecha('', st.periodo);
  const visibles = r.cuentas.filter((c) => c.cant > 0);
  const bars = (visibles.length ? visibles : r.cuentas.slice(0, 5))
    .map(
      (c) => `<a class="bar" href="#/c/${encodeURIComponent(c.id)}">
        <div class="bar-row"><span>${esc(c.nombre)}<em>${c.cant}</em></span><span>${totalVisible(c.total)}</span></div>
        <div class="track"><div class="fill" style="width:${Math.round((c.total / max) * 100)}%"></div></div></a>`
    )
    .join('');
  const rev = r.revisar
    ? `<section class="warn" aria-label="Para revisar">
        <div class="warn-h"><span>Para revisar (${r.revisar})</span><a href="#/c/revisar">Ver todos</a></div>
        ${r.revisarLista
          .map(
            (i) => `<a class="warn-i" href="#/v/${i.hash}"><div style="min-width:0"><b>${totalVisible(i.monto, i.moneda)}</b>
              <small>${esc(i.motivo || 'No coincide con ninguna cuenta')}</small></div><span class="btn">Asignar</span></a>`
          )
          .join('')}
      </section>`
    : `<div class="ok-box">✓ Nada para revisar ${st.periodo === 'hoy' ? 'hoy' : st.periodo === 'ayer' ? 'de ayer' : esFecha(st.periodo) ? (st.periodo.includes('_') ? 'en esas fechas' : 'ese día') : 'en este período'}</div>`;
  $app.innerHTML = `
    <header class="hero">
      <div class="hero-top"><small>${esc(fecha[0].toUpperCase() + fecha.slice(1))}</small><div class="seg" role="group" aria-label="Período">${seg}</div></div>
      <span class="total-lbl">Total recibido <button class="ojo" id="ojo" aria-label="${ocultarTotales ? 'Mostrar' : 'Ocultar'} los totales">${OJO(ocultarTotales)}</button></span>
      <span class="total num">${totalVisible(r.total)}</span>
      <span class="sub">${r.cantidad} comprobantes · ${r.ordenados} ordenados · ${r.revisar} para revisar</span>
      <a class="pill" href="#/ajustes/whatsapp" style="text-decoration:none"><span class="dot ${conectado ? '' : 'off'}"></span>${r.whatsapp === 'compu apagada' ? 'Compu apagada' : 'WhatsApp ' + (conectado ? 'conectado' : esc(r.whatsapp))}</a>
    </header>
    ${r.actualizacion ? `<div class="aviso-cta"><span><b>Hay una actualización</b><br><small>${esc(r.actualizacion.novedad || 'Mejoras en el programa')}</small></span><button class="btn pri" id="actu">Actualizar</button></div>` : ''}
    ${bannerInstalar()}
    ${!r.cuentas.length ? `<a class="aviso-cta" href="#/ajustes/cuentas"><span>Cargá tus cuentas (alias, CBU, CUIT) para que los comprobantes se ordenen solos</span><span class="btn pri">Cargar</span></a>` : ''}
    ${!conectado && !['reconectando', 'compu apagada', 'sin conectar la compu'].includes(r.whatsapp) ? `<a class="aviso-cta" href="#/ajustes/whatsapp"><span>Vinculá tu WhatsApp Business para empezar a recibir comprobantes</span><span class="btn pri">Vincular</span></a>` : ''}
    <div class="res-cols"><section class="col-a">
    <div class="sec"><h2>Por cuenta</h2><span style="display:flex;gap:14px"><a href="#/cierre">Cierre del día</a><a href="#/cuentas">Ver todas</a></span></div>
    <div class="bars">${bars || '<p class="empty">Todavía no llegaron comprobantes.</p>'}</div></section>
    <section class="col-b">${rev}</section></div>`;
  $app.querySelectorAll('.seg button[data-p]').forEach((b) =>
    b.addEventListener('click', () => {
      st.periodo = b.dataset.p;
      vistaResumen();
    })
  );
  engancharFecha(() => st.periodo, (v) => {
    st.periodo = v || 'hoy';
    vistaResumen();
  });
  document.getElementById('ojo')?.addEventListener('click', () => {
    alternarTotales();
    vistaResumen(true);
  });
  engancharInstalar();
  document.getElementById('actu')?.addEventListener('click', async (e) => {
    const b = e.target;
    b.disabled = true;
    b.textContent = 'Actualizando…';
    try {
      await postJson('/api/actualizacion/instalar');
      toast('Actualizando… la app vuelve en unos segundos');
      setTimeout(() => location.reload(), NUBE ? 4000 : 25000);
    } catch (err) {
      toast(err.message);
      b.disabled = false;
      b.textContent = 'Actualizar';
    }
  });
  auto(vistaResumen);
}

async function vistaCuentas() {
  marcarTab('cuentas');
  const [r, ds] = await Promise.all([api('/api/resumen?periodo=' + st.periodo), NUBE ? null : api('/api/deudas').catch(() => null)]);
  const deudas = ds?.deudas || {};
  $app.innerHTML = `
    <div class="top"><h1>Cuentas</h1></div>
    <div class="chips" role="group" aria-label="Período">${['hoy', 'ayer', 'semana', 'mes', '30d']
      .map((p) => `<button class="chip" data-p="${p}" aria-pressed="${p === st.periodo}">${PERIODOS[p]}</button>`)
      .join('')}${chipFecha('chip', st.periodo)}</div>
    <div class="accs">
      <a class="acc" href="#/c/revisar" style="background:var(--warn-bg);border-color:var(--warn-bd)">
        <div class="ini" style="background:#FCE9CC;color:#6E4200">!</div>
        <div class="acc-b"><b>Desconocido / Revisar</b><small>No coinciden con ninguna cuenta</small></div>
        <div class="acc-r">${r.revisar}</div></a>
      ${r.mano == null ? '' : `<a class="acc" href="#/c/_mano"><div class="ini">✋</div>
        <div class="acc-b"><b>Asignados a mano</b><small>Los que les elegiste la cuenta vos</small></div>
        <div class="acc-r">${r.mano}</div></a>
      <a class="acc" href="#/c/_enviados"><div class="ini">📤</div>
        <div class="acc-b"><b>Enviados</b><small>Los que ya compartiste desde la app</small></div>
        <div class="acc-r">${r.enviados}</div></a>`}
      ${r.cuentas
        .map(
          (c) => `<a class="acc" href="#/c/${encodeURIComponent(c.id)}"><div class="ini">${esc(iniciales(c.nombre))}</div>
          <div class="acc-b"><b>${esc(c.nombre)}</b><small>${c.cant} comprobante${c.cant === 1 ? '' : 's'}${deudas[c.id] ? ` · <span class="${deudas[c.id].saldo > 0 ? 'txt-debe' : 'txt-ok'}">${textoSaldo(deudas[c.id].saldo)}</span>` : ''}</small></div>
          <div class="acc-r">${totalVisible(c.total)}</div></a>`
        )
        .join('')}
    </div>`;
  $app.querySelectorAll('.chip[data-p]').forEach((b) =>
    b.addEventListener('click', () => {
      st.periodo = b.dataset.p;
      vistaCuentas();
    })
  );
  engancharFecha(() => st.periodo, (v) => {
    st.periodo = v || 'hoy';
    vistaCuentas();
  });
  auto(vistaCuentas);
}

function tarjeta(i) {
  const esPdf = i.mime === 'application/pdf';
  const thumb = !i.tiene_archivo
    ? 'SIN<br>FOTO'
    : esPdf
      ? 'PDF'
      : `<img ${srcArch(i.hash)} alt="" loading="lazy">`;
  return `<article class="card ${i.revisar ? 'rev' : ''}">
    <a class="thumb" href="#/v/${i.hash}" aria-label="Ver comprobante">${thumb}</a>
    <div class="card-b">
      <div class="card-t"><span class="tag ${i.revisar ? 'rev' : ''}">${esc(i.revisar ? 'REVISAR' : i.cuenta)}</span><span>${fechaCorta(i.ts)}</span></div>
      <span class="monto num">${plata(i.monto, i.moneda)}</span>
      <span class="who">${esc(i.pagador || i.remitente || 'Pagador sin identificar')}</span>
      ${i.enviado || i.asignado_mano ? `<span class="marcas">${i.enviado ? `<span class="marca env">📤 Enviado ${fechaCorta(i.enviado)}</span>` : ''}${i.asignado_mano ? '<span class="marca mano">✋ Asignado a mano</span>' : ''}</span>` : ''}
      ${i.revisar ? `<span class="motivo">${esc(i.motivo || '')}</span>` : ''}
      ${i.duplicado ? `<span class="motivo">⚠️ Repetido: ese número de operación ya había llegado el ${esc(String(i.duplicado).replace('T', ' '))}</span>` : ''}
      ${i.aviso && /Comprobante del|posterior/.test(i.aviso) ? `<span class="motivo">⚠️ ${esc(i.aviso.split(' · ')[0])}</span>` : ''}
      <div class="acts">
        ${i.tiene_archivo ? `<button class="btn pri" data-share="${i.hash}">${ICON.share}Compartir</button>` : ''}
        <a class="btn" href="#/v/${i.hash}">${i.revisar ? 'Asignar' : 'Ver'}</a>
        <button class="btn peligro" data-borrar="${i.hash}" aria-label="Eliminar">${ICON.trash}</button>
      </div>
    </div></article>`;
}

function engancharCompartir(items, alBorrar) {
  $app.querySelectorAll('[data-share]').forEach((b) =>
    b.addEventListener('click', () => compartir(items.find((x) => x.hash === b.dataset.share)))
  );
  $app.querySelectorAll('[data-borrar]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('¿Eliminar este comprobante para siempre? Se borra de la compu y del celu.')) return;
      if (await borrar([b.dataset.borrar])) (alBorrar || router)();
    })
  );
}
async function borrar(hashes) {
  try {
    const r = await postJson('/api/borrar', { hashes });
    toast(r.borrados === 1 ? 'Eliminado' : `Eliminados: ${r.borrados}`);
    return true;
  } catch (e) {
    toast('No se pudo eliminar: ' + e.message);
    return false;
  }
}

async function vistaLista(cuentaId, silencioso) {
  const esRev = cuentaId === 'revisar';
  const esDesc = cuentaId === 'descartados';
  marcarTab(esRev || esDesc ? 'revisar' : 'cuentas');
  if (!st.cuentas.length) st.cuentas = (await api('/api/cuentas')).cuentas;
  const nombre = esRev ? 'Para revisar' : esDesc ? 'Descartadas' : cuentaId === '_mano' ? 'Asignados a mano' : cuentaId === '_enviados' ? 'Enviados' : st.cuentas.find((c) => c.id === cuentaId)?.nombre || 'Cuenta';
  const periodo = esRev || esDesc ? 'todo' : st.periodo;
  if (!silencioso) $app.innerHTML = `<div class="top"><a class="icon-btn" href="#/" aria-label="Volver">${ICON.back}</a><h1>${esc(nombre)}</h1></div><div class="skel"></div><div class="skel"></div>`;
  const esReal = !esRev && !esDesc && !cuentaId.startsWith('_') && !NUBE;
  const [{ items }, deuda] = await Promise.all([
    api(`/api/comprobantes?cuenta=${encodeURIComponent(cuentaId)}&periodo=${periodo}`),
    esReal ? api('/api/deuda?cuenta=' + encodeURIComponent(cuentaId)).catch(() => null) : null,
  ]);
  const total = items.reduce((s, i) => s + (i.monto || 0), 0);
  const cajaDeuda = !deuda
    ? ''
    : deuda.configurada
      ? `<a class="deuda-caja ${deuda.saldo > 0 ? 'debe' : 'ok'}" href="#/d/${encodeURIComponent(cuentaId)}"><span>📒 <b class="num">${textoSaldo(deuda.saldo)}</b></span><span>Ver cuenta ›</span></a>`
      : `<a class="deuda-caja nueva" href="#/d/${encodeURIComponent(cuentaId)}"><span>📒 Llevar la cuenta de cuánto le debés</span><span>›</span></a>`;
  if (sel.cuenta && sel.cuenta !== cuentaId) salirSeleccion();
  const puedeElegir = !esRev && !esDesc && items.some((i) => i.tiene_archivo);
  const eligiendo = puedeElegir && sel.cuenta === cuentaId;
  if (eligiendo) for (const h of [...sel.hashes]) if (!items.some((i) => i.hash === h)) sel.hashes.delete(h);
  $app.innerHTML = `
    <div class="top"><a class="icon-btn" href="#/" aria-label="Volver">${ICON.back}</a><h1>${esc(nombre)}</h1></div>
    ${esRev || esDesc ? '' : `<div class="chips" role="group" aria-label="Período">${['hoy', 'ayer', 'semana', 'mes', '30d', 'todo']
      .map((p) => `<button class="chip" data-p="${p}" aria-pressed="${p === st.periodo}">${PERIODOS[p]}</button>`)
      .join('')}${chipFecha('chip', st.periodo)}</div>`}
    ${sel.cuenta === cuentaId ? '' : cajaDeuda}
    <p class="resumen-lista" id="resumen-lista">${items.length} ${esDesc ? 'archivo' : 'comprobante'}${items.length === 1 ? '' : 's'}${esRev || esDesc ? '' : ' · ' + totalVisible(total)}</p>
    ${esDesc ? `<p class="resumen-lista">Fotos y archivos que no son comprobantes de pago (productos, tickets, remitos…). Si alguno sí era, abrilo y asignale la cuenta.</p>
      ${items.length ? `<div style="padding:10px 16px 0"><button class="btn peligro" id="borrar-todo">Eliminar todas (${items.length})</button></div>` : ''}` : ''}
    ${puedeElegir && !eligiendo ? `<div class="sel-barra"><button class="btn" id="sel-empezar">${ICON.share}Elegir varios para compartir</button></div>` : ''}
    ${eligiendo ? `<div class="sel-barra fija"><button class="btn" id="sel-todos">Todos</button><button class="btn pri" id="sel-compartir">${ICON.share}Compartir</button><button class="btn" id="sel-cancelar">Cancelar</button></div>` : ''}
    <div class="list">${(eligiendo ? items.filter((i) => i.tiene_archivo).map(filaSel) : items.map(tarjeta)).join('') || `<p class="empty">${esRev ? '✓ No hay nada para revisar.' : esDesc ? 'No hay nada descartado.' : 'No hay comprobantes en este período.'}</p>`}</div>
    ${esRev ? '<p style="text-align:center;padding:0 16px 24px"><a href="#/c/descartados" style="font-size:14px;font-weight:600">Ver fotos descartadas (no eran comprobantes)</a></p>' : ''}`;
  $app.querySelectorAll('.chip[data-p]').forEach((b) =>
    b.addEventListener('click', () => {
      st.periodo = b.dataset.p;
      vistaLista(cuentaId);
    })
  );
  engancharFecha(() => st.periodo, (v) => {
    st.periodo = v || 'hoy';
    vistaLista(cuentaId);
  });
  document.getElementById('sel-empezar')?.addEventListener('click', () => {
    salirSeleccion();
    sel.cuenta = cuentaId;
    vistaLista(cuentaId, true);
  });
  if (eligiendo) engancharSeleccion(items, cuentaId);
  else engancharCompartir(items, () => vistaLista(cuentaId));
  document.getElementById('borrar-todo')?.addEventListener('click', async () => {
    if (!confirm(`¿Eliminar las ${items.length} para siempre? Revisá antes que ninguna sea un comprobante.`)) return;
    if (await borrar(items.map((i) => i.hash))) vistaLista(cuentaId);
  });
  auto((s) => vistaLista(cuentaId, s));
}

async function vistaTodos() {
  marcarTab('todos');
  clearInterval(st.timer);
  $app.innerHTML = `
    <div class="top"><h1>Buscar</h1></div>
    <form class="search" role="search"><label for="q" class="sr" hidden>Buscar</label>
      <input id="q" type="search" placeholder="Monto, nombre, nº de operación…" autocomplete="off"></form>
    <div class="chips" role="group" aria-label="Fecha" id="b-fechas"></div>
    <div id="res" class="list"></div>`;
  const $q = document.getElementById('q');
  const $res = document.getElementById('res');
  st.periodoBuscar ||= 'todo';
  const chipsBuscar = () => {
    document.getElementById('b-fechas').innerHTML =
      `<button class="chip" data-p="todo" aria-pressed="${st.periodoBuscar === 'todo'}">Todas las fechas</button>` + chipFecha('chip', st.periodoBuscar);
    document.querySelector('#b-fechas [data-p]').addEventListener('click', () => {
      st.periodoBuscar = 'todo';
      chipsBuscar();
      buscar();
    });
    engancharFecha(() => st.periodoBuscar, (v) => {
      st.periodoBuscar = v || 'todo';
      chipsBuscar();
      buscar();
    });
  };
  const buscar = async () => {
    const { items } = await api(`/api/comprobantes?periodo=${st.periodoBuscar}&q=` + encodeURIComponent($q.value));
    $res.innerHTML = items.slice(0, 100).map(tarjeta).join('') || '<p class="empty">Sin resultados.</p>';
    engancharCompartir(items);
  };
  let t;
  $q.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(buscar, 250);
  });
  $app.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    buscar();
  });
  chipsBuscar();
  buscar();
}

async function vistaDetalle(hash) {
  clearInterval(st.timer);
  if (!st.cuentas.length) st.cuentas = (await api('/api/cuentas')).cuentas;
  const i = await api('/api/comprobante?h=' + encodeURIComponent(hash));
  marcarTab(i.revisar || i.descartado ? 'revisar' : 'cuentas');
  const fila = (k, v) => (v ? `<div class="dato"><span>${k}</span><span>${esc(v)}</span></div>` : '');
  const linea = (o) => (o ? [o.titular, o.banco_o_billetera, o.alias, o.cbu_cvu, o.cuit_cuil].filter(Boolean).join(' · ') : '');
  const esPdf = i.mime === 'application/pdf';
  const visor = !i.tiene_archivo
    ? `<p class="empty">${NUBE ? 'La foto de este comprobante no está disponible.' : 'El archivo no está guardado en esta compu.'}</p>`
    : esPdf
      ? `<iframe ${srcArch(i.hash)} title="Comprobante PDF"></iframe>`
      : `<img ${srcArch(i.hash)} alt="Comprobante de ${esc(plata(i.monto, i.moneda))}">`;
  const opciones = [`<option value="desconocidos"${i.revisar ? ' selected' : ''}>Desconocido / Revisar</option>`, `<option value="descartados"${i.descartado ? ' selected' : ''}>No es un comprobante (descartar)</option>`]
    .concat(st.cuentas.map((c) => `<option value="${esc(c.id)}"${c.id === i.cuenta_id ? ' selected' : ''}>${esc(c.nombre)}</option>`))
    .join('');
  $app.innerHTML = `
    <div class="top"><button class="icon-btn" id="volver" aria-label="Volver">${ICON.back}</button><h1>${esc(plata(i.monto, i.moneda))}</h1></div>
    <div class="det"><div class="det-izq">
    ${i.tiene_archivo ? `<div class="bar-acts"><button class="btn pri big" id="sh">${ICON.share}Compartir</button>
      <a class="btn big" ${NUBE ? `href="#" data-arch="${i.hash}"` : `href="api/archivo?h=${i.hash}"`} download="comprobante_${i.hash.slice(0, 6)}.${esPdf ? 'pdf' : 'jpg'}">${ICON.down}Descargar</a></div>` : ''}
    <div class="asig"><label for="cta">${i.revisar || i.descartado ? 'Asignar a una cuenta' : 'Cuenta'}</label>
      <select id="cta">${opciones}</select></div>
    ${i.revisar && i.motivo ? `<div class="warn" style="margin-top:12px">${esc(i.motivo)}</div>` : ''}
    <div class="datos">
      ${fila('Cuenta', i.cuenta)}
      ${fila('Fecha del pago', i.fecha_hora ? i.fecha_hora.replace('T', ' ') : '')}
      ${fila('Recibido', fechaCorta(i.ts))}
      ${fila('Pagador', i.pagador)}
      ${fila('Origen', linea(i.origen))}
      ${fila('Receptor', linea(i.receptor))}
      ${fila('Nº de operación', i.numero_operacion)}
      ${fila('Lo mandó', i.remitente)}
      ${fila('Aviso', i.aviso)}
    </div></div>
    <div class="viewer">${visor}</div></div>
    <div style="padding:16px"><button class="btn peligro big" id="eliminar" style="width:100%">${ICON.trash}Eliminar</button></div>`;
  document.getElementById('volver').addEventListener('click', () => (history.length > 1 ? history.back() : (location.hash = '#/')));
  document.getElementById('sh')?.addEventListener('click', () => compartir(i));
  document.getElementById('eliminar')?.addEventListener('click', async () => {
    if (!confirm('¿Eliminar este comprobante para siempre? Se borra de la compu y del celu.')) return;
    if (await borrar([i.hash])) history.length > 1 ? history.back() : (location.hash = '#/c/revisar');
  });
  document.getElementById('cta').addEventListener('change', async (e) => {
    try {
      await postJson('/api/asignar', { hash: i.hash, cuenta: e.target.value });
      toast('Listo: movido a ' + e.target.selectedOptions[0].textContent);
      vistaDetalle(hash);
    } catch (err) {
      toast('No se pudo mover: ' + err.message);
    }
  });
}

async function vistaLogin() {
  $nav.hidden = true;
  clearInterval(st.timer);
  st.yo = null;
  st.cuentas = [];
  if (NUBE) return vistaLoginNube();
  const setup = await fetch('api/setup').then((r) => r.json()).catch(() => ({}));
  if (setup.necesita) return vistaPrimerUsuario(setup.local, setup.conCodigo);
  $app.innerHTML = `<form class="login"><h1 class="num" style="color:var(--acc);font-size:32px">Comprobantes</h1>
    <p style="margin:0;color:var(--tx2)">Entrá con tu usuario para ver tus comprobantes.</p>
    <div class="campo"><label for="usr">Usuario</label><input id="usr" autocomplete="username" autocapitalize="none" required></div>
    <div class="campo"><label for="clave">Contraseña</label><input id="clave" type="password" autocomplete="current-password" required></div>
    <button class="btn pri big" type="submit">Entrar</button>
    ${setup.local ? '<a href="#" id="olvide" style="text-align:center;color:var(--acc);font-weight:600">¿Te olvidaste la contraseña?</a>' : ''}</form>`;
  document.getElementById('olvide')?.addEventListener('click', (e) => {
    e.preventDefault();
    vistaOlvide(document.getElementById('usr').value);
  });
  $app.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = e.target.querySelector('button[type=submit]');
    b.disabled = true;
    b.textContent = 'Entrando…';
    try {
      const r = await fetch('api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usuario: document.getElementById('usr').value, clave: document.getElementById('clave').value }),
        signal: AbortSignal.timeout(20000),
      });
      if (r.ok) {
        // Se recarga la página entera: así arranca limpia con la sesión nueva (antes a veces se quedaba cargando)
        location.replace(location.pathname + '#/');
        location.reload();
        return;
      }
      toast((await r.json().catch(() => ({}))).error || 'No se pudo entrar');
    } catch {
      toast('No hubo respuesta. Revisá la conexión y probá de nuevo.');
    }
    b.disabled = false;
    b.textContent = 'Entrar';
  });
}

function vistaLoginNube() {
  $app.innerHTML = `<form class="login"><h1 class="num" style="color:var(--acc);font-size:32px">Comprobantes</h1>
    <p style="margin:0;color:var(--tx2)">Entrá con el mismo usuario y contraseña que usás en la compu.</p>
    <div class="campo"><label for="usr">Usuario</label><input id="usr" autocomplete="username" autocapitalize="none" required></div>
    <div class="campo"><label for="clave">Contraseña</label><input id="clave" type="password" autocomplete="current-password" required></div>
    <button class="btn pri big" type="submit">Entrar</button></form>`;
  $app.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = e.target.querySelector('button');
    b.disabled = true;
    b.textContent = 'Entrando…';
    try {
      await window.nubeLogin(document.getElementById('usr').value, document.getElementById('clave').value);
      location.replace(location.pathname + '#/');
      location.reload();
    } catch (err) {
      toast(err.message);
      b.disabled = false;
      b.textContent = 'Entrar';
    }
  });
}

function vistaOlvide(usuario) {
  $app.innerHTML = `<form class="login" id="fo"><h1 class="num" style="color:var(--acc);font-size:28px">Nueva contraseña</h1>
    <p style="margin:0;color:var(--tx2)">Como estás en la compu donde está el programa, podés poner una contraseña nueva. Sirve también para el celu.</p>
    <div class="campo"><label for="ou">Usuario</label><input id="ou" required autocapitalize="none" autocomplete="username" value="${esc(usuario || '')}"></div>
    <div class="campo"><label for="on">Contraseña nueva</label><input id="on" type="password" minlength="8" autocomplete="new-password" required><small>Mínimo 8 caracteres</small></div>
    <div class="campo"><label for="on2">Repetila</label><input id="on2" type="password" minlength="8" autocomplete="new-password" required></div>
    <button class="btn pri big" type="submit">Guardar y entrar</button>
    <a href="#" id="vl" style="text-align:center;color:var(--tx2)">Volver</a></form>`;
  document.getElementById('vl').addEventListener('click', (e) => {
    e.preventDefault();
    vistaLogin();
  });
  document.getElementById('fo').addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = (x) => document.getElementById(x).value;
    if (v('on') !== v('on2')) return toast('Las contraseñas no coinciden');
    const r = await fetch('api/recuperar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: v('ou'), nueva: v('on') }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return toast(j.error || 'No se pudo');
    const l = await fetch('api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: v('ou'), clave: v('on') }) });
    toast(j.aviso || '¡Listo! Contraseña cambiada');
    if (l.ok) {
      location.hash = '#/';
      router();
    }
  });
}

function vistaPrimerUsuario(local, conCodigo) {
  if (!local && !conCodigo) {
    $app.innerHTML = `<div class="login"><h1 class="num" style="color:var(--acc)">Comprobantes</h1>
      <p>Todavía no hay usuarios. El primero se crea desde la compu donde corre el programa.</p></div>`;
    return;
  }
  $app.innerHTML = `<form class="login" id="fs"><h1 class="num" style="color:var(--acc);font-size:30px">Bienvenida 👋</h1>
    <p style="margin:0;color:var(--tx2)">Creá tu usuario. Vas a ser la administradora: después podés crear el de otras personas desde Ajustes.</p>
    ${local ? '' : '<div class="campo"><label for="cod">Código de instalación</label><input id="cod" required autocomplete="off" autocapitalize="none"><small>Está en el instalador que pegaste en Oracle</small></div>'}
    <div class="campo"><label for="nom">Tu nombre</label><input id="nom" required maxlength="40" placeholder="Ej: Nayes"></div>
    <div class="campo"><label for="usr">Usuario</label><input id="usr" required autocapitalize="none" autocomplete="username" placeholder="Ej: naye"><small>Sin espacios ni mayúsculas</small></div>
    <div class="campo"><label for="clave">Contraseña</label><input id="clave" type="password" minlength="8" autocomplete="new-password" required><small>Mínimo 8 caracteres</small></div>
    <div class="campo"><label for="clave2">Repetí la contraseña</label><input id="clave2" type="password" minlength="8" autocomplete="new-password" required></div>
    <button class="btn pri big" type="submit">Crear y entrar</button></form>`;
  document.getElementById('fs').addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = (x) => document.getElementById(x).value;
    if (v('clave') !== v('clave2')) return toast('Las contraseñas no coinciden');
    const r = await fetch('api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nombre: v('nom'), usuario: v('usr').trim().toLowerCase(), clave: v('clave'), codigo: document.getElementById('cod')?.value.trim() }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return toast(j.error || 'No se pudo crear');
    const l = await fetch('api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario: v('usr').trim().toLowerCase(), clave: v('clave') }),
    });
    if (l.ok) {
      toast('¡Listo! Usuario creado');
      location.hash = '#/';
      router();
    }
  });
}

function haceCuanto(ms) {
  if (!ms) return 'nunca';
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 2) return 'recién';
  if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'ayer' : `hace ${d} días`;
}
function statsUsuario(u) {
  const s = u.stats || {};
  const wa = u.whatsapp === 'conectado' ? '🟢 Conectado' : u.whatsapp === 'reconectando' || u.whatsapp === 'conectando' ? '🟡 Reconectando' : '🔴 Desconectado';
  const enLinea = s.ultimoUso && Date.now() - s.ultimoUso < 10 * 60 * 1000;
  const fila = (k, v) => `<div style="display:flex;justify-content:space-between;gap:10px"><span style="opacity:.7">${k}</span><b>${v}</b></div>`;
  return `<div style="display:grid;gap:4px;margin-top:8px;font-size:13.5px">
    ${fila('WhatsApp', wa + (s.numero ? ` · ${esc(s.numero)}` : ''))}
    ${fila('Usó la app', enLinea ? '🟢 En línea' : haceCuanto(s.ultimoUso))}
    ${fila('Último mensaje recibido', haceCuanto(s.ultimoMensaje))}
    ${fila('Último comprobante', haceCuanto(s.ultimoComprobante))}
    ${fila('Comprobantes', `${s.hoy ?? 0} hoy · ${s.semana ?? 0} en 7 días · ${s.mes ?? 0} en 30 días`)}
    ${fila('Para revisar', s.revisar ?? 0)}
    ${fila('Cuentas cargadas', s.cuentas ?? 0)}
    ${s.facturasPendientes != null ? fila('Facturas pendientes', s.facturasPendientes) : ''}
    ${fila('Gasto de IA', `US$ ${(s.gastoHoy ?? 0).toFixed(2)} hoy · US$ ${(s.gastoMes ?? 0).toFixed(2)} en 30 días`)}
    ${s.creado ? fila('Creado', new Date(s.creado).toLocaleDateString('es-AR')) : ''}
  </div>`;
}
async function vistaGrupos() {
  marcarTab('ajustes');
  clearInterval(st.timer);
  $app.innerHTML = `<div class="top"><a class="icon-btn" href="#/ajustes" aria-label="Volver">${ICON.back}</a><h1>Grupos</h1></div><p class="empty">Buscando tus grupos de WhatsApp…</p>`;
  let grupos;
  try {
    ({ grupos } = await api('/api/grupos'));
  } catch (e) {
    $app.querySelector('.empty').textContent = 'No se pudieron traer los grupos: ' + (e.message || e);
    return;
  }
  $app.innerHTML = `<div class="top"><a class="icon-btn" href="#/ajustes" aria-label="Volver">${ICON.back}</a><h1>Grupos</h1></div>
    <p class="resumen-lista" style="padding-top:12px">Normalmente los grupos se ignoran. Marcá solo los grupos donde te mandan comprobantes (por ejemplo, el de tus socios). Lo que mandás vos no se lee.</p>
    <form id="fg" class="form" style="gap:0">${
      grupos.length
        ? grupos
            .map(
              (g) => `<label style="display:flex;align-items:center;gap:12px;padding:12px 4px;border-bottom:1px solid #eee"><input type="checkbox" name="g" value="${esc(g.id)}" ${g.activo ? 'checked' : ''} style="width:22px;height:22px"><span><b>${esc(g.nombre)}</b><br><small style="opacity:.7">${g.miembros} participantes</small></span></label>`
            )
            .join('')
        : '<p class="empty">No estás en ningún grupo.</p>'
    }
    <button class="btn pri big" type="submit" style="margin-top:16px">Guardar</button></form>`;
  document.getElementById('fg').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ids = [...e.target.querySelectorAll('input[name=g]:checked')].map((x) => x.value);
    try {
      await postJson('/api/grupos', { ids });
      toast(ids.length ? `Listo: se leen ${ids.length} grupo(s)` : 'Listo: no se lee ningún grupo');
      location.hash = '#/ajustes';
    } catch (err) {
      toast(err.message);
    }
  });
}
async function vistaUsuarios() {
  marcarTab('ajustes');
  clearInterval(st.timer);
  const { usuarios } = await api('/api/usuarios');
  $app.innerHTML = `
    <div class="top"><a class="icon-btn" href="#/ajustes" aria-label="Volver">${ICON.back}</a><h1>Usuarios</h1></div>
    <p class="resumen-lista" style="padding-top:12px">Cada usuario tiene su propio WhatsApp, sus cuentas y sus comprobantes. No ve los de los demás.</p>
    <div class="accs">${usuarios
      .map(
        (u) => `<div class="acc"><div class="ini">${esc(iniciales(u.nombre))}</div>
        <div class="acc-b"><b>${esc(u.nombre)}${u.yo ? ' (vos)' : ''}</b><small>${esc(u.usuario)}</small>${statsUsuario(u)}</div>
        ${u.yo ? '' : `<div style="display:flex;flex-direction:column;gap:6px"><button class="btn" data-fact="${esc(u.usuario)}" data-on="${u.facturas ? '1' : ''}">Facturas: ${u.facturas ? 'Sí' : 'No'}</button><button class="btn" data-clave="${esc(u.usuario)}">Clave</button><button class="btn peligro" data-borrar="${esc(u.usuario)}">Borrar</button></div>`}</div>`
      )
      .join('')}</div>
    <form class="form" id="fu"><h2 style="font-size:17px">Crear usuario</h2>
      <div class="campo"><label for="nom">Nombre</label><input id="nom" required maxlength="40" placeholder="Ej: Juan Pérez"></div>
      <div class="campo"><label for="usr">Usuario</label><input id="usr" required autocapitalize="none" placeholder="Ej: juanperez"><small>Sin espacios ni mayúsculas</small></div>
      <div class="campo"><label for="clave">Contraseña</label><input id="clave" type="password" minlength="8" autocomplete="new-password" required><small>Mínimo 8. Después la puede cambiar desde su app.</small></div>
      <button class="btn pri big" type="submit">Crear usuario</button></form>`;
  const v = (x) => document.getElementById(x).value;
  document.getElementById('fu').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await postJson('/api/usuarios/crear', { nombre: v('nom'), usuario: v('usr').trim().toLowerCase(), clave: v('clave') });
      toast('Usuario creado');
      vistaUsuarios();
    } catch (err) {
      toast(err.message);
    }
  });
  $app.querySelectorAll('[data-borrar]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(`¿Borrar el usuario "${b.dataset.borrar}"? No va a poder entrar más. Sus datos quedan guardados en el servidor.`)) return;
      try {
        await postJson('/api/usuarios/borrar', { usuario: b.dataset.borrar });
        toast('Usuario borrado');
        vistaUsuarios();
      } catch (err) {
        toast(err.message);
      }
    })
  );
  $app.querySelectorAll('[data-fact]').forEach((b) =>
    b.addEventListener('click', async () => {
      try {
        await postJson('/api/usuarios/facturas', { usuario: b.dataset.fact, activar: !b.dataset.on });
        toast(b.dataset.on ? 'Facturas desactivada' : 'Facturas activada');
        vistaUsuarios();
      } catch (err) {
        toast(err.message);
      }
    })
  );
  $app.querySelectorAll('[data-clave]').forEach((b) =>
    b.addEventListener('click', async () => {
      const nueva = prompt(`Contraseña nueva para "${b.dataset.clave}" (mínimo 8):`);
      if (!nueva) return;
      try {
        await postJson('/api/usuarios/clave', { usuario: b.dataset.clave, clave: nueva });
        toast('Contraseña cambiada');
      } catch (err) {
        toast(err.message);
      }
    })
  );
}

async function vistaClaves() {
  marcarTab('ajustes');
  clearInterval(st.timer);
  const k = await api('/api/admin/claves');
  const est = (ok) => `<span class="estado ${ok ? 'ok' : ''}">${ok ? 'Cargada' : 'Falta'}</span>`;
  $app.innerHTML = `
    <div class="top"><a class="icon-btn" href="#/ajustes" aria-label="Volver">${ICON.back}</a><h1>Claves del servidor</h1></div>
    <p class="resumen-lista" style="padding-top:12px">Por seguridad, las claves guardadas nunca se muestran. Si pegás una nueva, reemplaza a la anterior.</p>
    <form class="form" id="fk">
      <div class="campo"><label for="ka">Clave de Claude ${est(k.anthropic)}</label><input id="ka" type="password" autocomplete="off" placeholder="sk-ant-..."><small>De console.anthropic.com → API Keys</small></div>
      <button class="btn pri big" type="submit">Guardar</button>
    </form>`;
  document.getElementById('fk').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { anthropic: document.getElementById('ka').value.trim() };
    if (!body.anthropic) return toast('Pegá la clave');
    try {
      await postJson('/api/admin/claves', body);
      toast('Claves guardadas');
      vistaClaves();
    } catch (err) {
      toast(err.message);
    }
  });
}

async function vistaActualizacion() {
  marcarTab('ajustes');
  clearInterval(st.timer);
  const a = await api('/api/admin/actualizacion');
  $app.innerHTML = `
    <div class="top"><a class="icon-btn" href="#/ajustes" aria-label="Volver">${ICON.back}</a><h1>Actualizaciones</h1></div>
    <div class="qr-box">
      <span>Versión instalada: <b>${esc(a.version || 'sin datos todavía')}</b></span>
      <span style="font-size:14px;color:var(--tx2)">${a.automatica ? 'Se fija sola cada 30 minutos si hay mejoras y se instalan solas.' : 'La actualización automática está apagada.'}</span>
      ${a.mensaje ? `<span style="font-size:13px;color:var(--tx2)">${esc(a.mensaje)}</span>` : ''}
      <button class="btn pri big" id="upd" style="width:100%">Buscar ahora</button>
      <span id="updres" style="font-size:14px"></span>
    </div>`;
  document.getElementById('upd').addEventListener('click', async (e) => {
    e.target.disabled = true;
    document.getElementById('updres').textContent = 'Buscando…';
    try {
      const r = await postJson('/api/admin/actualizacion');
      document.getElementById('updres').textContent = r.mensaje;
      if (/reinicia/.test(r.mensaje)) setTimeout(() => location.reload(), 9000);
    } catch (err) {
      document.getElementById('updres').textContent = err.message;
    } finally {
      e.target.disabled = false;
    }
  });
}

async function vistaRegistro() {
  marcarTab('ajustes');
  clearInterval(st.timer);
  const { lineas } = await api('/api/admin/registro');
  $app.innerHTML = `
    <div class="top"><a class="icon-btn" href="#/ajustes" aria-label="Volver">${ICON.back}</a><h1>Registro</h1><button class="icon-btn" id="rec" aria-label="Actualizar">↻</button></div>
    <p class="resumen-lista" style="padding-top:12px">Lo más nuevo arriba. Sirve para revisar problemas.</p>
    <pre style="margin:12px 16px;padding:12px;background:var(--bg2);border-radius:12px;font-size:11px;line-height:1.5;white-space:pre-wrap;word-break:break-word">${esc(lineas.join('\n')) || 'Vacío'}</pre>`;
  document.getElementById('rec').addEventListener('click', vistaRegistro);
}

// ---------- Ajustes ----------
async function vistaAjustes() {
  marcarTab('ajustes');
  clearInterval(st.timer);
  const yo = (st.yo = await api('/api/yo'));
  const ok = yo.whatsapp === 'conectado';
  $app.innerHTML = `
    <div class="top"><h1>Ajustes</h1></div>
    <div class="yo"><b>${esc(yo.nombre)}</b><small>Usuario: ${esc(yo.usuario)}</small></div>
    <div class="menu">
      <a href="#/ajustes/whatsapp"><span>WhatsApp Business<small>De acá salen los comprobantes</small></span><span class="estado ${ok ? 'ok' : ''}">${ok ? 'Conectado' : esc(yo.whatsapp)}</span></a>
      <a href="#/ajustes/cuentas"><span>Mis cuentas<small>Alias, CBU/CVU y CUIT donde te pagan</small></span><span class="estado ok">${yo.cuentas}</span></a>
      <a href="#/ajustes/grupos"><span>Grupos<small>Elegí si querés que se lean comprobantes de algún grupo</small></span><span aria-hidden="true">›</span></a>
      ${NUBE ? '' : '<a href="#/ajustes/avisos"><span>Avisos en el celu<small>Que te llegue una notificación cuando entra un comprobante</small></span><span aria-hidden="true">›</span></a>'}
      ${NUBE ? `<div class="aviso-nube"><b>${yo.compu ? '🟢 Compu prendida' : '⚪ Compu apagada'}</b><small>${yo.compu ? 'Los comprobantes nuevos entran solos.' : 'Lo que ya llegó lo ves igual. Los nuevos entran cuando la prendas.'}</small></div>` : '<a href="#/ajustes/celu"><span>App en el celu<small>Ver los comprobantes desde cualquier lado</small></span><span aria-hidden="true">›</span></a>'}
      ${yo.admin ? '<a href="#/ajustes/usuarios"><span>Usuarios<small>Crear o borrar usuarios</small></span><span aria-hidden="true">›</span></a>' : ''}
      ${yo.admin && !NUBE ? '<a href="#/ajustes/claves"><span>Claves del servidor<small>Clave de Claude</small></span><span aria-hidden="true">›</span></a>' : ''}
      ${yo.admin && !NUBE ? '<a href="#/ajustes/actualizacion"><span>Actualizaciones<small>Se actualiza sola desde GitHub</small></span><span aria-hidden="true">›</span></a>' : ''}
      ${yo.admin && !NUBE ? '<a href="#/ajustes/registro"><span>Registro<small>Lo que hizo el programa (para revisar problemas)</small></span><span aria-hidden="true">›</span></a>' : ''}
      ${NUBE ? '' : '<a href="#/ajustes/clave"><span>Cambiar contraseña</span><span aria-hidden="true">›</span></a>'}
      ${NUBE && !yaInstalada() ? '<button class="item" id="inst"><span>Agregar a la pantalla de inicio<small>Para abrirla con un toque, como una app</small></span><span aria-hidden="true">›</span></button>' : ''}
      <button class="item" id="salir"><span>Cerrar sesión</span><span aria-hidden="true">›</span></button>
    </div>
    <p style="text-align:center;color:var(--tx2);font-size:12px;padding:8px 0 24px">Versión ${VERSION_APP}</p>`;
  document.getElementById('inst')?.addEventListener('click', () => {
    try {
      localStorage.removeItem('instalar-cerrado');
    } catch {
      /* nada */
    }
    if (!esCelu()) return toast('Abrí este link desde el celu para agregarla al inicio');
    location.hash = '#/';
  });
  document.getElementById('salir').addEventListener('click', async () => {
    if (NUBE) await api('/api/logout');
    else await fetch('api/logout', { method: 'POST' });
    // borrar lo guardado para ver sin internet (es de esta cuenta)
    try {
      await Promise.all(['nayes-datos', 'nayes-archivos'].map((c) => caches.delete(c)));
    } catch {
      /* sin caché */
    }
    vistaLogin();
  });
}

async function vistaWhatsApp(silencioso) {
  marcarTab('ajustes');
  const w = await api('/api/whatsapp');
  const firma = [w.estado, w.qrId, w.codigo, w.error].join('|');
  if (silencioso && firma === st.waFirma) return; // nada cambió: no recargar la pantalla
  st.waFirma = firma;
  const volver = `<div class="top"><a class="icon-btn" href="#/ajustes" aria-label="Volver">${ICON.back}</a><h1>WhatsApp Business</h1></div>`;
  let cuerpo;
  if (w.estado === 'conectado') {
    cuerpo = `<div class="qr-box"><span class="estado ok" style="font-size:15px">✓ Conectado</span>
      <p style="margin:0">Los comprobantes que te manden por WhatsApp aparecen solos en la app.</p></div>
      <div class="qr-box"><b>¿Falta algún comprobante?</b>
      <p style="margin:0;color:var(--tx2);font-size:14px">Vuelve a leer las fotos y PDF que llegaron y no se leyeron. Los que ya estaban no se repiten.</p>
      <div style="display:flex;gap:8px;width:100%"><button class="btn pri big" data-releer="5">5 horas</button><button class="btn pri big" data-releer="24">Hoy</button><button class="btn pri big" data-releer="720">El mes</button></div>
      <span id="relres" style="font-size:14px;color:var(--tx2)"></span></div>
      <div style="padding:0 16px"><button class="btn peligro" id="desv">Desvincular WhatsApp</button></div>`;
  } else if (w.codigo) {
    cuerpo = `<div class="qr-box"><span>Tu código de vinculación</span><span class="codigo">${esc(w.codigo)}</span>
      <ol class="pasos"><li>En el celu, abrí <b>WhatsApp Business</b> → <b>Ajustes</b> → <b>Dispositivos vinculados</b>.</li>
      <li>Tocá <b>Vincular dispositivo</b> y abajo <b>Vincular con número de teléfono</b>.</li><li>Escribí este código.</li></ol>
      <small style="color:var(--tx2)">Vence en unos minutos. Si vence, pedí otro.</small>
      <button class="btn" id="otra">Pedir otro / usar QR</button></div>`;
  } else if (w.hayQr) {
    cuerpo = `<div class="qr-box"><img src="${NUBE ? w.qrUrl : 'api/whatsapp/qr.png?t=' + Date.now()}" alt="Código QR para vincular WhatsApp">
      <ol class="pasos"><li>En el celu, abrí <b>WhatsApp Business</b> → <b>Ajustes</b> → <b>Dispositivos vinculados</b>.</li>
      <li>Tocá <b>Vincular dispositivo</b> y apuntá la cámara a este QR.</li></ol>
      <small style="color:var(--tx2)">Este QR dura unos ${Math.round((w.qrSegundos || 120) / 60)} minutos. Si vence, aparece otro solo.</small></div>
      <p class="resumen-lista" style="padding:0 20px">¿Estás en el mismo celu que tiene WhatsApp? Usá un código:</p>
      <form class="form" id="fnum"><div class="campo"><label for="num">Número de WhatsApp Business</label>
      <input id="num" inputmode="numeric" placeholder="5491123456789" value="${esc(w.numero)}"><small>Con 54 9 y característica, sin espacios ni +</small></div>
      <button class="btn pri big" type="submit">Pedir código</button></form>`;
  } else if (w.estado === 'conectando' || w.estado === 'reconectando') {
    cuerpo = `<div class="qr-box"><span>Conectando…</span></div>`;
  } else {
    cuerpo = `<div class="qr-box"><p style="margin:0">Vinculá el WhatsApp Business donde te mandan los comprobantes. Es como abrir WhatsApp Web: tu celu sigue funcionando igual.</p>
      <button class="btn pri big" id="qr" style="width:100%">Mostrar QR</button></div>
      <form class="form" id="fnum"><div class="campo"><label for="num">O vincular con código (desde el mismo celu)</label>
      <input id="num" inputmode="numeric" placeholder="5491123456789" value="${esc(w.numero)}"><small>Número del WhatsApp Business, con 54 9 y característica</small></div>
      <button class="btn big" type="submit">Pedir código</button></form>`;
  }
  $app.innerHTML = volver + (w.error ? `<div class="warn" style="margin-top:12px">${esc(w.error)}</div>` : '') + cuerpo;
  const vincular = async (numero) => {
    try {
      await postJson('/api/whatsapp/vincular', numero ? { numero } : {});
      toast(numero ? 'Pidiendo código…' : 'Generando QR…');
      setTimeout(() => vistaWhatsApp(true), 2500);
    } catch (e) {
      toast(e.message);
    }
  };
  document.getElementById('qr')?.addEventListener('click', () => vincular());
  document.getElementById('otra')?.addEventListener('click', () => vincular());
  document.getElementById('fnum')?.addEventListener('submit', (e) => {
    e.preventDefault();
    vincular(document.getElementById('num').value);
  });
  $app.querySelectorAll('[data-releer]').forEach((b) =>
    b.addEventListener('click', async () => {
      const $r = document.getElementById('relres');
      $app.querySelectorAll('[data-releer]').forEach((x) => (x.disabled = true));
      $r.textContent = 'Revisando… puede tardar un poco.';
      try {
        const r = await postJson('/api/releer', { horas: Number(b.dataset.releer) });
        $r.textContent = r.encontrados
          ? `Encontré ${r.encontrados} archivo(s): ${r.nuevos} nuevo(s), ${r.repetidos} ya estaban${r.errores ? `, ${r.errores} no se pudieron descargar` : ''}.`
          : 'No encontré fotos ni PDF en ese tiempo. Si sabés que hay, reenviá el comprobante al WhatsApp conectado.';
        if (r.nuevos) toast(`¡${r.nuevos} comprobante(s) nuevo(s)!`);
      } catch (err) {
        $r.textContent = err.message;
      } finally {
        $app.querySelectorAll('[data-releer]').forEach((x) => (x.disabled = false));
      }
    })
  );
  document.getElementById('desv')?.addEventListener('click', async () => {
    if (!confirm('¿Desvincular WhatsApp? Dejan de llegar comprobantes hasta que lo vuelvas a vincular.')) return;
    await postJson('/api/whatsapp/desvincular');
    vistaWhatsApp();
  });
  clearInterval(st.timer);
  if (w.estado !== 'conectado' && w.estado !== 'sin vincular') {
    st.timer = setInterval(() => {
      if (document.getElementById('num') === document.activeElement) return; // no interrumpir si está escribiendo
      vistaWhatsApp(true);
    }, 5000);
  }
}

async function vistaMisCuentas() {
  marcarTab('ajustes');
  clearInterval(st.timer);
  const { cuentas } = await api('/api/cuentas');
  st.cuentas = cuentas;
  const det = (c) =>
    [...c.pistas.alias, ...c.pistas.cbu_cvu.map((x) => '…' + x.slice(-4)), ...c.pistas.cuit.map((x) => 'CUIT ' + x)].slice(0, 3).join(' · ');
  $app.innerHTML = `
    <div class="top"><a class="icon-btn" href="#/ajustes" aria-label="Volver">${ICON.back}</a><h1>Mis cuentas</h1></div>
    <p class="resumen-lista" style="padding-top:12px">Cargá cada cuenta donde te pagan. Si un comprobante no coincide con ninguna, va a <b>Revisar</b>.</p>
    <div class="accs">
      ${cuentas
        .map(
          (c) => `<a class="acc" href="#/ajustes/cuenta/${encodeURIComponent(c.id)}"><div class="ini">${esc(iniciales(c.nombre))}</div>
          <div class="acc-b"><b>${esc(c.nombre)}</b><small>${esc(det(c))}</small></div><span aria-hidden="true">›</span></a>`
        )
        .join('') || '<p class="empty">Todavía no cargaste cuentas.</p>'}
    </div>
    <div style="padding:0 16px"><a class="btn pri big" style="width:100%" href="#/ajustes/cuenta/nueva">+ Agregar cuenta</a></div>`;
}

async function vistaEditarCuenta(id) {
  marcarTab('ajustes');
  clearInterval(st.timer);
  if (!st.cuentas.length || !st.cuentas[0].pistas) st.cuentas = (await api('/api/cuentas')).cuentas;
  const c = st.cuentas.find((x) => x.id === id) || { id: null, nombre: '', pistas: { alias: [], titular: [], cbu_cvu: [], cuit: [], banco: [] } };
  const v = (k) => esc((c.pistas[k] || []).join('\n'));
  $app.innerHTML = `
    <div class="top"><a class="icon-btn" href="#/ajustes/cuentas" aria-label="Volver">${ICON.back}</a><h1>${c.id ? 'Editar cuenta' : 'Nueva cuenta'}</h1></div>
    <form class="form" id="fc">
      <div class="campo"><label for="nom">Nombre de la cuenta</label><input id="nom" required maxlength="80" value="${esc(c.nombre)}" placeholder="Ej: Cotton Work SRL"></div>
      <div class="campo"><label for="ali">Alias</label><textarea id="ali" placeholder="uno por línea">${v('alias')}</textarea></div>
      <div class="campo"><label for="cbu">CBU / CVU</label><textarea id="cbu" inputmode="numeric" placeholder="22 números, uno por línea">${v('cbu_cvu')}</textarea></div>
      <div class="campo"><label for="cuit">CUIT</label><textarea id="cuit" inputmode="numeric" placeholder="11 números, uno por línea">${v('cuit')}</textarea></div>
      <div class="campo"><label for="tit">Titular</label><textarea id="tit" placeholder="Nombre como figura en el banco">${v('titular')}</textarea><small>Si dos cuentas tienen el mismo titular, el titular solo no alcanza: cargá alias o CBU.</small></div>
      <div class="campo"><label for="ban">Banco o billetera</label><textarea id="ban" placeholder="Opcional">${v('banco')}</textarea></div>
      <button class="btn pri big" type="submit">Guardar</button>
      ${c.id ? '<button class="btn peligro big" type="button" id="borrar">Borrar cuenta</button>' : ''}
    </form>`;
  const val = (x) => document.getElementById(x).value;
  document.getElementById('fc').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await postJson('/api/cuentas/guardar', {
        cuenta: { id: c.id, nombre: val('nom'), pistas: { alias: val('ali'), cbu_cvu: val('cbu'), cuit: val('cuit'), titular: val('tit'), banco: val('ban') } },
      });
      st.cuentas = [];
      toast('Cuenta guardada');
      location.hash = '#/ajustes/cuentas';
    } catch (err) {
      toast(err.message);
    }
  });
  document.getElementById('borrar')?.addEventListener('click', async () => {
    if (!confirm(`¿Borrar "${c.nombre}"? Sus comprobantes pasan a Revisar.`)) return;
    await postJson('/api/cuentas/borrar', { id: c.id });
    st.cuentas = [];
    toast('Cuenta borrada');
    location.hash = '#/ajustes/cuentas';
  });
}

function vistaClave() {
  marcarTab('ajustes');
  clearInterval(st.timer);
  $app.innerHTML = `
    <div class="top"><a class="icon-btn" href="#/ajustes" aria-label="Volver">${ICON.back}</a><h1>Cambiar contraseña</h1></div>
    <form class="form" id="fk">
      <div class="campo"><label for="ka">Contraseña actual</label><input id="ka" type="password" autocomplete="current-password" required></div>
      <div class="campo"><label for="kn">Contraseña nueva</label><input id="kn" type="password" autocomplete="new-password" minlength="8" required><small>Mínimo 8 caracteres</small></div>
      <button class="btn pri big" type="submit">Guardar</button>
      <a href="#" id="olv" style="text-align:center;color:var(--acc);font-weight:600">No me acuerdo la actual</a>
    </form>`;
  document.getElementById('olv').addEventListener('click', async (e) => {
    e.preventDefault();
    vistaOlvide(st.yo?.usuario || (await api('/api/yo')).usuario);
  });
  document.getElementById('fk').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await postJson('/api/clave', { actual: document.getElementById('ka').value, nueva: document.getElementById('kn').value });
      toast('Contraseña cambiada');
      location.hash = '#/ajustes';
    } catch (err) {
      toast(err.message);
    }
  });
}

async function vistaCelu() {
  marcarTab('ajustes');
  clearInterval(st.timer);
  const n = await api('/api/nube');
  const volver = `<div class="top"><a class="icon-btn" href="#/ajustes" aria-label="Volver">${ICON.back}</a><h1>App en el celu</h1></div>`;
  if (n.conectada) {
    $app.innerHTML = `${volver}
      <div class="qr-box"><span class="estado ok" style="font-size:15px">✓ Activada</span>
      <p style="margin:0">Abrí este link en el celu (o en cualquier compu) y entrá con tu usuario <b>${esc(n.usuario)}</b> y tu contraseña:</p>
      <a class="codigo" style="font-size:17px;word-break:break-all" href="${esc(n.link)}" target="_blank" rel="noopener">${esc(n.link.replace('https://', ''))}</a>
      <img src="${esc(n.qr || '')}" alt="" style="width:180px;${n.qr ? '' : 'display:none'}">
      <ol class="pasos"><li>Escaneá el QR con la cámara del celu, o mandate el link por WhatsApp.</li>
      <li>En Chrome tocá <b>⋮ → Agregar a pantalla de inicio</b> y te queda el ícono como app.</li></ol>
      ${n.pendientes ? `<small style="color:var(--tx2)">Subiendo ${n.pendientes} comprobante(s)…</small>` : ''}
      ${n.error ? `<div class="warn">${esc(n.error)}</div>` : ''}</div>`;
    if (n.pendientes) st.timer = setInterval(() => location.hash === '#/ajustes/celu' && vistaCelu(), 6000);
    return;
  }
  $app.innerHTML = `${volver}
    <div class="qr-box"><p style="margin:0">Así ves tus comprobantes desde el celu, en cualquier lado, aunque la compu esté apagada. Es gratis.</p></div>
    <form class="form" id="fn"><div class="campo"><label for="kc">Escribí tu contraseña para activarla</label>
    <input id="kc" type="password" autocomplete="current-password" required><small>La misma con la que entrás acá. En el celu vas a usar el mismo usuario y contraseña.</small></div>
    <button class="btn pri big" type="submit">Activar</button></form>
    ${n.error ? `<div class="warn" style="margin:12px 16px">${esc(n.error)}</div>` : ''}`;
  document.getElementById('fn').addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = e.target.querySelector('button');
    b.disabled = true;
    b.textContent = 'Activando…';
    try {
      await postJson('/api/nube/conectar', { clave: document.getElementById('kc').value });
      toast('¡Listo! App del celu activada');
      vistaCelu();
    } catch (err) {
      toast(err.message);
      b.disabled = false;
      b.textContent = 'Activar';
    }
  });
}

// ---------- Cuenta corriente con un proveedor (cuánto le debés) ----------
const hoyDia = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const diaLargo = (d) => new Date(d + 'T12:00:00').toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: 'numeric' }).replace('.', '');
const textoSaldo = (n) => (n > 0 ? `Le debés ${plata(n)}` : n < 0 ? `A tu favor ${plata(-n)}` : 'Al día');
function hoja(titulo, cuerpo, { ok = 'Guardar', alOk }) {
  const fondo = document.createElement('div');
  fondo.className = 'hoja-fondo';
  fondo.innerHTML = `<form class="hoja" role="dialog" aria-label="${esc(titulo)}"><h2>${esc(titulo)}</h2>${cuerpo}
    <div class="hoja-acts"><button class="btn" type="button" data-cerrar>Cancelar</button><button class="btn pri" type="submit">${esc(ok)}</button></div></form>`;
  document.body.appendChild(fondo);
  const cerrar = () => fondo.remove();
  fondo.addEventListener('click', (e) => e.target === fondo && cerrar());
  fondo.querySelector('[data-cerrar]').addEventListener('click', cerrar);
  fondo.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = fondo.querySelector('[type=submit]');
    b.disabled = true;
    try {
      await alOk(fondo);
      cerrar();
    } catch (err) {
      b.disabled = false;
      toast(err.message);
    }
  });
  fondo.querySelector('input')?.focus();
  return fondo;
}
function hojaConfigDeuda(cuentaId, actual, alListo) {
  hoja(
    actual ? 'Cambiar el punto de partida' : 'Empezar la cuenta con el proveedor',
    `<label>¿Desde qué día empezás a contar?<input type="date" name="desde" value="${actual?.desde || hoyDia()}" max="${hoyDia()}" required></label>
     <label>¿Cuánto le debías ese día? <small>(0 si estabas al día)</small><input name="saldo" inputmode="decimal" placeholder="0" value="${actual ? actual.saldoInicial : ''}"></label>
     <p style="margin:0;font-size:13px;color:var(--tx2)">Las transferencias a esta cuenta desde ese día se restan solas.</p>`,
    {
      ok: actual ? 'Guardar' : 'Empezar',
      alOk: async (f) => {
        await postJson('/api/deuda/configurar', { cuenta: cuentaId, desde: f.querySelector('[name=desde]').value, saldoInicial: f.querySelector('[name=saldo]').value || 0 });
        alListo();
      },
    }
  );
}
async function vistaDeuda(cuentaId) {
  marcarTab('cuentas');
  clearInterval(st.timer);
  if (!st.cuentas.length) st.cuentas = (await api('/api/cuentas')).cuentas;
  const nombre = st.cuentas.find((c) => c.id === cuentaId)?.nombre || 'Cuenta';
  const volver = `#/c/${encodeURIComponent(cuentaId)}`;
  const e = await api('/api/deuda?cuenta=' + encodeURIComponent(cuentaId));
  const top = `<div class="top"><a class="icon-btn" href="${volver}" aria-label="Volver">${ICON.back}</a><h1>${esc(nombre)}</h1></div>`;
  if (!e.configurada) {
    $app.innerHTML = `${top}<div class="deuda-vacia">
      <p style="font-size:40px;margin:0">📒</p>
      <h2>Cuánto le debés a ${esc(nombre)}</h2>
      <p>Cargás lo que le comprás y la app resta sola lo que le transferiste. Así sabés siempre cuánto falta pagar.</p>
      <button class="btn pri big" id="dz-empezar">Empezar</button></div>`;
    document.getElementById('dz-empezar').addEventListener('click', () => hojaConfigDeuda(cuentaId, null, () => vistaDeuda(cuentaId)));
    return;
  }
  const filas = e.movimientos
    .map((m) =>
      m.tipo === 'compra'
        ? `<div class="mov compra"><div class="mov-b"><b>🛍️ Compra</b><small>${esc(diaLargo(m.dia))}${m.nota ? ' · ' + esc(m.nota) : ''}</small></div>
            <div class="mov-r"><span class="num">+ ${plata(m.monto)}</span><small>Saldo ${plata(m.saldo)}</small></div>
            <button class="icon-btn peligro" data-borrar-compra="${esc(m.id)}" aria-label="Borrar compra">${ICON.trash}</button></div>`
        : m.tipo === 'efectivo'
          ? `<div class="mov pago"><div class="mov-b"><b>💵 Pago en efectivo</b><small>${esc(diaLargo(m.dia))}${m.nota ? ' · ' + esc(m.nota) : ''}</small></div>
            <div class="mov-r"><span class="num">− ${plata(m.monto)}</span><small>Saldo ${plata(m.saldo)}</small></div>
            <button class="icon-btn peligro" data-borrar-compra="${esc(m.id)}" aria-label="Borrar pago en efectivo">${ICON.trash}</button></div>`
          : `<a class="mov pago" href="#/v/${esc(m.hash)}"><div class="mov-b"><b>💸 Transferencia</b><small>${esc(diaLargo(m.dia))}${m.nota ? ' · ' + esc(m.nota) : ''}</small></div>
            <div class="mov-r"><span class="num">− ${plata(m.monto)}</span><small>Saldo ${plata(m.saldo)}</small></div></a>`
    )
    .join('');
  $app.innerHTML = `${top}
    <div class="deuda-hero ${e.saldo > 0 ? 'debe' : 'ok'}"><small>Hoy</small><b class="num">${textoSaldo(e.saldo)}</b>
      <span>Desde el ${esc(diaLargo(e.desde))}: debías ${plata(e.saldoInicial)} + compraste ${plata(e.totalCompras)} − transferiste ${plata(e.totalPagos)}${e.totalEfectivo ? ` − efectivo ${plata(e.totalEfectivo)}` : ''}</span></div>
    <div class="sel-barra"><button class="btn pri" id="dz-compra">+ Compra</button><button class="btn pri" id="dz-efectivo">+ Pago en efectivo</button><button class="btn" id="dz-config">Cambiar inicio</button></div>
    <div class="movs">${filas || '<p class="empty">Todavía no hay compras ni transferencias desde esa fecha.</p>'}</div>
    <p style="text-align:center;padding:16px 0 28px"><button class="btn" id="dz-quitar" style="color:var(--tx2)">Dejar de llevar esta cuenta</button></p>`;
  document.getElementById('dz-compra').addEventListener('click', () =>
    hoja(
      'Cargar compra',
      `<label>Fecha<input type="date" name="fecha" value="${hoyDia()}" min="${e.desde}" max="${hoyDia()}" required></label>
       <label>Monto<input name="monto" inputmode="decimal" placeholder="Ej: 350000" required></label>
       <label>Nota <small>(opcional)</small><input name="nota" maxlength="120" placeholder="Ej: 28 shorts azul"></label>`,
      {
        alOk: async (f) => {
          await postJson('/api/deuda/compra', { cuenta: cuentaId, fecha: f.querySelector('[name=fecha]').value, importe: f.querySelector('[name=monto]').value, nota: f.querySelector('[name=nota]').value });
          toast('Compra cargada');
          vistaDeuda(cuentaId);
        },
      }
    )
  );
  document.getElementById('dz-efectivo').addEventListener('click', () =>
    hoja(
      'Pago en efectivo',
      `<label>Fecha<input type="date" name="fecha" value="${hoyDia()}" min="${e.desde}" max="${hoyDia()}" required></label>
       <label>Monto que le pagaste<input name="monto" inputmode="decimal" placeholder="Ej: 200000" required></label>
       <label>Nota <small>(opcional)</small><input name="nota" maxlength="120" placeholder="Ej: se lo di a Oscar en el local"></label>`,
      {
        alOk: async (f) => {
          await postJson('/api/deuda/compra', { cuenta: cuentaId, tipo: 'efectivo', fecha: f.querySelector('[name=fecha]').value, importe: f.querySelector('[name=monto]').value, nota: f.querySelector('[name=nota]').value });
          toast('Pago en efectivo cargado');
          vistaDeuda(cuentaId);
        },
      }
    )
  );
  document.getElementById('dz-config').addEventListener('click', () => hojaConfigDeuda(cuentaId, e, () => vistaDeuda(cuentaId)));
  document.getElementById('dz-quitar').addEventListener('click', async () => {
    if (!confirm(`¿Dejar de llevar la cuenta con ${nombre}? Se borran las compras cargadas (los comprobantes no se tocan).`)) return;
    await postJson('/api/deuda/quitar', { cuenta: cuentaId });
    location.hash = volver;
  });
  $app.querySelectorAll('[data-borrar-compra]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('¿Borrar este movimiento?')) return;
      await postJson('/api/deuda/borrar', { cuenta: cuentaId, id: b.dataset.borrarCompra });
      vistaDeuda(cuentaId);
    })
  );
}

// ---------- Avisos en el celu (notificaciones) ----------
const pushSoportado = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const b64aBytes = (b64) => {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
async function vistaAvisos() {
  marcarTab('ajustes');
  clearInterval(st.timer);
  const top = `<div class="top"><a class="icon-btn" href="#/ajustes" aria-label="Volver">${ICON.back}</a><h1>Avisos en el celu</h1></div>`;
  if (!pushSoportado()) {
    const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent);
    $app.innerHTML = `${top}<div class="deuda-vacia"><p style="font-size:40px;margin:0">🔔</p>
      <p>${iphone ? 'En iPhone, los avisos funcionan solo si la app está <b>en la pantalla de inicio</b>: abrila en Safari, tocá Compartir → <b>Agregar a inicio</b>, y después abrila desde ese ícono y volvé acá.' : 'Este navegador no permite avisos. Probá abrir la app con Chrome.'}</p></div>`;
    return;
  }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  let prefs = sub ? (await postJson('/api/avisos/estado', { endpoint: sub.endpoint })).prefs : null;
  if (sub && !prefs) {
    // el celu tenía permiso pero el servidor no lo conoce: se vuelve a anotar
    prefs = (await postJson('/api/avisos/suscribir', { sub: sub.toJSON(), prefs: { todos: true, revisar: true } })).prefs;
  }
  const activo = Boolean(sub && prefs && Notification.permission === 'granted');
  $app.innerHTML = `${top}
    <div class="form">
      <p style="margin:0 0 6px;color:var(--tx2)">Te llega un aviso al celu cuando entra un comprobante, aunque tengas la app cerrada. También te avisa si el WhatsApp se desconecta.</p>
      ${Notification.permission === 'denied' ? '<p class="motivo">Los avisos están bloqueados para esta app. Activalos en los ajustes del celu (Notificaciones) y volvé acá.</p>' : ''}
      ${
        activo
          ? `<label class="opc"><input type="radio" name="que" value="todos" ${prefs.todos ? 'checked' : ''}><span><b>Todos los comprobantes</b><small>Cada vez que entra uno (si entran varios juntos, llega un solo aviso)</small></span></label>
             <label class="opc"><input type="radio" name="que" value="revisar" ${!prefs.todos ? 'checked' : ''}><span><b>Solo los que hay que revisar</b><small>Los que no coinciden con ninguna cuenta</small></span></label>
             <button class="btn big" id="av-prueba">Mandarme un aviso de prueba</button>
             <button class="btn peligro big" id="av-off">Desactivar avisos en este celu</button>`
          : `<button class="btn pri big" id="av-on" ${Notification.permission === 'denied' ? 'disabled' : ''}>🔔 Activar avisos</button>`
      }
    </div>`;
  document.getElementById('av-on')?.addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    try {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('No se dio permiso para los avisos');
      const { clave } = await api('/api/avisos/clave');
      if (!clave) throw new Error('El servidor no tiene los avisos listos todavía');
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64aBytes(clave) });
      await postJson('/api/avisos/suscribir', { sub: sub.toJSON(), prefs: { todos: true, revisar: true } });
      toast('Avisos activados');
      vistaAvisos();
    } catch (e) {
      ev.target.disabled = false;
      toast(e.message);
    }
  });
  $app.querySelectorAll('[name=que]').forEach((r) =>
    r.addEventListener('change', async () => {
      await postJson('/api/avisos/suscribir', { sub: sub.toJSON(), prefs: { todos: r.value === 'todos', revisar: true } });
      toast('Listo');
    })
  );
  document.getElementById('av-prueba')?.addEventListener('click', async () => {
    try {
      await postJson('/api/avisos/prueba', { endpoint: sub.endpoint });
      toast('Aviso mandado: te tiene que llegar en unos segundos');
    } catch (e) {
      toast(e.message);
    }
  });
  document.getElementById('av-off')?.addEventListener('click', async () => {
    await postJson('/api/avisos/quitar', { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
    toast('Avisos desactivados en este celu');
    vistaAvisos();
  });
}
// al tocar un aviso, el service worker pide ir a esa pantalla
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.ir) location.hash = e.data.ir;
});

// ---------- Compartir (a WhatsApp del proveedor, etc.) ----------
// El celu solo deja compartir algunos tipos (jpg, png, webp, gif, pdf) y con el nombre bien puesto:
// se mira el contenido real del archivo para no depender de lo que dijo WhatsApp
const TIPOS_OK = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf' };
async function tipoReal(blob, mime) {
  const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const txt = String.fromCharCode(...b);
  if (txt.startsWith('%PDF')) return 'application/pdf';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && txt.slice(1, 4) === 'PNG') return 'image/png';
  if (txt.startsWith('RIFF') && txt.slice(8, 12) === 'WEBP') return 'image/webp';
  if (txt.startsWith('GIF8')) return 'image/gif';
  const m = String(mime || '').split(';')[0].trim().toLowerCase().replace('image/jpg', 'image/jpeg');
  return TIPOS_OK[m] ? m : 'image/jpeg';
}
// Los PDF se pasan a foto (JPG): algunos celus (Android) no dejan compartir PDF, y así llegan como foto
let pdfjs = null;
async function pdfAJpg(blob) {
  if (!pdfjs) {
    pdfjs = await import('./pdf.min.mjs?v=4.10.38');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs?v=4.10.38', location.href).href;
  }
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  const paginas = [];
  for (let n = 1; n <= Math.min(doc.numPages, 4); n++) {
    const pag = await doc.getPage(n);
    const base = pag.getViewport({ scale: 1 });
    const vp = pag.getViewport({ scale: Math.min(3, 1400 / base.width) });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    await pag.render({ canvasContext: ctx, viewport: vp }).promise;
    paginas.push(c);
  }
  // si tiene varias páginas, van una debajo de la otra en la misma foto
  const out = document.createElement('canvas');
  out.width = Math.max(...paginas.map((c) => c.width));
  out.height = paginas.reduce((t, c) => t + c.height, 0);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, out.width, out.height);
  let y = 0;
  for (const c of paginas) {
    ctx.drawImage(c, 0, y);
    y += c.height;
  }
  return new Promise((ok, mal) => out.toBlob((b) => (b ? ok(b) : mal(new Error('No se pudo pasar el PDF a foto'))), 'image/jpeg', 0.9));
}
async function archivoDe(i) {
  let blob = await blobArch(i.hash);
  let tipo = await tipoReal(blob, i.mime);
  if (tipo === 'application/pdf') {
    try {
      blob = await pdfAJpg(blob);
      tipo = 'image/jpeg';
    } catch {
      /* si no se puede, se manda el PDF como está */
    }
  }
  const nombre = `comprobante_${String(Math.round(i.monto ?? 0) || 'sin-monto')}_${i.hash.slice(0, 6).replace(/[^a-z0-9]/gi, '')}.${TIPOS_OK[tipo]}`;
  return new File([blob], nombre, { type: tipo });
}
// Anota en el programa cuáles se compartieron (carpeta "Enviados"); si falla, no molesta
function marcarEnviados(hashes) {
  if (!hashes?.length || NUBE) return;
  postJson('/api/enviados', { hashes }).catch(() => {});
}
async function compartirArchivos(archivos, hashes) {
  if (navigator.canShare && navigator.canShare({ files: archivos })) {
    await navigator.share({ files: archivos });
    marcarEnviados(hashes);
    return;
  }
  // Sin "compartir" (ej: compu, o http sin candado): se descargan
  for (const f of archivos) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f);
    a.download = f.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    await new Promise((r) => setTimeout(r, 300));
  }
  toast(archivos.length === 1 ? 'Descargado. Para compartir directo, abrí la app desde el celu.' : `Descargados ${archivos.length}. Para compartir directo, abrí la app desde el celu.`);
}
async function compartir(i) {
  try {
    await compartirArchivos([await archivoDe(i)], [i.hash]);
  } catch (e) {
    if (e.name !== 'AbortError') toast('No se pudo compartir: ' + e.message);
  }
}

// ---------- Elegir varios comprobantes de una cuenta y compartirlos juntos ----------
// Android (Chrome) deja compartir hasta 10 archivos por vez; el iPhone, todos juntos
const ES_IPHONE = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const MAX_COMPARTIR = ES_IPHONE ? Infinity : 10;
const sel = { cuenta: null, hashes: new Set(), archivos: new Map() };
function prepararArchivo(i) {
  if (!sel.archivos.has(i.hash)) sel.archivos.set(i.hash, archivoDe(i).catch((e) => (sel.archivos.delete(i.hash), Promise.reject(e))));
  return sel.archivos.get(i.hash);
}
function salirSeleccion() {
  sel.cuenta = null;
  sel.hashes.clear();
  sel.archivos.clear();
}
function filaSel(i) {
  const on = sel.hashes.has(i.hash);
  return `<label class="sel-fila ${on ? 'on' : ''}"><input type="checkbox" data-sel="${i.hash}" ${on ? 'checked' : ''}>
    <span class="sel-b"><span class="monto num">${plata(i.monto, i.moneda)}</span><span class="who">${esc(i.pagador || i.remitente || 'Pagador sin identificar')}</span>${i.enviado ? `<span class="marca env">📤 Enviado ${fechaCorta(i.enviado)}</span>` : ''}</span>
    <span class="sel-f">${fechaCorta(i.ts)}</span></label>`;
}
function engancharSeleccion(items, cuentaId) {
  const conArchivo = items.filter((i) => i.tiene_archivo);
  const $btn = document.getElementById('sel-compartir');
  let listo = null; // archivos ya preparados, esperando un toque para compartir
  let tanda = null; // si son más de 10, se mandan de a 10: los que faltan
  let ultimos = null; // los últimos archivos que se intentaron mandar
  let listoHashes = null; // de qué comprobantes son esos archivos
  let reintento = false;
  const actualizar = () => {
    const n = sel.hashes.size;
    // arriba: cuántos van elegidos y cuánto suman
    const elegidos = conArchivo.filter((i) => sel.hashes.has(i.hash));
    const suma = elegidos.reduce((t, i) => t + (i.monto || 0), 0);
    const $res = document.getElementById('resumen-lista');
    if ($res) $res.innerHTML = n ? `<b>${n} de ${conArchivo.length}</b> elegido${n === 1 ? '' : 's'} · <b>${plata(suma)}</b>` : `Ninguno elegido · ${conArchivo.length} en total`;
    listo = null;
    tanda = null;
    $btn.disabled = !n;
    $btn.innerHTML = `${ICON.share}Compartir ${n ? `(${n})` : ''}`;
    document.getElementById('sel-todos').textContent = n === conArchivo.length && n ? 'Ninguno' : 'Todos';
  };
  $app.querySelectorAll('[data-sel]').forEach((c) =>
    c.addEventListener('change', () => {
      const i = items.find((x) => x.hash === c.dataset.sel);
      if (c.checked) {
        sel.hashes.add(i.hash);
        prepararArchivo(i).catch(() => {});
      } else sel.hashes.delete(i.hash);
      c.closest('.sel-fila').classList.toggle('on', c.checked);
      actualizar();
    })
  );
  document.getElementById('sel-todos').addEventListener('click', () => {
    const todos = sel.hashes.size !== conArchivo.length || !sel.hashes.size;
    sel.hashes.clear();
    if (todos) for (const i of conArchivo) {
      sel.hashes.add(i.hash);
      prepararArchivo(i).catch(() => {});
    }
    vistaLista(cuentaId, true);
  });
  document.getElementById('sel-cancelar').addEventListener('click', () => {
    salirSeleccion();
    vistaLista(cuentaId, true);
  });
  const textoTanda = () => {
    const faltan = tanda.length;
    $btn.innerHTML = `${ICON.share}Mandar los que faltan (${faltan})`;
  };
  $btn.addEventListener('click', async () => {
    try {
      if (listo) {
        const a = listo;
        const ah = listoHashes;
        listo = null;
        await compartirArchivos(a, ah);
        reintento = false;
        if (tanda?.length) textoTanda();
        else actualizar();
        return;
      }
      // en el orden de la lista; si son más de 10, de a 10 por vez
      if (!tanda?.length) tanda = conArchivo.filter((i) => sel.hashes.has(i.hash));
      const estos = tanda.slice(0, MAX_COMPARTIR);
      tanda = tanda.slice(MAX_COMPARTIR);
      $btn.disabled = true;
      $btn.textContent = 'Preparando…';
      const t0 = Date.now();
      const archivos = await Promise.all(estos.map(prepararArchivo));
      ultimos = archivos;
      listoHashes = estos.map((i) => i.hash);
      $btn.disabled = false;
      if (Date.now() - t0 < 1500) {
        await compartirArchivos(archivos, listoHashes); // ya estaban listos: se comparte enseguida
        if (tanda.length) {
          textoTanda();
          toast(`Mandados ${archivos.length}. Tocá de nuevo para mandar los otros ${tanda.length}.`);
        } else actualizar();
      } else {
        // tardó en bajarlos: el celu pide un toque nuevo para abrir "compartir"
        listo = archivos;
        $btn.innerHTML = `${ICON.share}Listo: tocá para compartir (${archivos.length})`;
      }
    } catch (e) {
      $btn.disabled = false;
      if (e.name === 'AbortError') return actualizar();
      if (e.name === 'NotAllowedError' && ultimos && !reintento) {
        // a veces el celu pide un toque nuevo: se deja todo listo para volver a tocar
        reintento = true;
        listo = ultimos;
        $btn.innerHTML = `${ICON.share}Tocá de nuevo para compartir (${ultimos.length})`;
        return;
      }
      reintento = false;
      tanda = null;
      const det = (ultimos || []).map((f) => `${f.name.split('.').pop()} ${Math.round(f.size / 1024)}KB ${f.type}`).join(', ');
      toast(`No se pudo compartir: ${e.message} (v${VERSION_APP}${det ? ' · ' + det : ''})`);
      actualizar();
    }
  });
  actualizar();
}

// ---------- Router ----------
// Si hay una versión nueva publicada, recarga sola (el celu a veces se queda con la vieja guardada)
const VERSION_APP = '55';
(async () => {
  try {
    const v = (await (await fetch('version.txt?t=' + Date.now(), { cache: 'no-store' })).text()).trim();
    if (/^\d+$/.test(v) && v !== VERSION_APP && sessionStorage.getItem('recargado') !== v) {
      sessionStorage.setItem('recargado', v);
      if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
      const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
      for (const r of regs) await r.update().catch(() => {});
      location.reload();
    }
  } catch {
    /* sin internet: sigue con lo que tiene */
  }
})();
let cargaNube = null;
async function router() {
  const h = location.hash.replace(/^#/, '') || '/';
  try {
    if (NUBE) {
      if (!cargaNube) {
        $app.innerHTML = '<div class="skel" style="height:220px;margin:0;border-radius:0 0 28px 28px"></div><div class="skel"></div>';
        cargaNube = new Promise((ok, mal) => {
          const s = document.createElement('script');
          s.src = 'nube-web.js?v=55';
          s.onload = () => window.nubeListo.then(ok, mal);
          s.onerror = () => mal(new Error('Sin internet'));
          document.head.appendChild(s);
        });
      }
      await cargaNube;
    }
    if (!st.yo) st.yo = await api('/api/yo').catch(() => null);
    const navF = document.getElementById('nav-fact');
    if (navF) navF.hidden = !st.yo?.modulos?.facturas;
    if (h === '/') await vistaResumen();
    else if (h === '/facturas' || h === '/facturas/hechas') await vistaFacturas(h === '/facturas/hechas' ? 'facturada' : 'pendiente');
    else if (h.startsWith('/f/')) await vistaFactura(decodeURIComponent(h.slice(3)));
    else if (h === '/cuentas') await vistaCuentas();
    else if (h === '/cierre' || h.startsWith('/cierre/')) await vistaCierre(h.slice(8) || null);
    else if (h === '/todos') await vistaTodos();
    else if (h === '/ajustes') await vistaAjustes();
    else if (h === '/ajustes/whatsapp') await vistaWhatsApp();
    else if (h === '/ajustes/cuentas') await vistaMisCuentas();
    else if (h === '/ajustes/clave') vistaClave();
    else if (h === '/ajustes/celu') await vistaCelu();
    else if (h === '/ajustes/usuarios') await vistaUsuarios();
    else if (h === '/ajustes/grupos') await vistaGrupos();
    else if (h === '/ajustes/avisos') await vistaAvisos();
    else if (h.startsWith('/d/')) await vistaDeuda(decodeURIComponent(h.slice(3)));
    else if (h === '/ajustes/claves') await vistaClaves();
    else if (h === '/ajustes/registro') await vistaRegistro();
    else if (h === '/ajustes/actualizacion') await vistaActualizacion();
    else if (h.startsWith('/ajustes/cuenta/')) await vistaEditarCuenta(decodeURIComponent(h.slice(16)));
    else if (h.startsWith('/c/')) await vistaLista(decodeURIComponent(h.slice(3)));
    else if (h.startsWith('/v/')) await vistaDetalle(decodeURIComponent(h.slice(3)));
    else location.hash = '#/';
    window.scrollTo(0, 0);
  } catch (e) {
    if (e.login) await vistaLogin();
    else $app.innerHTML = `<p class="empty">No se pudo cargar: ${esc(e.message)}<br><br><button class="btn" onclick="location.reload()">Reintentar</button></p>`;
  }
}
window.addEventListener('hashchange', router);

// ---------- Aviso si WhatsApp o el programa dejan de funcionar (se ve en todas las pantallas) ----------
const alertaWA = { desde: {} };
async function chequearWA() {
  let el = document.getElementById('alerta-wa');
  if (!el) {
    el = document.createElement('a');
    el.id = 'alerta-wa';
    el.href = '#/ajustes/whatsapp';
    $app.parentNode.insertBefore(el, $app);
  }
  const yo = st.yo ? await api('/api/yo').catch(() => null) : null;
  if (!yo) {
    el.style.display = 'none';
    return;
  }
  const e = yo.whatsapp;
  const ahora = Date.now();
  for (const k of Object.keys(alertaWA.desde)) if (k !== e) delete alertaWA.desde[k];
  alertaWA.desde[e] ||= ahora;
  const hace = ahora - alertaWA.desde[e];
  let txt = '';
  if (e === 'sin vincular' || e === 'esperando vinculación') txt = 'WhatsApp desconectado: no están entrando comprobantes. Tocá para vincularlo.';
  else if ((e === 'reconectando' || e === 'conectando') && hace > 3 * 60 * 1000) txt = 'WhatsApp no se puede conectar. Fijate que el celu tenga internet.';
  else if (e === 'compu apagada') txt = 'El programa no responde: no están entrando comprobantes nuevos.';
  let clave = e;
  const u = NUBE ? yo.usoNube : null; // Firebase solo importa en la app que lee de Firebase
  if (u && e === 'compu apagada' && u.escrituras >= 0.9 * (u.limiteEscrituras || 20000)) {
    txt = 'Se usó todo lo gratis de Firebase de hoy: los comprobantes nuevos se ven en la app a partir de las 5 am.';
    clave = 'fb-agotado-' + u.dia;
  } else if (!txt && u) {
    const pct = Math.round((u.escrituras / (u.limiteEscrituras || 20000)) * 100);
    if (u.agotado) {
      txt = 'Se usó todo lo gratis de Firebase de hoy: los comprobantes nuevos se ven en la app a partir de las 5 am.';
      clave = 'fb-agotado-' + u.dia;
    } else if (pct >= 70) {
      txt = `Firebase: ya se usó el ${pct}% de lo gratis de hoy (${u.escrituras.toLocaleString('es-AR')} de ${(u.limiteEscrituras || 20000).toLocaleString('es-AR')}). Se renueva a las 5 am.`;
      clave = 'fb-' + (pct >= 90 ? 90 : 70) + '-' + u.dia;
    }
  }
  let cerrado = '';
  try {
    cerrado = sessionStorage.getItem('alerta-cerrada') || '';
  } catch {
    /* sin guardar */
  }
  if (!txt || cerrado === clave) {
    el.style.display = 'none';
  } else {
    el.style.display = 'flex';
    el.innerHTML = `<span>${esc(txt)}</span><button class="x" aria-label="Cerrar aviso">×</button>`;
    el.querySelector('.x').addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      try {
        sessionStorage.setItem('alerta-cerrada', clave);
      } catch {
        /* sin guardar */
      }
      el.style.display = 'none';
    });
  }
  document.title = document.title.replace(/^⚠️ /, '');
}
setInterval(() => chequearWA().catch(() => {}), 30000);
setTimeout(() => chequearWA().catch(() => {}), 4000);

// ---------- Cierre del día: cuánto entró en cada cuenta un día ----------
async function vistaCierre(dia) {
  marcarTab('resumen');
  const hoy = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
  dia = /^\d{4}-\d{2}-\d{2}$/.test(dia || '') ? dia : hoy;
  const r = await api('/api/comprobantes?periodo=' + dia);
  const items = (r.items || []).filter((i) => !i.descartado);
  const grupos = new Map();
  for (const i of items) {
    const k = i.revisar ? '__rev' : i.cuenta_id;
    if (!grupos.has(k)) grupos.set(k, { nombre: i.revisar ? 'Para revisar (sin cuenta)' : i.cuenta, items: [], total: 0 });
    const g = grupos.get(k);
    g.items.push(i);
    g.total += i.monto || 0;
  }
  const lista = [...grupos.entries()].sort((a, b) => (a[0] === '__rev') - (b[0] === '__rev') || b[1].total - a[1].total);
  const total = items.filter((i) => !i.revisar).reduce((t, i) => t + (i.monto || 0), 0);
  const fechaLinda = new Date(dia + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
  const hora = (ts) => new Date(ts).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Argentina/Buenos_Aires' });
  const avisos = (i) => (i.duplicado ? ' ⚠️ repetido' : '') + (i.aviso && /Comprobante del|posterior/.test(i.aviso) ? ' ⚠️ otra fecha' : '');
  $app.innerHTML = `<div class="top"><button class="btn" id="volver">‹ Volver</button><h1>Cierre del día</h1></div>
    <div style="padding:8px 16px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <input type="date" id="dia" value="${dia}" max="${hoy}" style="font-size:16px;padding:8px;border-radius:10px;border:1px solid #ccc">
      <button class="btn pri" id="copiar">Copiar resumen</button></div>
    <div class="ok-box" style="margin:8px 16px"><b style="font-size:1.4em">${plata(total)}</b><br><small>${esc(fechaLinda[0].toUpperCase() + fechaLinda.slice(1))} · ${items.length} comprobante(s)</small></div>
    ${lista
      .map(
        ([k, g]) => `<section style="margin:12px 16px"><div class="sec" style="padding:0"><h2>${esc(g.nombre)}</h2><b>${plata(g.total)}</b></div>
        ${g.items
          .sort((a, b) => (a.ts < b.ts ? -1 : 1))
          .map((i) => `<a href="#/v/${i.hash}" style="display:flex;justify-content:space-between;gap:8px;padding:8px 0;border-bottom:1px solid #eee;color:inherit;text-decoration:none"><span>${hora(i.ts)} · ${esc(i.pagador || i.remitente || 'Sin nombre')}<small style="color:#b3261e">${avisos(i)}</small></span><span class="num">${plata(i.monto, i.moneda)}</span></a>`)
          .join('')}</section>`
      )
      .join('') || '<p class="empty">Ese día no llegaron comprobantes.</p>'}`;
  document.getElementById('volver').addEventListener('click', () => (location.hash = '#/'));
  document.getElementById('dia').addEventListener('change', (e) => (location.hash = '#/cierre/' + e.target.value));
  document.getElementById('copiar').addEventListener('click', async () => {
    const txt = [`Cierre del ${dia.split('-').reverse().join('/')}`, ...lista.map(([, g]) => `${g.nombre}: ${plata(g.total)} (${g.items.length})`), `TOTAL: ${plata(total)}`].join('\n');
    try {
      if (navigator.share && esCelu()) await navigator.share({ text: txt });
      else {
        await navigator.clipboard.writeText(txt);
        toast('Resumen copiado');
      }
    } catch {
      /* cancelado */
    }
  });
}
// En la nube los datos llegan solos: refrescar la pantalla de resumen/listas cuando cambian
window.addEventListener('nube-cambio', () => {
  const h = location.hash.replace(/^#/, '') || '/';
  if (h === '/' ) vistaResumen(true).catch(() => {});
  else if (h.startsWith('/c/')) vistaLista(decodeURIComponent(h.slice(3)), true).catch(() => {});
  else if (h === '/facturas' || h === '/facturas/hechas') vistaFacturas(h === '/facturas' ? 'pendiente' : 'facturada', true).catch(() => {});
});
router();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
