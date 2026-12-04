// Nube (Firebase): sube los comprobantes para verlos desde el celu con un link,
// y recibe pedidos desde la app web (releer, vincular WhatsApp, asignar, cuentas).
// Habla con Firebase por internet (REST), sin librerías extra.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import QRCode from 'qrcode';

export const FB = {
  apiKey: 'AIzaSyBEGW7kHyvEJIXu3csVYfibX3iDy55rZR8',
  projectId: 'nayes-comprobantes',
};
export const DOMINIO = '@nayes.local';
const DOCS = `https://firestore.googleapis.com/v1/projects/${FB.projectId}/databases/(default)/documents`;
const MAX_DOC = 950 * 1024; // un documento de Firestore aguanta ~1 MB

// ---------- Conversión de datos a formato Firestore ----------
function aValor(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(aValor) } };
  if (typeof v === 'object') return { mapValue: { fields: aCampos(v) } };
  return { stringValue: String(v) };
}
function aCampos(o) {
  const f = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) f[k] = aValor(v);
  return f;
}
function deValor(v) {
  if (!v) return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(deValor);
  if ('mapValue' in v) return deCampos(v.mapValue.fields || {});
  return null;
}
function deCampos(f) {
  const o = {};
  for (const [k, v] of Object.entries(f || {})) o[k] = deValor(v);
  return o;
}

// ---------- Sesión de cada espacio ----------
const archivoSesion = (esp) => path.join(esp.dir, 'nube.json');

async function postJson(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error?.message || 'Error ' + r.status), { codigo: j.error?.message });
  return j;
}

const MENSAJES = {
  EMAIL_EXISTS: 'Ese usuario ya existe en la nube con otra contraseña',
  INVALID_LOGIN_CREDENTIALS: 'Usuario o contraseña incorrectos',
  INVALID_PASSWORD: 'Contraseña incorrecta',
  'WEAK_PASSWORD : Password should be at least 6 characters': 'La contraseña necesita al menos 6 caracteres',
  TOO_MANY_ATTEMPTS_TRY_LATER: 'Demasiados intentos, esperá unos minutos',
};
const traducir = (e) => new Error(MENSAJES[e.codigo] || e.message);

// Conecta el espacio con su cuenta de la nube: entra, y si la cuenta no existe la crea.
export async function conectar(esp, usuario, clave) {
  const email = String(usuario).trim().toLowerCase() + DOMINIO;
  let r;
  try {
    r = await postJson(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FB.apiKey}`, { email, password: clave, returnSecureToken: true });
  } catch (e) {
    if (e.codigo !== 'INVALID_LOGIN_CREDENTIALS' && e.codigo !== 'EMAIL_NOT_FOUND') throw traducir(e);
    try {
      r = await postJson(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${FB.apiKey}`, { email, password: clave, returnSecureToken: true });
    } catch (e2) {
      throw traducir(e2.codigo === 'EMAIL_EXISTS' ? e : e2);
    }
  }
  const s = { usuario: String(usuario).trim().toLowerCase(), uid: r.localId, refreshToken: r.refreshToken, idToken: r.idToken, vence: Date.now() + Number(r.expiresIn || 3600) * 1000 };
  esp.nube = s;
  await fsp.writeFile(archivoSesion(esp), JSON.stringify({ usuario: s.usuario, uid: s.uid, refreshToken: s.refreshToken }), { mode: 0o600 });
  esp.nubeSubidos = null; // fuerza subir todo de nuevo
  return s;
}

export async function cargarSesion(esp) {
  try {
    const s = JSON.parse(await fsp.readFile(archivoSesion(esp), 'utf8'));
    if (s.uid && s.refreshToken) esp.nube = { ...s, idToken: null, vence: 0 };
  } catch {
    /* sin nube */
  }
}

export async function desconectar(esp) {
  esp.nube = null;
  await fsp.rm(archivoSesion(esp), { force: true }).catch(() => {});
}

async function token(esp) {
  const s = esp.nube;
  if (!s) throw new Error('Sin nube');
  if (s.idToken && s.vence - Date.now() > 5 * 60 * 1000) return s.idToken;
  const r = await fetch(`https://securetoken.googleapis.com/v1/token?key=${FB.apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: s.refreshToken }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (['TOKEN_EXPIRED', 'USER_DISABLED', 'USER_NOT_FOUND', 'INVALID_REFRESH_TOKEN'].includes(j.error?.message)) {
      esp.nubeError = 'Hay que volver a conectar la nube (entrá de nuevo con tu contraseña)';
      await desconectar(esp);
    }
    throw new Error(j.error?.message || 'No se pudo renovar la sesión de la nube');
  }
  s.idToken = j.id_token;
  s.refreshToken = j.refresh_token || s.refreshToken;
  s.vence = Date.now() + Number(j.expires_in || 3600) * 1000;
  return s.idToken;
}

async function pedir(esp, metodo, ruta, cuerpo) {
  const t = await token(esp);
  const r = await fetch(`${DOCS}/espacios/${esp.nube.uid}/${ruta}`, {
    method: metodo,
    headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  if (r.status === 404 && metodo === 'GET') return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Nube ${r.status}: ${j.error?.message || ''}`);
  return j;
}
const guardarDoc = (esp, ruta, datos) => pedir(esp, 'PATCH', ruta, { fields: aCampos(datos) });
async function leerDoc(esp, ruta) {
  const j = await pedir(esp, 'GET', ruta);
  return j ? deCampos(j.fields) : null;
}
async function listar(esp, coleccion) {
  const j = await pedir(esp, 'GET', `${coleccion}?pageSize=100`);
  return (j?.documents || []).map((d) => ({ id: d.name.split('/').pop(), ...deCampos(d.fields) }));
}
const borrarDoc = (esp, ruta) => pedir(esp, 'DELETE', ruta);

// ---------- Subidas ----------
function vista(c) {
  const d = c.datos || {};
  return {
    hash: c.hash,
    ts: c.ts,
    ms: new Date(c.ts).getTime() || Date.now(),
    destino: c.destino || 'desconocidos',
    motivo: c.motivo || null,
    aviso: c.aviso || null,
    duplicado: c.duplicado || null,
    monto: typeof d.monto === 'number' ? d.monto : null,
    moneda: d.moneda || 'ARS',
    fecha_hora: d.fecha_hora || null,
    pagador: d.pagador || d.origen_detectado?.titular || null,
    origen: d.origen_detectado || null,
    receptor: d.receptor_detectado || null,
    numero_operacion: d.numero_operacion || null,
    remitente: c.remitente || null,
    mime: c.mime || (String(c.rutaLocal || '').endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
    tiene_archivo: false,
  };
}

async function archivoParaNube(c) {
  if (!c.rutaLocal) return null;
  const buf = await fsp.readFile(c.rutaLocal).catch(() => null);
  if (!buf) return null;
  const esPdf = String(c.rutaLocal).toLowerCase().endsWith('.pdf') || c.mime === 'application/pdf';
  if (esPdf) {
    if (buf.length * 1.34 > MAX_DOC) return null;
    return { mime: 'application/pdf', b64: buf.toString('base64') };
  }
  for (const [ancho, calidad] of [[1400, 75], [1000, 65], [800, 55]]) {
    const out = await sharp(buf).rotate().resize({ width: ancho, height: ancho * 2, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: calidad }).toBuffer();
    if (out.length * 1.34 < MAX_DOC) return { mime: 'image/jpeg', b64: out.toString('base64') };
  }
  return null;
}

export async function subirComprobante(esp, hash) {
  if (!esp.nube) return;
  const c = esp.comprobantes.get(hash);
  if (!c) return;
  const v = vista(c);
  esp.nubeSubidos ||= new Set();
  if (!esp.nubeArchivos) esp.nubeArchivos = new Set();
  if (!esp.nubeArchivos.has(hash)) {
    const a = await archivoParaNube(c).catch(() => null);
    if (a) {
      await guardarDoc(esp, `archivos/${hash}`, a);
      esp.nubeArchivos.add(hash);
    }
  }
  v.tiene_archivo = esp.nubeArchivos.has(hash);
  if (!v.tiene_archivo && v.mime !== 'application/pdf') v.mime = c.mime;
  await guardarDoc(esp, `comprobantes/${hash}`, v);
  esp.nubeSubidos.add(hash);
}

export async function subirCuentas(esp) {
  if (!esp.nube) return;
  const actualizado = esp.cfg.cuentasActualizado || Date.now();
  await guardarDoc(esp, 'datos/cuentas', {
    actualizado,
    cuentas: esp.cuentasCfg.cuentas.map((c) => ({ id: c.id, nombre: c.nombre, pistas: c.pistas })),
  });
  esp.nubeCuentasVistas = actualizado;
}

let ultimoEstado = new Map();
let estadoExtra = () => ({});
let moduloFacturas = null;
let detenida = false;
export function detener() {
  detenida = true;
}
async function subirEstado(esp, extra = {}) {
  extra = { ...estadoExtra(esp), ...extra };
  const qrId = esp.qr ? esp.qr.slice(-24) : null;
  const firma = JSON.stringify([esp.estado, qrId, esp.codigo, esp.error, esp.cfg.whatsapp_numero, extra]);
  const prev = ultimoEstado.get(esp.id);
  // se re-sube cada 60 s aunque no cambie, para que la app sepa que la compu está prendida
  if (prev && prev.firma === firma && Date.now() - prev.ts < 60 * 1000) return;
  const qr = esp.qr ? await QRCode.toDataURL(esp.qr, { width: 360, margin: 2 }) : null;
  await guardarDoc(esp, 'datos/estado', {
    estado: esp.estado,
    qr,
    qrId,
    codigo: esp.codigo || null,
    error: esp.error || null,
    numero: esp.cfg.whatsapp_numero || '',
    visto: Date.now(),
    compu: os.hostname(),
    ...extra,
  });
  ultimoEstado.set(esp.id, { firma, ts: Date.now() });
}

// ---------- Ciclo: sube lo pendiente y atiende los pedidos de la app ----------
export function iniciar({ espacios, log, acciones, intervalo = 6000, extraEstado = () => ({}), facturas = null }) {
  estadoExtra = extraEstado;
  moduloFacturas = facturas;
  let corriendo = false;
  const vuelta = async () => {
    if (corriendo || detenida) return;
    corriendo = true;
    try {
      for (const esp of espacios.values()) {
        if (!esp.nube) continue;
        try {
          await sincronizar(esp, { log, acciones });
          esp.nubeError = null;
        } catch (e) {
          if (esp.nubeError !== e.message) log.warn(`[${esp.id}] Nube: ${e.message}`);
          esp.nubeError = e.message;
        }
      }
    } finally {
      corriendo = false;
    }
  };
  setInterval(vuelta, intervalo);
  setTimeout(vuelta, 2000);
}

async function sincronizar(esp, { log, acciones }) {
  // 1) Primera vez: subir todo lo que ya había (los últimos 60 días)
  if (!esp.nubeSubidos) {
    esp.nubeSubidos = new Set();
    esp.nubeArchivos = new Set();
    const remotas = await leerDoc(esp, 'datos/cuentas');
    const local = esp.cfg.cuentasActualizado || 0;
    if (remotas && (remotas.actualizado || 0) > local && Array.isArray(remotas.cuentas)) {
      await acciones.cuentasDesdeNube(esp, remotas);
      esp.nubeCuentasVistas = remotas.actualizado;
    } else {
      if (!esp.cfg.cuentasActualizado && esp.cuentasCfg.cuentas.length) esp.cfg.cuentasActualizado = Date.now();
      await subirCuentas(esp);
    }
    esp.nubePendientes = new Set(
      [...esp.comprobantes.values()].filter((c) => Date.now() - new Date(c.ts).getTime() < 60 * 864e5).map((c) => c.hash)
    );
    log.info(`[${esp.id}] ☁️ Nube conectada: subiendo ${esp.nubePendientes.size} comprobante(s)`);
  }
  // 2) Comprobantes pendientes (de a 5 por vuelta)
  let n = 0;
  for (const h of esp.nubePendientes || []) {
    await subirComprobante(esp, h);
    esp.nubePendientes.delete(h);
    if (++n >= 5) break;
  }
  // 2b) Facturas (cada ~30 s, o enseguida si hubo un cambio)
  await sincronizarFacturas(esp, log).catch((e) => {
    if (esp.nubeFactErr !== e.message) log.warn(`[${esp.id}] Nube/Facturas: ${e.message}`);
    esp.nubeFactErr = e.message;
  });
  // 2c) Cuándo se usó por última vez la app del celu (para el panel del administrador)
  if (!esp.nubeVistoLeido || Date.now() - esp.nubeVistoLeido > 5 * 60 * 1000) {
    esp.nubeVistoLeido = Date.now();
    const v = await leerDoc(esp, 'datos/visto').catch(() => null);
    if (v?.ms) esp.ultimoUsoNube = v.ms;
  }
  // 3) Estado de WhatsApp (QR incluido)
  await subirEstado(esp);
  // 4) Cuentas cambiadas desde la app web
  const remotas = await leerDoc(esp, 'datos/cuentas');
  if (remotas && (remotas.actualizado || 0) > (esp.nubeCuentasVistas || 0) && (remotas.actualizado || 0) > (esp.cfg.cuentasActualizado || 0)) {
    await acciones.cuentasDesdeNube(esp, remotas);
    esp.nubeCuentasVistas = remotas.actualizado;
    log.info(`[${esp.id}] Cuentas actualizadas desde la app`);
  }
  // 5) Pedidos de la app web
  const pedidos = await listar(esp, 'pedidos');
  for (const p of pedidos) {
    if (!p.hecho && p.enCurso) {
      // quedó a medias porque el programa se reinició: no se repite solo
      await guardarDoc(esp, `pedidos/${p.id}`, { ...p, id: undefined, hecho: true, resultado: { ok: false, error: 'Se interrumpió. Probá de nuevo.' } });
      continue;
    }
    if (p.hecho) {
      if (Date.now() - (p.creado || 0) > 10 * 60 * 1000) await borrarDoc(esp, `pedidos/${p.id}`).catch(() => {});
      continue;
    }
    let resultado;
    await guardarDoc(esp, `pedidos/${p.id}`, { ...p, id: undefined, enCurso: Date.now() });
    try {
      resultado = { ok: true, ...((await acciones.pedido(esp, p)) || {}) };
    } catch (e) {
      resultado = { ok: false, error: e.message };
    }
    await guardarDoc(esp, `pedidos/${p.id}`, { ...p, id: undefined, hecho: true, resultado });
    await subirEstado(esp, {});
  }
}

export function marcarPendiente(esp, hash) {
  if (!esp.nube) return;
  esp.nubePendientes ||= new Set();
  esp.nubePendientes.add(hash);
}

export const estadoNube = (esp) => ({ conectada: Boolean(esp.nube), usuario: esp.nube?.usuario || null, error: esp.nubeError || null, pendientes: esp.nubePendientes?.size || 0 });

export const existeSesion = (esp) => fs.existsSync(archivoSesion(esp));

export async function cambiarClave(esp, nueva) {
  const t = await token(esp);
  const r = await postJson(`https://identitytoolkit.googleapis.com/v1/accounts:update?key=${FB.apiKey}`, { idToken: t, password: nueva, returnSecureToken: true });
  esp.nube.idToken = r.idToken;
  esp.nube.refreshToken = r.refreshToken || esp.nube.refreshToken;
  esp.nube.vence = Date.now() + Number(r.expiresIn || 3600) * 1000;
  await fsp.writeFile(archivoSesion(esp), JSON.stringify({ usuario: esp.nube.usuario, uid: esp.nube.uid, refreshToken: esp.nube.refreshToken }), { mode: 0o600 });
}

export async function borrarComprobante(esp, hash) {
  if (!esp.nube) return;
  esp.nubePendientes?.delete(hash);
  await borrarDoc(esp, `comprobantes/${hash}`).catch(() => {});
  await borrarDoc(esp, `archivos/${hash}`).catch(() => {});
  esp.nubeArchivos?.delete(hash);
}

// ---------- Facturas ----------
export function marcarFacturasCambio(esp) {
  esp.nubeFactProxima = 0;
}

async function sincronizarFacturas(esp, log) {
  if (!moduloFacturas || !moduloFacturas.activa(esp)) return;
  if (Date.now() < (esp.nubeFactProxima || 0) && (esp.factCambio || 0) <= (esp.nubeFactVisto || 0)) return;
  esp.nubeFactVisto = Date.now();
  esp.nubeFactProxima = Date.now() + 30 * 1000;
  let lista;
  try {
    lista = await moduloFacturas.listar(esp);
  } catch {
    return; // el programa Facturas está apagado: se deja lo que ya hay en la nube
  }
  esp.nubeFactErr = null;
  const firmas = (esp.nubeFact ||= new Map());
  const boletas = (esp.nubeBoletas ||= new Set());
  if (!esp.nubeFactCargadas) {
    // la primera vez, ver qué hay en la nube para no subir todo de nuevo ni dejar basura
    const j = await pedir(esp, 'GET', 'facturas?pageSize=300&mask.fieldPaths=firma&mask.fieldPaths=tiene_boleta');
    for (const d of j?.documents || []) {
      const x = deCampos(d.fields);
      const id = d.name.split('/').pop();
      firmas.set(id, x.firma || '');
      if (x.tiene_boleta) boletas.add(id);
    }
    esp.nubeFactCargadas = true;
  }
  const vivos = new Set();
  let n = 0;
  for (const f of lista) {
    vivos.add(f.id);
    const firma = JSON.stringify(f);
    if (firmas.get(f.id) === firma) continue;
    if (f.boleta && !boletas.has(f.id)) {
      try {
        const b = await moduloFacturas.boleta(esp, f.boleta);
        const out = await sharp(b.buffer).rotate().resize({ width: 1200, height: 2400, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
        if (out.length * 1.34 < MAX_DOC) {
          await guardarDoc(esp, `boletas/${f.id}`, { mime: 'image/jpeg', b64: out.toString('base64') });
          boletas.add(f.id);
        }
      } catch {
        /* sin foto: se sube igual */
      }
    }
    await guardarDoc(esp, `facturas/${f.id}`, { ...f, tiene_boleta: boletas.has(f.id), firma });
    firmas.set(f.id, firma);
    if (++n >= 15) {
      esp.nubeFactProxima = 0; // quedan más: sigue en la próxima vuelta
      break;
    }
  }
  if (n < 15) {
    for (const id of [...firmas.keys()]) {
      if (vivos.has(id)) continue;
      await borrarDoc(esp, `facturas/${id}`).catch(() => {});
      await borrarDoc(esp, `boletas/${id}`).catch(() => {});
      firmas.delete(id);
      boletas.delete(id);
    }
  }
  if (n) log.info(`[${esp.id}] ☁️ Facturas: ${n} subida(s)`);
}
