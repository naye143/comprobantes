// =====================================================================
//  Comprobantes Nayes
//  WhatsApp Business  ->  Claude (lee el comprobante)  ->  Nube (Firebase)  ->  App web / celu
//
//  Cada usuario tiene su "espacio": su WhatsApp, sus cuentas y sus comprobantes.
//
//  Modos:
//    node index.js                        -> arranca todo (app + WhatsApp de cada usuario)
//    node index.js --crear-usuario        -> crea un usuario (pide nombre y contraseña)
//    node index.js --probar foto.jpg [--espacio nayes]  -> analiza un archivo local
// =====================================================================

import 'dotenv/config';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import readline from 'node:readline';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pino from 'pino';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import * as nube from './nube.js';
import * as pf from './pedidos-factura.js';
import Anthropic from '@anthropic-ai/sdk';
import {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  Browsers,
  BufferJSON,
} from '@whiskeysockets/baileys';

// ---------------------------------------------------------------------
// 1. Configuración general (compartida por todos los usuarios)
// ---------------------------------------------------------------------
const env = process.env;
const bool = (v, def) => (v === undefined || v === '' ? def : /^(1|true|si|sí|yes)$/i.test(v));
const num = (v, def) => (v === undefined || v === '' || isNaN(Number(v)) ? def : Number(v));

const DATA_DIR = path.resolve(env.DATA_DIR || './data');

const CFG = {
  dataDir: DATA_DIR,
  espaciosDir: path.join(DATA_DIR, 'espacios'),
  usuariosPath: path.join(DATA_DIR, 'usuarios.json'),
  sesionesPath: path.join(DATA_DIR, 'sesiones.json'),

  anthropicKey: env.ANTHROPIC_API_KEY,
  modelo: env.CLAUDE_MODEL || 'claude-haiku-5-5',
  usarTemperatura0: bool(env.USAR_TEMPERATURA_0, false),
  maxTokensSalida: num(env.MAX_TOKENS_SALIDA, 700),
  precioInputMTok: num(env.PRECIO_INPUT_MTOK, 0.1),
  precioOutputMTok: num(env.PRECIO_OUTPUT_MTOK, 0.5),
  // IA más inteligente: solo para los pedidos de factura dudosos
  modeloFuerte: env.CLAUDE_MODEL_FUERTE === 'no' ? null : env.CLAUDE_MODEL_FUERTE || 'claude-sonnet-5-5',
  precioFuerteIn: num(env.PRECIO_FUERTE_INPUT_MTOK, 2),
  precioFuerteOut: num(env.PRECIO_FUERTE_OUTPUT_MTOK, 10),
  limiteDiarioUsd: num(env.LIMITE_DIARIO_USD, 1), // por usuario
  // Opcional: clave de administrador (sk-ant-admin...) para leer el gasto real de la cuenta de Anthropic
  adminKey: env.ANTHROPIC_ADMIN_KEY || '',


  ignorarGrupos: bool(env.IGNORAR_GRUPOS, true),
  estrictoDudas: bool(env.ESTRICTO_DUDAS, false),
  imgLadoMax: num(env.IMG_LADO_MAX, 1568),
  imgLadoMin: num(env.IMG_LADO_MIN, 300),
  minBytes: num(env.MIN_BYTES, 8000),
  maxMb: num(env.MAX_MB, 10),
  maxPaginasPdf: num(env.MAX_PAGINAS_PDF, 2),

  qrSegundos: num(env.QR_SEGUNDOS, 120), // cuánto dura cada QR en pantalla
  linkApp: 'https://naye143.github.io/comprobantes/',
  pedirHistorialAlCelu: bool(env.PEDIR_HISTORIAL_AL_CELU, false),
  autoActualizar: bool(env.AUTO_ACTUALIZAR, true), // baja solo las mejoras desde GitHub
  repoGitHub: env.REPO_GITHUB || 'naye143/comprobantes',
  horasPendientes: num(env.HORAS_PENDIENTES, 24), // al prender, lee los comprobantes de las últimas N horas
  puerto: num(env.PORT, 3456),
  host: env.HOST || undefined, // sin HOST: escucha en todas las interfaces (IPv4 e IPv6)
  codigoInstalacion: env.SETUP_CODE || '',
  logLevel: env.LOG_LEVEL || 'info',
};

fs.mkdirSync(DATA_DIR, { recursive: true });
// Todo lo que pasa queda también en data/programa.log (sirve para revisar problemas)
const salidaLog = pino.multistream([
  { stream: process.stdout, level: 'info' },
  { stream: pino.destination({ dest: path.join(DATA_DIR, 'programa.log'), sync: false }), level: 'debug' },
]);
const log = pino({ level: 'debug' }, salidaLog);

// Claves cargadas desde la app (data/claves.json). Tienen prioridad sobre el .env.
const CLAVES_PATH = path.join(DATA_DIR, 'claves.json');
// Si el programa se mudó a internet (Railway), esta compu ya no lee WhatsApp
const MUDADO_PATH = path.join(DATA_DIR, 'mudado.json');
const mudado = (() => {
  try {
    return JSON.parse(fs.readFileSync(MUDADO_PATH, 'utf8'));
  } catch {
    return null;
  }
})();
function leerClavesGuardadas() {
  try {
    return JSON.parse(fs.readFileSync(CLAVES_PATH, 'utf8'));
  } catch {
    return {};
  }
}
{
  const k = leerClavesGuardadas();
  if (k.anthropic) CFG.anthropicKey = k.anthropic;
}
const logWA = pino({ level: env.LOG_WHATSAPP || 'info' }, salidaLog);

// ---------------------------------------------------------------------
// 2. Utilidades
// ---------------------------------------------------------------------
const soloDigitos = (s) => String(s ?? '').replace(/\D/g, '');
const normAlias = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '').trim();
const normTexto = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const lista = (v) => (Array.isArray(v) ? v : v ? [v] : []).filter(Boolean);
const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const hoy = () => new Date().toISOString().slice(0, 10);

// ---------- Gasto real de la cuenta de Anthropic (opcional, con ANTHROPIC_ADMIN_KEY) ----------
// Lee el costo por día de los últimos 31 días desde la API de uso y costos y lo deja en
// gastoReal para que suba con el estado a la nube. Es el total de la organización (todas las apps).
const gastoReal = { dias: null, refrescado: null, leido: null, error: null };
async function leerGastoReal() {
  if (!CFG.adminKey) return;
  // Por hora, para que entre también lo de hoy (el máximo son 31 días = 744 filas)
  const fin = new Date();
  fin.setUTCMinutes(0, 0, 0);
  const inicio = new Date(fin.getTime() - 31 * 864e5);
  const qs = new URLSearchParams({ starting_at: inicio.toISOString().replace('.000', ''), ending_at: fin.toISOString().replace('.000', ''), time_bucket_width: '1h', order_by: 'time', limit: '1000' });
  try {
    const res = await fetch(`https://api.anthropic.com/v1/organizations/analytics/cost?${qs}`, {
      headers: { 'x-api-key': CFG.adminKey, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'analytics-usage-cost-2026-08-24' },
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j?.error?.message || `HTTP ${res.status}`);
    const dias = {};
    for (const r of j.data || []) {
      const d = String(r.starting_at).slice(0, 10);
      dias[d] = +((dias[d] || 0) + Number(r.cost?.amount || 0) / 100).toFixed(6); // viene en centavos
    }
    Object.assign(gastoReal, { dias, refrescado: j.data_refreshed_at || null, leido: Date.now(), error: null });
    if (j.has_more) log.warn('Gasto real de Anthropic: hay más filas de las que se leyeron');
    log.info(`Gasto real de Anthropic: US$ ${Object.values(dias).reduce((a, b) => a + b, 0).toFixed(4)} en 31 días`);
  } catch (e) {
    gastoReal.error = e.message;
    log.warn(`No se pudo leer el gasto real de Anthropic (${e.message})`);
  }
}
const asegurarDir = (d) => fsp.mkdir(d, { recursive: true });

function formatearMonto(monto, moneda) {
  if (monto === null || monto === undefined || isNaN(Number(monto))) return 'sin monto';
  const n = Number(monto).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${moneda === 'USD' ? 'US$' : '$'} ${n}${moneda && !['ARS', 'USD'].includes(moneda) ? ' ' + moneda : ''}`;
}

// ---------------------------------------------------------------------
// 3. Espacios: los datos de cada usuario, separados en su propia carpeta
//    data/espacios/<id>/ auth_whatsapp/ archivos/ cuentas.json config.json registro.jsonl procesados.json
// ---------------------------------------------------------------------
const ID_OK = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const slug = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);

async function escribirJson(p, obj) {
  await asegurarDir(path.dirname(p));
  const tmp = p + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(obj, null, 2));
  await fsp.rename(tmp, p);
}
async function leerJson(p, def) {
  try {
    return JSON.parse(await fsp.readFile(p, 'utf8'));
  } catch {
    return def;
  }
}

function normalizarCuentas(cfg) {
  cfg = cfg && typeof cfg === 'object' ? cfg : {};
  cfg.cuentas = Array.isArray(cfg.cuentas) ? cfg.cuentas : [];
  cfg.desconocido = { id: 'desconocidos', nombre: 'Desconocido / Revisar', ...(cfg.desconocido || {}) };
  cfg.desconocido.id = 'desconocidos';
  for (const c of cfg.cuentas) {
    c.pistas = c.pistas || {};
    for (const k of ['alias', 'titular', 'cbu_cvu', 'cuit', 'banco']) c.pistas[k] = lista(c.pistas[k]);
  }
  return cfg;
}

const espacios = new Map(); // id -> Espacio

class Espacio {
  constructor(id) {
    this.id = id;
    this.dir = path.join(CFG.espaciosDir, id);
    this.authDir = path.join(this.dir, 'auth_whatsapp');
    this.archivosDir = path.join(this.dir, 'archivos');
    this.registroPath = path.join(this.dir, 'registro.jsonl');
    this.procesadosPath = path.join(this.dir, 'procesados.json');
    this.cuentasPath = path.join(this.dir, 'cuentas.json');
    this.configPath = path.join(this.dir, 'config.json');
    this.mensajesPath = path.join(this.dir, 'mensajes.jsonl'); // fotos/PDF recibidos, para poder releerlos
    this.comprobantes = new Map();
    this.procesados = { hashes: {}, operaciones: {}, gasto: {}, gastoTipo: {} };
    this.cuentasCfg = normalizarCuentas({});
    this.cfg = {};
    // WhatsApp
    this.sock = null;
    this.qr = null;
    this.codigo = null;
    this.numeroPedido = null;
    this.estado = 'sin vincular';
    this.intento = 0;
  }
  async cargar() {
    await asegurarDir(this.dir);
    this.cfg = await leerJson(this.configPath, {});
    this.chats = await leerJson(path.join(this.dir, 'chats.json'), {});
    this.idsGuardados = new Set(
      (await fsp.readFile(this.mensajesPath, 'utf8').catch(() => ''))
        .split('\n')
        .map((l) => (l.match(/^\{"id":"([^"]+)"/) || [])[1])
        .filter(Boolean)
    );
    this.cuentasCfg = normalizarCuentas(await leerJson(this.cuentasPath, {}));
    this.procesados = { hashes: {}, operaciones: {}, gasto: {}, gastoTipo: {}, ...(await leerJson(this.procesadosPath, {})) };
    this.comprobantes.clear();
    try {
      const txt = await fsp.readFile(this.registroPath, 'utf8');
      for (const l of txt.split('\n')) {
        if (!l.trim()) continue;
        try {
          this.aplicar(JSON.parse(l));
        } catch {
          /* línea rota */
        }
      }
    } catch {
      /* sin registro todavía */
    }
    await nube.cargarSesion(this);
    return this;
  }
  aplicar(r) {
    if (!r || !r.hash) return;
    if (r.tipo === 'borrar') {
      this.comprobantes.delete(r.hash);
      return;
    }
    if (r.tipo === 'reasignar') {
      const c = this.comprobantes.get(r.hash);
      if (c) Object.assign(c, { destino: r.destino, motivo: r.destino === 'descartados' ? c.motivo : null, reasignado: true });
      return;
    }
    // Si el archivo se guardó en otra compu (antes de la mudanza), se busca en la carpeta "archivos" de acá
    if (r.rutaLocal && !fs.existsSync(r.rutaLocal)) {
      const partes = String(r.rutaLocal).split(/[\\/]+/);
      const i = partes.lastIndexOf('archivos');
      if (i >= 0) {
        const nueva = path.join(this.archivosDir, ...partes.slice(i + 1));
        if (fs.existsSync(nueva)) r.rutaLocal = nueva;
      }
    }
    this.comprobantes.set(r.hash, r);
  }
  async registrar(entrada) {
    await asegurarDir(this.dir);
    const r = { ts: new Date().toISOString(), ...entrada };
    await fsp.appendFile(this.registroPath, JSON.stringify(r) + '\n');
    this.aplicar(r);
    nube.marcarPendiente(this, r.hash);
  }
  guardarProcesados() {
    return escribirJson(this.procesadosPath, this.procesados);
  }
  async guardarCuentas({ desdeNube = null } = {}) {
    await escribirJson(this.cuentasPath, this.cuentasCfg);
    this.cfg.cuentasActualizado = desdeNube || Date.now();
    await this.guardarConfig();
    if (!desdeNube) nube.subirCuentas(this).catch((e) => log.warn(`[${this.id}] Nube: no se pudieron subir las cuentas (${e.message})`));
    reclasificar(this).catch((e) => log.warn(`[${this.id}] Reclasificar: ${e.message}`));
  }
  guardarConfig() {
    return escribirJson(this.configPath, this.cfg);
  }
  gastoHoy() {
    return this.procesados.gasto[hoy()] || 0;
  }
  // Suma lo que se gastó en Claude, separado por tipo ('comprobantes' o 'facturas')
  sumarGastoIA(tipo, usd) {
    const d = hoy();
    this.procesados.gasto[d] = this.gastoHoy() + usd;
    const t = (this.procesados.gastoTipo ||= {})[d] ||= {};
    t[tipo] = (t[tipo] || 0) + usd;
  }
  // Gasto en IA de los últimos 30 días, para el panel de mini apps
  resumenGastoIA() {
    const dias = {};
    const desde = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
    for (const [d, total] of Object.entries(this.procesados.gasto || {})) {
      if (d < desde) continue;
      const t = this.procesados.gastoTipo?.[d] || {};
      dias[d] = { total: +total.toFixed(5), comprobantes: +(t.comprobantes || 0).toFixed(5), facturas: +(t.facturas || 0).toFixed(5) };
    }
    return { limiteDiario: CFG.limiteDiarioUsd, dias, real: gastoReal.dias ? gastoReal : null };
  }
  vinculado() {
    try {
      const creds = JSON.parse(fs.readFileSync(path.join(this.authDir, 'creds.json'), 'utf8'));
      return Boolean(creds.registered || creds.account); // "account" solo existe después de vincular de verdad
    } catch {
      return false;
    }
  }
}

async function obtenerEspacio(id) {
  if (!ID_OK.test(id)) throw new Error('Nombre de espacio inválido');
  if (espacios.has(id)) return espacios.get(id);
  // Si dos partes del programa lo piden a la vez, las dos reciben el mismo (no dos copias)
  if (!cargandoEspacios.has(id)) {
    cargandoEspacios.set(
      id,
      new Espacio(id)
        .cargar()
        .then((e) => {
          espacios.set(id, e);
          return e;
        })
        .finally(() => cargandoEspacios.delete(id))
    );
  }
  return cargandoEspacios.get(id);
}
const cargandoEspacios = new Map();

// Pasa los datos del sistema viejo (un solo usuario) al espacio "nayes", una sola vez.
async function migrarDatosViejos() {
  const viejoAuth = path.join(DATA_DIR, 'auth_whatsapp');
  const viejoReg = path.join(DATA_DIR, 'registro.jsonl');
  const viejoCuentas = path.resolve(env.CUENTAS_FILE || './cuentas.json');
  const destino = path.join(CFG.espaciosDir, 'nayes');
  if (fs.existsSync(destino)) return;
  const hayAlgo = fs.existsSync(viejoAuth) || fs.existsSync(viejoReg) || fs.existsSync(viejoCuentas) || env.CUENTAS_JSON;
  if (!hayAlgo) return;
  log.info('Pasando los datos actuales al espacio "nayes"…');
  await asegurarDir(destino);
  const mover = async (de, a) => {
    if (fs.existsSync(de)) await fsp.rename(de, a).catch((e) => log.warn(`No pude mover ${de}: ${e.message}`));
  };
  await mover(viejoAuth, path.join(destino, 'auth_whatsapp'));
  await mover(path.join(DATA_DIR, 'archivos'), path.join(destino, 'archivos'));
  await mover(path.join(DATA_DIR, 'procesados.json'), path.join(destino, 'procesados.json'));
  if (fs.existsSync(viejoReg)) {
    const viejoArch = path.join(DATA_DIR, 'archivos');
    const nuevoArch = path.join(destino, 'archivos');
    const txt = await fsp.readFile(viejoReg, 'utf8');
    const lineas = txt
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => {
        try {
          const r = JSON.parse(l);
          if (r.rutaLocal && r.rutaLocal.startsWith(viejoArch)) r.rutaLocal = nuevoArch + r.rutaLocal.slice(viejoArch.length);
          return JSON.stringify(r);
        } catch {
          return l;
        }
      });
    await fsp.writeFile(path.join(destino, 'registro.jsonl'), lineas.join('\n') + '\n');
    await fsp.rename(viejoReg, viejoReg + '.migrado');
  }
  let cuentas = null;
  if (env.CUENTAS_JSON && env.CUENTAS_JSON.trim()) cuentas = JSON.parse(env.CUENTAS_JSON);
  else if (fs.existsSync(viejoCuentas)) cuentas = JSON.parse(await fsp.readFile(viejoCuentas, 'utf8'));
  if (cuentas) await escribirJson(path.join(destino, 'cuentas.json'), normalizarCuentas(cuentas));
  await escribirJson(path.join(destino, 'config.json'), {
    nombre: 'Nayes',
    whatsapp_numero: soloDigitos(env.WHATSAPP_NUMERO) || null,
  });
  log.info('✅ Datos pasados al espacio "nayes".');
}

// ---------------------------------------------------------------------
// 4. Claude: lectura del comprobante
// ---------------------------------------------------------------------
let anthropic = CFG.anthropicKey ? new Anthropic({ apiKey: CFG.anthropicKey, maxRetries: 4 }) : null;
let temperaturaSoportada = CFG.usarTemperatura0;

const datosCuenta = {
  type: ['object', 'null'],
  properties: {
    titular: { type: ['string', 'null'] },
    banco_o_billetera: { type: ['string', 'null'] },
    cbu_cvu: { type: ['string', 'null'], description: 'Tal como aparece, aunque esté enmascarado (ej: ***1234)' },
    alias: { type: ['string', 'null'] },
    cuit_cuil: { type: ['string', 'null'] },
  },
};

const HERRAMIENTA = {
  name: 'registrar_comprobante',
  description: 'Registra los datos leídos de un comprobante de pago argentino.',
  input_schema: {
    type: 'object',
    properties: {
      es_comprobante_valido: {
        type: 'boolean',
        description: 'true SOLO si es el comprobante de una transferencia o pago YA HECHO (banco, billetera virtual, MODO, Mercado Pago, depósito), con monto visible. false para todo lo demás: remitos, facturas, tickets o boletas de compra, notas de pedido, presupuestos, listas de precios, capturas de saldo o de movimientos, pantallas de transferencia sin confirmar, fotos de productos, chats, memes, documentos, etc.',
      },
      cuenta_id_coincidente: {
        type: ['string', 'null'],
        description: 'id de la cuenta destino de la lista cuyos datos coinciden con el RECEPTOR. null si no coincide claramente con ninguna.',
      },
      cuenta_etiqueta: { type: ['string', 'null'], description: 'nombre de esa cuenta, o null' },
      monto: { type: ['number', 'null'], description: 'Número con punto decimal. "$ 12.500,50" => 12500.5' },
      moneda: { type: ['string', 'null'], description: 'ARS, USD, etc.' },
      fecha_hora: { type: ['string', 'null'], description: 'Formato YYYY-MM-DDTHH:mm tal como figura. null si no figura.' },
      pagador: { type: ['string', 'null'], description: 'Nombre de quien paga, si figura' },
      origen_detectado: datosCuenta,
      receptor_detectado: datosCuenta,
      numero_operacion: { type: ['string', 'null'], description: 'Nro de operación / transacción / comprobante / referencia' },
      motivo_duda: {
        type: ['string', 'null'],
        description: 'Explicación breve si algo es dudoso: borroso, cortado, receptor ilegible, no coincide con ninguna cuenta, etc. null si todo está claro.',
      },
    },
    required: [
      'es_comprobante_valido',
      'cuenta_id_coincidente',
      'cuenta_etiqueta',
      'monto',
      'moneda',
      'fecha_hora',
      'pagador',
      'origen_detectado',
      'receptor_detectado',
      'numero_operacion',
      'motivo_duda',
    ],
  },
};

function armarSystemPrompt(cuentasCfg) {
  const cuentas = cuentasCfg.cuentas.map((c) => ({ id: c.id, nombre: c.nombre, pistas: c.pistas }));
  return [
    'Sos un lector de comprobantes de pago de Argentina (transferencias bancarias, Mercado Pago, Ualá, Naranja X, MODO, Brubank, Cuenta DNI, etc.).',
    'Tu única tarea es leer el archivo y llamar a la herramienta registrar_comprobante.',
    'REGLAS:',
    '- NO adivines. Si un dato no se lee con claridad, poné null.',
    '- Distinguí bien ORIGEN (quien envía / "De" / "Desde") de RECEPTOR (quien recibe / "Para" / "A" / "Destino").',
    '- cuenta_id_coincidente solo puede ser un id de la lista, y solo si algún dato del RECEPTOR (alias, CBU/CVU, CUIT o titular) coincide con las pistas de esa cuenta. Si el receptor no se ve, no coincide o hay dudas: null y explicá en motivo_duda.',
    '- Si la imagen está cortada, borrosa o no es un comprobante, decilo en motivo_duda.',
    '- Un REMITO, una FACTURA, un ticket o boleta de compra, una nota de pedido o un presupuesto NO son comprobantes de pago aunque tengan montos: es_comprobante_valido=false.',
    '- Ante la duda de si es un comprobante de pago, es_comprobante_valido=false.',
    '- Montos argentinos: el punto separa miles y la coma decimales.',
    '',
    'CUENTAS DESTINO VÁLIDAS (JSON):',
    JSON.stringify(cuentas),
  ].join('\n');
}

async function analizarConClaude(bloqueMedia, esp) {
  if (!anthropic) throw new Error('Falta ANTHROPIC_API_KEY');
  const params = {
    model: CFG.modelo,
    max_tokens: CFG.maxTokensSalida,
    system: armarSystemPrompt(esp.cuentasCfg),
    tools: [HERRAMIENTA],
    tool_choice: { type: 'tool', name: HERRAMIENTA.name },
    messages: [{ role: 'user', content: [bloqueMedia, { type: 'text', text: 'Leé este archivo y registrá el comprobante.' }] }],
  };
  if (temperaturaSoportada) params.temperature = 0;

  let res;
  try {
    res = await anthropic.messages.create(params);
  } catch (e) {
    if (params.temperature !== undefined && /temperature/i.test(String(e?.message))) {
      log.warn('El modelo no acepta temperature; sigo sin ese parámetro.');
      temperaturaSoportada = false;
      delete params.temperature;
      res = await anthropic.messages.create(params);
    } else throw e;
  }

  const uso = res.usage || {};
  const costo = ((uso.input_tokens || 0) * CFG.precioInputMTok + (uso.output_tokens || 0) * CFG.precioOutputMTok) / 1_000_000;
  esp.sumarGastoIA('comprobantes', costo);

  const bloque = res.content.find((b) => b.type === 'tool_use');
  if (!bloque) throw new Error('Claude no devolvió el JSON esperado');
  return { datos: bloque.input, uso: { entrada: uso.input_tokens, salida: uso.output_tokens, costo_usd: costo } };
}

// ---------------------------------------------------------------------
// 5. Verificación propia (doble control: no confiamos solo en la IA)
// ---------------------------------------------------------------------
function compararConCuenta(cuenta, receptor) {
  const r = receptor || {};
  const p = cuenta.pistas || {};
  const coincidencias = [];
  let fuerte = false;
  let debil = false;

  // CBU / CVU
  const rCbu = soloDigitos(r.cbu_cvu);
  for (const cbu of lista(p.cbu_cvu).map(soloDigitos)) {
    if (!cbu) continue;
    if (rCbu.length >= 20 && rCbu === cbu) {
      fuerte = true;
      coincidencias.push('CBU/CVU completo');
    } else if (rCbu.length >= 4 && rCbu.length < 20 && cbu.endsWith(rCbu.slice(-4))) {
      debil = true;
      coincidencias.push('CBU/CVU terminación ' + rCbu.slice(-4));
    }
  }
  // Alias
  const rAlias = normAlias(r.alias);
  if (rAlias && lista(p.alias).map(normAlias).includes(rAlias)) {
    fuerte = true;
    coincidencias.push('alias');
  }
  // CUIT / CUIL
  const rCuit = soloDigitos(r.cuit_cuil);
  if (rCuit.length === 11 && lista(p.cuit).map(soloDigitos).includes(rCuit)) {
    fuerte = true;
    coincidencias.push('CUIT');
  }
  // Titular (todas las palabras de la pista aparecen en el titular leído)
  const rTit = ' ' + normTexto(r.titular) + ' ';
  for (const t of lista(p.titular)) {
    const palabras = normTexto(t).split(' ').filter((w) => w.length > 1);
    if (palabras.length && palabras.every((w) => rTit.includes(' ' + w + ' '))) {
      debil = true;
      coincidencias.push('titular');
      break;
    }
  }
  return { fuerte, debil, coincidencias };
}

const DESCARTADOS = { id: 'descartados', nombre: 'Descartadas (no son comprobantes)' };
function decidirDestino(datos, cuentasCfg) {
  const desconocido = (motivo) => ({ cuenta: cuentasCfg.desconocido, esDesconocido: true, motivo, coincidencias: [] });

  if (!datos.es_comprobante_valido) return desconocido(datos.motivo_duda || 'No parece un comprobante de pago válido');

  const evals = cuentasCfg.cuentas.map((c) => ({ c, ...compararConCuenta(c, datos.receptor_detectado) }));
  const fuertes = evals.filter((e) => e.fuerte);
  const idIA = datos.cuenta_id_coincidente || null;

  if (fuertes.length > 1) return desconocido('El receptor coincide con más de una cuenta');

  if (fuertes.length === 1) {
    const e = fuertes[0];
    if (idIA && idIA !== e.c.id) return desconocido(`Conflicto: la IA dijo "${idIA}" pero los datos coinciden con "${e.c.id}"`);
    if (CFG.estrictoDudas && datos.motivo_duda) return desconocido(datos.motivo_duda);
    return { cuenta: e.c, esDesconocido: false, motivo: datos.motivo_duda, coincidencias: e.coincidencias };
  }

  // Sin coincidencia fuerte: solo aceptamos si la IA eligió una cuenta
  // y nuestra verificación encuentra una coincidencia parcial con ESA cuenta (y con ninguna otra).
  const debiles = evals.filter((e) => e.debil);
  if (idIA && debiles.length === 1 && debiles[0].c.id === idIA && !datos.motivo_duda) {
    return { cuenta: debiles[0].c, esDesconocido: false, motivo: null, coincidencias: debiles[0].coincidencias };
  }

  return desconocido(
    datos.motivo_duda ||
      (idIA ? `La IA sugirió "${idIA}" pero no se pudo confirmar con los datos del receptor` : 'El receptor no coincide con ninguna cuenta configurada')
  );
}

// ---------------------------------------------------------------------
// 6. Preparar el archivo (achicar = pagar menos tokens)
// ---------------------------------------------------------------------
async function prepararParaClaude(buffer, mime) {
  if (mime === 'application/pdf') {
    let pdfBuf = buffer;
    try {
      const doc = await PDFDocument.load(buffer, { ignoreEncryption: true });
      const total = doc.getPageCount();
      if (total > CFG.maxPaginasPdf) {
        const nuevo = await PDFDocument.create();
        const idx = [...Array(CFG.maxPaginasPdf).keys()];
        (await nuevo.copyPages(doc, idx)).forEach((p) => nuevo.addPage(p));
        pdfBuf = Buffer.from(await nuevo.save());
        log.info(`PDF de ${total} páginas: solo se analizan las primeras ${CFG.maxPaginasPdf}`);
      }
    } catch (e) {
      log.warn('No pude recortar el PDF, lo mando entero: ' + e.message);
    }
    return {
      ok: true,
      bloque: { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdfBuf.toString('base64') } },
    };
  }

  // Imagen
  const meta = await sharp(buffer).metadata();
  const ancho = meta.width || 0;
  const alto = meta.height || 0;
  if (Math.min(ancho, alto) < CFG.imgLadoMin) {
    return { ok: false, motivo: `Imagen muy chica (${ancho}x${alto}), probablemente no es un comprobante` };
  }
  const jpg = await sharp(buffer)
    .rotate()
    .resize({ width: CFG.imgLadoMax, height: CFG.imgLadoMax, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
  return {
    ok: true,
    bloque: { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpg.toString('base64') } },
  };
}

// ---------------------------------------------------------------------
// 7. Resumen en texto (para la prueba por consola)
// ---------------------------------------------------------------------
function armarResumen({ datos, decision, remitente, duplicado, uso }) {
  const d = datos || {};
  const o = d.origen_detectado || {};
  const r = d.receptor_detectado || {};
  const linea = (x) => [x.titular, x.banco_o_billetera, x.alias, x.cbu_cvu, x.cuit_cuil].filter(Boolean).join(' · ') || '—';
  const partes = [
    decision.esDesconocido ? '❓ <b>DESCONOCIDO / REVISAR</b>' : `✅ <b>${escHtml(decision.cuenta.nombre)}</b>`,
    `💰 <b>${escHtml(formatearMonto(d.monto, d.moneda))}</b>`,
    `📅 ${escHtml(d.fecha_hora || 'sin fecha')}`,
    `👤 Pagador: ${escHtml(d.pagador || o.titular || '—')}`,
    `⬅️ Origen: ${escHtml(linea(o))}`,
    `➡️ Receptor: ${escHtml(linea(r))}`,
    `🔢 Op.: ${escHtml(d.numero_operacion || '—')}`,
    `📱 WhatsApp: ${escHtml(remitente || '—')}`,
  ];
  if (decision.coincidencias?.length) partes.push(`🔎 Coincide por: ${escHtml(decision.coincidencias.join(', '))}`);
  if (decision.motivo) partes.push(`⚠️ ${escHtml(decision.motivo)}`);
  if (duplicado) partes.push(`🔁 <b>Posible duplicado</b>: la op. ${escHtml(d.numero_operacion)} ya llegó el ${escHtml(duplicado)}`);
  if (uso) partes.push(`<i>IA: ${uso.entrada}+${uso.salida} tokens ≈ US$ ${uso.costo_usd.toFixed(5)}</i>`);
  let txt = partes.join('\n');
  if (txt.length > 1000) txt = txt.slice(0, 997) + '…';
  return txt;
}

// ---------------------------------------------------------------------
// 8. Guardado (carpeta por cuenta; los dudosos en "desconocidos/")
// ---------------------------------------------------------------------
async function guardarLocal({ esp, cuenta, buffer, ext, datos, hash }) {
  const mes = new Date().toISOString().slice(0, 7);
  const dir = path.join(esp.archivosDir, cuenta.id, mes);
  await asegurarDir(dir);
  const fecha = (datos?.fecha_hora || new Date().toISOString()).replace(/[:T]/g, '-').replace(/[^0-9-]/g, '').slice(0, 16);
  const monto = datos?.monto != null ? String(datos.monto).replace('.', ',') : 'sinmonto';
  const op = soloDigitos(datos?.numero_operacion).slice(-10) || 'sinop';
  const archivo = path.join(dir, `${fecha}_${monto}_${op}_${hash.slice(0, 8)}.${ext}`);
  await fsp.writeFile(archivo, buffer);
  return archivo;
}

// ---------------------------------------------------------------------
// 9. Proceso completo de UN archivo
// ---------------------------------------------------------------------
// Si el comprobante es de otro día (un pago viejo reenviado) o de una fecha que todavía no pasó, se avisa
function avisoDeFecha(datos, tsMensaje) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(String(datos?.fecha_hora || ''));
  if (!m || !datos?.es_comprobante_valido) return null;
  const fecha = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4] || '12'}:${m[5] || '00'}:00-03:00`).getTime();
  if (!fecha) return null;
  const recibido = tsMensaje || Date.now();
  const dias = Math.floor((recibido - fecha) / 864e5);
  const lindo = `${m[3]}/${m[2]}/${m[1]}`;
  if (dias >= 2) return `Comprobante del ${lindo} (${dias} días antes de que llegara). Fijate que no sea un pago viejo reenviado.`;
  if (fecha - recibido > 864e5) return `El comprobante tiene fecha ${lindo}, que es posterior a cuando llegó. Revisalo.`;
  return null;
}

async function procesarArchivo({ esp, buffer, mime, nombreOriginal, remitente, tsMensaje }) {
  const cuentasCfg = esp.cuentasCfg;
  const hash = sha256(buffer);
  const ext = mime === 'application/pdf' ? 'pdf' : mime.split('/')[1].replace('jpeg', 'jpg');
  const nombreArchivo = nombreOriginal || `comprobante_${hash.slice(0, 8)}.${ext}`;

  if (esp.procesados.hashes[hash]) {
    log.info(`[${esp.id}] Archivo repetido (ya procesado el ${esp.procesados.hashes[hash].fecha}); no se vuelve a analizar.`);
    return null;
  }

  let datos = null;
  let uso = null;
  let decision;

  const prep = await prepararParaClaude(buffer, mime);
  if (!prep.ok) {
    log.info(`[${esp.id}] Descartado sin usar IA: ${prep.motivo}`);
    esp.procesados.hashes[hash] = { fecha: new Date().toISOString(), destino: 'descartado' };
    await esp.guardarProcesados();
    return null;
  }

  if (esp.gastoHoy() >= CFG.limiteDiarioUsd) {
    decision = { cuenta: cuentasCfg.desconocido, esDesconocido: true, motivo: `Límite diario de IA alcanzado (US$ ${CFG.limiteDiarioUsd}); sin analizar`, coincidencias: [] };
  } else {
    try {
      ({ datos, uso } = await analizarConClaude(prep.bloque, esp));
      decision = decidirDestino(datos, cuentasCfg);
      // Fotos que no son comprobantes (productos, tickets, remitos…): no se muestran, quedan en "Descartadas"
      if (datos && datos.es_comprobante_valido === false) {
        decision = { cuenta: DESCARTADOS, esDesconocido: true, descartado: true, motivo: datos.motivo_duda || 'No es un comprobante de pago', coincidencias: [] };
      }
    } catch (e) {
      log.error(`[${esp.id}] Error analizando con Claude: ${e.message}`);
      decision = { cuenta: cuentasCfg.desconocido, esDesconocido: true, motivo: 'Error al analizar: ' + e.message, coincidencias: [] };
    }
  }

  let duplicado = null;
  const op = datos?.numero_operacion ? soloDigitos(datos.numero_operacion) || datos.numero_operacion : null;
  if (op && esp.procesados.operaciones[op]) duplicado = esp.procesados.operaciones[op].slice(0, 16).replace('T', ' ');

  const caption = armarResumen({ datos, decision, remitente, duplicado, uso });
  const rutaLocal = await guardarLocal({ esp, cuenta: decision.cuenta, buffer, ext, datos, hash });

  esp.procesados.hashes[hash] = { fecha: new Date().toISOString(), destino: decision.cuenta.id };
  if (op && !esp.procesados.operaciones[op]) esp.procesados.operaciones[op] = new Date().toISOString();
  await esp.guardarProcesados();
  await esp.registrar({
    hash,
    remitente,
    destino: decision.cuenta.id,
    motivo: decision.esDesconocido ? decision.motivo || 'Revisar' : null,
    aviso: [avisoDeFecha(datos, tsMensaje), !decision.esDesconocido ? decision.motivo || null : null].filter(Boolean).join(' · ') || null,
    duplicado,
    mime,
    nombreArchivo,
    datos,
    uso,
    rutaLocal,
  });

  log.info(
    `[${esp.id}] ${decision.esDesconocido ? 'DESCONOCIDO' : 'OK'} -> ${decision.cuenta.nombre} | ${formatearMonto(datos?.monto, datos?.moneda)} | gasto hoy US$ ${esp.gastoHoy().toFixed(4)}`
  );
  return { datos, decision, caption, uso };
}

// ---------------------------------------------------------------------
// 10. WhatsApp (Baileys): una conexión por usuario
// ---------------------------------------------------------------------
const MIMES_OK = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

function desenvolver(message) {
  let m = message;
  for (let i = 0; i < 6 && m; i++) {
    const inner =
      m.ephemeralMessage?.message ||
      m.viewOnceMessage?.message ||
      m.viewOnceMessageV2?.message ||
      m.viewOnceMessageV2Extension?.message ||
      m.documentWithCaptionMessage?.message ||
      m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

function detectarMedia(contenido) {
  if (!contenido) return null;
  if (contenido.imageMessage) {
    const mime = (contenido.imageMessage.mimetype || 'image/jpeg').split(';')[0];
    return { mime, nombre: null, bytes: Number(contenido.imageMessage.fileLength || 0) };
  }
  if (contenido.documentMessage) {
    const d = contenido.documentMessage;
    let mime = (d.mimetype || '').split(';')[0].toLowerCase();
    const nombre = d.fileName || null;
    if (!MIMES_OK.has(mime) && nombre) {
      const e = nombre.toLowerCase().split('.').pop();
      mime = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[e] || mime;
    }
    return { mime, nombre, bytes: Number(d.fileLength || 0) };
  }
  return null; // stickers, audios, videos, texto: se ignoran
}

let cola = Promise.resolve();
const encolar = (fn) => {
  cola = cola.then(fn).catch((e) => log.error('Error en la cola: ' + (e?.stack || e)));
};

let waVersion = null;
async function versionWA() {
  if (waVersion) return waVersion;
  try {
    ({ version: waVersion } = await fetchLatestBaileysVersion());
  } catch {
    waVersion = undefined;
  }
  return waVersion;
}

// Guarda cada foto/PDF que llega (solo la referencia, no el archivo) para poder "volver a leer" después
function guardarMensaje(esp, g) {
  fs.appendFile(esp.mensajesPath, JSON.stringify(g, BufferJSON.replacer) + '\n', () => {});
}
async function leerMensajeGuardado(esp, g) {
  const buffer = await downloadMediaMessage(g.msg, 'buffer', {}, { logger: pino({ level: 'warn' }), reuploadRequest: esp.sock?.updateMediaMessage });
  if (buffer.length < CFG.minBytes || buffer.length > CFG.maxMb * 1024 * 1024) return 'ignorado';
  const jid = g.msg?.key?.remoteJid;
  const conFacturas = tieneFacturas(esp) && jid && !g.msg?.key?.fromMe;
  if (conFacturas && String(g.mime).startsWith('image/')) await pf.anotarFoto(esp, jid, buffer, g.id);
  const r = await procesarArchivo({ esp, buffer, mime: g.mime, nombreOriginal: g.nombre, remitente: g.remitente, tsMensaje: g.ts });
  // Si no es un comprobante de pago (por ejemplo, la foto del ticket), puede ser un pedido de factura
  if (conFacturas && r?.datos?.es_comprobante_valido === false) pf.disparar(esp, jid);
  return r ? 'nuevo' : 'repetido';
}
// Vuelve a leer las fotos/PDF recibidos en las últimas N horas (los ya leídos no se duplican)
async function releer(esp, horas) {
  const desde = Date.now() - horas * 3600 * 1000;
  const res = { encontrados: 0, nuevos: 0, repetidos: 0, errores: 0, chats: 0 };
  const contar = (r) => {
    res.encontrados++;
    if (r === 'nuevo') res.nuevos++;
    else if (r === 'error') res.errores++;
    else res.repetidos++;
  };
  // 1) Le pide a WhatsApp (al celu) el historial de los chats que tuvieron movimiento en ese tiempo
  esp.releerDesde = desde;
  esp.releerTareas = [];
  try {
    if (!esp.chats) esp.chats = await leerJson(path.join(esp.dir, 'chats.json'), {});
    // Con cuidado: pocos chats y despacio, para no saturar el celu (máx. 40 chats, 2 vueltas)
    // Ya no se le pide historial al celu (le llenaba de avisos): alcanza con lo que el programa guardó
    for (let vuelta = 0; vuelta < 2 && esp.sock && CFG.pedirHistorialAlCelu; vuelta++) {
      const pedir = Object.entries(esp.chats)
        .filter(([jid, c]) => {
          if (jid.endsWith('@g.us') && CFG.ignorarGrupos && !(esp.cfg.gruposLeer || []).includes(jid)) return false;
          if (!c.nuevo || c.nuevo.ts < desde) return false; // sin movimiento en ese tiempo
          return vuelta === 0 || (c.viejo && c.viejo.ts > desde && c.viejo.ts !== c.pedidoDesde); // falta más para atrás
        })
        .sort((a, b) => b[1].nuevo.ts - a[1].nuevo.ts)
        .slice(0, 40);
      if (!pedir.length) break;
      for (const [, c] of pedir) {
        const ancla = vuelta === 0 ? c.nuevo : c.viejo;
        c.pedidoDesde = ancla.ts;
        try {
          await esp.sock.fetchMessageHistory(50, ancla.key, ancla.ts);
        } catch (e) {
          log.warn(`[${esp.id}] No se pudo pedir historial: ${e.message}`);
        }
        await new Promise((r) => setTimeout(r, 1200));
      }
      if (vuelta === 0) res.chats = pedir.length;
      await new Promise((r) => setTimeout(r, 12000)); // el celu tarda en mandar el historial
    }
    for (const r of await Promise.all(esp.releerTareas)) contar(r);
  } finally {
    esp.releerDesde = null;
    esp.releerTareas = null;
  }
  // 2) Además, vuelve a leer las fotos/PDF guardados de ese tiempo (los ya leídos no se repiten)
  const txt = await fsp.readFile(esp.mensajesPath, 'utf8').catch(() => '');
  const vistos = mensajesVistos.get(esp.id) || new Set();
  const lista = [];
  const enLista = new Set();
  for (const l of txt.split('\n')) {
    if (!l.trim()) continue;
    try {
      const g = JSON.parse(l, BufferJSON.reviver);
      if (g.ts >= desde && !enLista.has(g.id) && !vistos.has(g.id)) {
        enLista.add(g.id);
        lista.push(g);
      }
    } catch {
      /* línea rota */
    }
  }
  for (const g of lista) {
    try {
      contar(await new Promise((resolve, reject) => encolar(() => leerMensajeGuardado(esp, g).then(resolve, reject))));
      vistos.add(g.id);
    } catch (e) {
      contar('error');
      log.warn(`[${esp.id}] Releer: no se pudo descargar un archivo (${e.message})`);
    }
  }
  log.info(`[${esp.id}] Releer ${horas} h: ${JSON.stringify(res)}`);
  return res;
}
// Borra referencias de más de 35 días para que el archivo no crezca sin fin
async function limpiarMensajes(esp) {
  const txt = await fsp.readFile(esp.mensajesPath, 'utf8').catch(() => null);
  if (!txt) return;
  const limite = Date.now() - 35 * 86400000; // se guardan 35 días para poder releer el mes
  const quedan = txt.split('\n').filter((l) => {
    try {
      return JSON.parse(l).ts >= limite;
    } catch {
      return false;
    }
  });
  await fsp.writeFile(esp.mensajesPath, quedan.join('\n') + (quedan.length ? '\n' : ''));
}

// Arranca (o reinicia) la conexión de WhatsApp de un usuario.
// Si nunca se vinculó, muestra QR / código en la app y se detiene sola si nadie lo escanea.
async function iniciarWhatsApp(esp) {
  if (esp.detenido || mudado) return;
  if (esp.sock) {
    try {
      esp.sock.end(undefined);
    } catch {
      /* ya estaba cerrada */
    }
    esp.sock = null;
  }
  await asegurarDir(esp.authDir);
  const { state, saveCreds } = await useMultiFileAuthState(esp.authDir);
  const sock = makeWASocket({
    version: await versionWA(),
    auth: state,
    logger: logWA.child({ espacio: esp.id }),
    browser: Browsers?.macOS ? Browsers.macOS('Google Chrome') : ['Mac OS', 'Google Chrome', '14.4.1'], // el código de vinculación exige un navegador válido
    markOnlineOnConnect: false, // así el celular sigue recibiendo notificaciones
    qrTimeout: CFG.qrSegundos * 1000,
    syncFullHistory: false,
  });
  esp.sock = sock;
  esp.estado = 'conectando';
  let codigoPedido = false;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (esp.sock !== sock) return; // conexión vieja
    if (qr) {
      esp.qr = qr;
      esp.estado = 'esperando vinculación';
      const numero = esp.numeroPedido || esp.cfg.whatsapp_numero;
      if (esp.numeroPedido && !codigoPedido && !state.creds?.registered) {
        codigoPedido = true;
        try {
          esp.codigo = await sock.requestPairingCode(numero);
          log.info(`[${esp.id}] Código de vinculación generado para ...${String(numero).slice(-4)} (largo ${String(numero).length})`);
        } catch (e) {
          log.warn(`[${esp.id}] No pude pedir código de vinculación: ${e.message}`);
        }
      }
    }
    if (connection === 'open') {
      Object.assign(esp, { qr: null, codigo: null, numeroPedido: null, estado: 'conectado', intento: 0, error: null });
      log.info(`[${esp.id}] ✅ WhatsApp conectado`);
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      log.info(`[${esp.id}] Conexión cerrada: código ${code} · ${lastDisconnect?.error?.message || ''}`);
      esp.sock = null;
      esp.qr = null;
      if (code === DisconnectReason.restartRequired) {
        // Pasa siempre justo después de escanear el QR o poner el código: hay que reconectar enseguida
        esp.estado = 'conectando';
        esp.codigo = null;
        log.info(`[${esp.id}] Vinculado: reconectando…`);
        setTimeout(() => !esp.sock && iniciarWhatsApp(esp).catch((e) => log.error(e.message)), 500);
        return;
      }
      if (code === DisconnectReason.loggedOut && !esp.vinculado()) {
        // Falló un intento de vinculación (código vencido o rechazado): limpiar y dejar listo para reintentar
        await fsp.rename(esp.authDir, esp.authDir + '_fallida_' + Date.now()).catch(() => {});
        Object.assign(esp, { estado: 'sin vincular', codigo: null, error: 'WhatsApp no aceptó la vinculación. Probá de nuevo.' });
        log.warn(`[${esp.id}] Vinculación rechazada por WhatsApp.`);
        return;
      }
      if (code === DisconnectReason.loggedOut) {
        esp.estado = 'sin vincular';
        esp.codigo = null;
        await fsp.rename(esp.authDir, esp.authDir + '_cerrada_' + Date.now()).catch(() => {});
        log.error(`[${esp.id}] La sesión de WhatsApp se cerró desde el celular.`);
      } else if (esp.vinculado()) {
        const espera = Math.min(60_000, 2000 * 2 ** esp.intento++);
        esp.estado = 'reconectando';
        log.warn(`[${esp.id}] Conexión cerrada (código ${code}). Reintento en ${espera / 1000}s`);
        setTimeout(() => !esp.sock && iniciarWhatsApp(esp).catch((e) => log.error(e.message)), espera);
      } else {
        // Nunca se vinculó y nadie escaneó el QR a tiempo: se frena hasta que lo pidan desde la app
        esp.estado = 'sin vincular';
        esp.codigo = null;
        log.info(`[${esp.id}] No se vinculó a tiempo. Se puede volver a intentar desde la app.`);
      }
    }
  });

  // Mensajes nuevos, y los que llegaron con el programa apagado ("append")
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    for (const msg of messages) manejarMensaje(esp, msg, type === 'notify' ? 'nuevo' : 'apagado');
  });
  // Al reconectar, WhatsApp a veces manda lo que llegó mientras estaba apagado como "historial"
  sock.ev.on('messaging-history.set', ({ messages }) => {
    for (const msg of messages || []) manejarMensaje(esp, msg, 'historial');
  });
  return sock;
}

// Recuerda el mensaje más nuevo y el más viejo de cada chat: sirven para pedirle a WhatsApp el historial
function anotarChat(esp, msg, ts) {
  const jid = msg.key?.remoteJid;
  if (!jid || !ts || !msg.key?.id || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return;
  if (!esp.chats) esp.chats = {};
  const c = (esp.chats[jid] ||= {});
  const k = { key: { remoteJid: jid, id: msg.key.id, fromMe: Boolean(msg.key.fromMe), participant: msg.key.participant }, ts };
  if (!c.nuevo || ts > c.nuevo.ts) c.nuevo = k;
  if (!c.viejo || ts < c.viejo.ts) c.viejo = k;
  clearTimeout(esp.chatsT);
  esp.chatsT = setTimeout(() => escribirJson(path.join(esp.dir, 'chats.json'), esp.chats).catch(() => {}), 3000);
}

const mensajesVistos = new Map(); // espacio -> Set de ids ya encolados (evita leer dos veces el mismo)
// Grupos de WhatsApp del usuario, para elegir cuáles se leen
async function listarGrupos(esp) {
  if (esp.estado !== 'conectado' || !esp.sock) throw new Error('WhatsApp no está conectado');
  const g = await esp.sock.groupFetchAllParticipating();
  const sel = new Set(esp.cfg.gruposLeer || []);
  esp.gruposNombres = {};
  const lista = Object.values(g).map((x) => {
    esp.gruposNombres[x.id] = x.subject || '';
    return { id: x.id, nombre: x.subject || '(sin nombre)', miembros: x.participants?.length || 0, activo: sel.has(x.id) };
  });
  return lista.sort((a, b) => Number(b.activo) - Number(a.activo) || a.nombre.localeCompare(b.nombre));
}
async function guardarGrupos(esp, ids) {
  esp.cfg.gruposLeer = (Array.isArray(ids) ? ids : []).map(String).filter((x) => x.endsWith('@g.us')).slice(0, 20);
  esp.cfg.gruposNombres = Object.fromEntries(esp.cfg.gruposLeer.map((id) => [id, esp.gruposNombres?.[id] || esp.cfg.gruposNombres?.[id] || '']));
  await esp.guardarConfig();
  log.info(`[${esp.id}] Grupos que se leen: ${esp.cfg.gruposLeer.length}`);
}

function manejarMensaje(esp, msg, origen) {
  try {
    const ts = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0) * 1000;
    if (origen === 'nuevo' && !msg.key?.fromMe) esp.ultimoMensaje = Date.now();
    anotarChat(esp, msg, ts);
    if (tieneFacturas(esp)) pf.anotar(esp, msg, desenvolver(msg.message), ts);
    const reciente = ts && Date.now() - ts < CFG.horasPendientes * 3600 * 1000;
    const enReleer = esp.releerDesde && ts >= esp.releerDesde;
    const delMes = ts && Date.now() - ts < 35 * 864e5;
    if (origen !== 'nuevo' && !reciente && !enReleer && !delMes) return;
    const leerAhora = origen === 'nuevo' || reciente || enReleer; // lo más viejo solo se guarda (para "Releer el mes")
    const jid = msg.key?.remoteJid || '';
    if (msg.key?.fromMe) return;
    if (jid === 'status@broadcast' || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return;
    // Grupos: solo los que el usuario eligió en Ajustes → Grupos
    if (jid.endsWith('@g.us') && CFG.ignorarGrupos && !(esp.cfg.gruposLeer || []).includes(jid)) return;

    const contenido = desenvolver(msg.message);
    const media = detectarMedia(contenido);
    if (!media) return;
    if (!MIMES_OK.has(media.mime)) {
      log.info(`[${esp.id}] Archivo ignorado: tipo ${media.mime}`);
      return;
    }
    if (media.bytes && (media.bytes < CFG.minBytes || media.bytes > CFG.maxMb * 1024 * 1024)) return;

    let vistos = mensajesVistos.get(esp.id);
    if (!vistos) mensajesVistos.set(esp.id, (vistos = new Set()));
    const id = msg.key?.id;
    if (id && vistos.has(id)) return;
    if (id && leerAhora) vistos.add(id);

    const numero = (msg.key.senderPn || msg.key.remoteJidAlt || msg.key.participant || jid).split('@')[0].split(':')[0];
    const remitente = `${msg.pushName || 'Sin nombre'} (+${numero})${jid.endsWith('@g.us') ? ` · grupo ${esp.gruposNombres?.[jid] || esp.cfg.gruposNombres?.[jid] || ''}`.trimEnd() : ''}`;

    const guardado = { id, ts: ts || Date.now(), remitente, mime: media.mime, nombre: media.nombre, msg: { key: msg.key, message: contenido, messageTimestamp: msg.messageTimestamp } };
    if (!esp.idsGuardados) esp.idsGuardados = new Set();
    if (!id || !esp.idsGuardados.has(id)) {
      guardarMensaje(esp, guardado);
      if (id) esp.idsGuardados.add(id);
    }
    if (!leerAhora) return;
    log.info(`[${esp.id}] 📥 ${media.mime} de ${remitente}${origen !== 'nuevo' ? ` (${origen})` : ''}`);
    const tarea = new Promise((ok) =>
      encolar(() =>
        leerMensajeGuardado(esp, guardado)
          .then(ok)
          .catch((e) => {
            log.error(`[${esp.id}] No se pudo leer el archivo: ${e.message}`);
            ok('error');
          })
      )
    );
    if (esp.releerTareas) esp.releerTareas.push(tarea);
  } catch (e) {
    log.warn(`[${esp.id}] Mensaje no procesado: ${e.message}`);
  }
}

async function vincularWhatsApp(esp, n) {
  esp.codigo = null;
  esp.error = null;
  esp.numeroPedido = n || null;
  if (esp.sock) {
    try {
      esp.sock.end(undefined);
    } catch {
      /* ignore */
    }
    esp.sock = null;
  }
  if (!esp.vinculado() && fs.existsSync(esp.authDir)) {
    await fsp.rm(esp.authDir, { recursive: true, force: true }).catch(() => fsp.rename(esp.authDir, esp.authDir + '_vieja_' + Date.now()));
  }
  if (n) {
    esp.cfg.whatsapp_numero = n;
    await esp.guardarConfig();
  }
  await iniciarWhatsApp(esp);
}

async function desvincularWhatsApp(esp) {
  if (esp.sock) {
    try {
      await esp.sock.logout();
    } catch {
      /* ignore */
    }
  }
  esp.sock = null;
  await fsp.rename(esp.authDir, esp.authDir + '_cerrada_' + Date.now()).catch(() => {});
  Object.assign(esp, { estado: 'sin vincular', qr: null, codigo: null });
}

// ---------------------------------------------------------------------
// 11. Usuarios y sesiones (contraseñas guardadas con hash, nunca en texto)
// ---------------------------------------------------------------------
function hashClave(clave, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(clave), salt, 64).toString('hex');
  return { salt, hash };
}
function claveOk(u, clave) {
  const { hash } = hashClave(clave, u.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(u.hash, 'hex'));
}
function esLocal(req) {
  if (req.headers['x-forwarded-for']) return false;
  const ip = req.socket.remoteAddress || '';
  return ip === '::1' || ip.startsWith('127.') || ip.startsWith('::ffff:127.');
}
const USUARIO_OK = /^[a-z0-9][a-z0-9._-]{1,29}$/;
async function crearUsuarioDatos({ usuario, nombre, clave, espacio, admin = false }) {
  usuario = String(usuario || '').trim().toLowerCase();
  if (!USUARIO_OK.test(usuario)) throw new Error('Usuario inválido: solo letras minúsculas, números, punto o guion (2 a 30)');
  if (String(clave || '').length < 8) throw new Error('La contraseña necesita al menos 8 caracteres');
  const us = await leerUsuarios();
  if (us.some((u) => u.usuario === usuario)) throw new Error('Ese usuario ya existe');
  espacio = espacio || slug(usuario);
  if (!ID_OK.test(espacio)) throw new Error('Espacio inválido');
  if (us.some((u) => u.espacio === espacio)) throw new Error('Ese espacio ya es de otro usuario');
  us.push({ usuario, espacio, admin, ...hashClave(clave), creado: new Date().toISOString() });
  await guardarUsuarios(us);
  const esp = await obtenerEspacio(espacio);
  if (nombre) {
    esp.cfg.nombre = String(nombre).trim().slice(0, 40);
    await esp.guardarConfig();
  }
  return { usuario, espacio };
}
const leerUsuarios = async () => (await leerJson(CFG.usuariosPath, { usuarios: [] })).usuarios || [];
const guardarUsuarios = (usuarios) => escribirJson(CFG.usuariosPath, { usuarios });

let sesiones = {}; // token -> { usuario, espacio, exp }
const DIA = 86400000;
async function cargarSesiones() {
  sesiones = await leerJson(CFG.sesionesPath, {});
  const ahora = Date.now();
  for (const [t, s] of Object.entries(sesiones)) if (s.exp < ahora) delete sesiones[t];
}
const guardarSesiones = () => escribirJson(CFG.sesionesPath, sesiones);

const intentosLogin = new Map(); // ip -> { n, desde }
function demasiadosIntentos(ip) {
  const r = intentosLogin.get(ip) || { n: 0, desde: Date.now() };
  if (Date.now() - r.desde > 10 * 60000) Object.assign(r, { n: 0, desde: Date.now() });
  r.n++;
  intentosLogin.set(ip, r);
  return r.n > 8;
}

function enviarJson(res, codigo, obj) {
  res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
async function leerCuerpo(req) {
  let txt = '';
  for await (const ch of req) {
    txt += ch;
    if (txt.length > 10000) break;
  }
  try {
    return JSON.parse(txt || '{}');
  } catch {
    return {};
  }
}
// ---------------------------------------------------------------------
// 12. Servidor web: la APP (cada usuario ve solo lo suyo)
// ---------------------------------------------------------------------
const APP_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'app');
const TZ = 'America/Argentina/Buenos_Aires';
const diaAR = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ });

function leerCookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || '')
      .split(';')
      .map((c) => c.trim())
      .filter(Boolean)
      .map((c) => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)])
  );
}
// Última vez que cada espacio usó la app (para el panel de usuarios del administrador)
const ultimoUso = new Map();
// Números de uso de un espacio, sin montos ni datos de los comprobantes
function estadisticasUso(e, u) {
  const ahora = Date.now();
  let hoyN = 0,
    sem = 0,
    mes = 0,
    revisar = 0,
    ultimo = 0;
  const hoyD = diaAR(ahora);
  for (const c of e.comprobantes.values()) {
    if (c.destino === 'descartado' || c.destino === 'descartados') continue;
    const t = new Date(c.ts).getTime();
    if (c.destino === 'desconocidos') revisar++;
    if (t > ultimo) ultimo = t;
    if (ahora - t < 30 * DIA) mes++;
    if (ahora - t < 7 * DIA) sem++;
    if (diaAR(t) === hoyD) hoyN++;
  }
  let gastoMes = 0;
  const desde = new Date(ahora - 30 * DIA).toISOString().slice(0, 10);
  for (const [d, v] of Object.entries(e.procesados.gasto || {})) if (d >= desde) gastoMes += v;
  let factPend = null;
  if (tieneFacturas(e)) factPend = pf.listar(e).filter((f) => f.estado === 'pendiente').length;
  return {
    creado: u.creado || null,
    numero: e.cfg.whatsapp_numero || null,
    ultimoUso: Math.max(ultimoUso.get(e.id) || 0, e.ultimoUsoNube || 0) || null,
    ultimoMensaje: e.ultimoMensaje || null,
    ultimoComprobante: ultimo || null,
    hoy: hoyN,
    semana: sem,
    mes,
    revisar,
    cuentas: e.cuentasCfg?.cuentas?.length || 0,
    facturasPendientes: factPend,
    gastoHoy: +e.gastoHoy().toFixed(3),
    gastoMes: +gastoMes.toFixed(2),
  };
}
function sesionDe(req) {
  const t = leerCookies(req).nayes_sesion;
  const s = t && sesiones[t];
  if (!s || s.exp < Date.now()) return null;
  ultimoUso.set(s.espacio, Date.now());
  return { token: t, ...s };
}
const esHttps = (req) => req.headers['x-forwarded-proto'] === 'https';
const ipDe = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

function enPeriodo(ts, periodo) {
  const d = diaAR(ts);
  const hoyAR = diaAR(Date.now());
  if (periodo === 'hoy') return d === hoyAR;
  if (periodo === 'mes') return d.slice(0, 7) === hoyAR.slice(0, 7);
  if (periodo === 'semana') return Date.now() - new Date(ts).getTime() < 7 * DIA;
  if (periodo === '30d') return Date.now() - new Date(ts).getTime() < 30 * DIA;
  if (/^\d{4}-\d{2}-\d{2}$/.test(periodo)) return d === periodo;
  return true;
}
function aVista(c, esp) {
  const d = c.datos || {};
  const cuenta = esp.cuentasCfg.cuentas.find((x) => x.id === c.destino);
  const descartado = c.destino === 'descartados';
  return {
    hash: c.hash,
    ts: c.ts,
    cuenta_id: c.destino,
    cuenta: cuenta ? cuenta.nombre : descartado ? DESCARTADOS.nombre : 'Desconocido / Revisar',
    revisar: !cuenta && !descartado,
    descartado,
    motivo: cuenta ? null : c.motivo || (c.destino !== 'desconocidos' ? 'La cuenta ya no existe' : 'Revisar'),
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
    tiene_archivo: Boolean(c.rutaLocal),
  };
}
function listar(esp, { periodo = 'todo', cuenta = null } = {}) {
  return [...esp.comprobantes.values()]
    .filter((c) => enPeriodo(c.ts, periodo))
    .map((c) => aVista(c, esp))
    .filter((v) => (cuenta === 'descartados' ? v.descartado : !v.descartado))
    .filter((v) => !cuenta || cuenta === 'descartados' || (cuenta === 'revisar' ? v.revisar : v.cuenta_id === cuenta))
    .sort((a, b) => (a.ts < b.ts ? 1 : -1));
}

// Limpia una cuenta que llega desde la app
function limpiarCuenta(c, existentes) {
  const nombre = String(c.nombre || '').trim().slice(0, 80);
  if (!nombre) throw new Error('La cuenta necesita un nombre');
  const items = (v) =>
    lista(Array.isArray(v) ? v : String(v || '').split(/[\n,;]+/))
      .map((x) => String(x).trim())
      .filter(Boolean)
      .slice(0, 10);
  const pistas = {
    alias: items(c.pistas?.alias),
    titular: items(c.pistas?.titular),
    cbu_cvu: items(c.pistas?.cbu_cvu).map(soloDigitos).filter(Boolean),
    cuit: items(c.pistas?.cuit).map(soloDigitos).filter(Boolean),
    banco: items(c.pistas?.banco),
  };
  for (const cb of pistas.cbu_cvu) if (cb.length !== 22) throw new Error(`El CBU/CVU ${cb} no tiene 22 números`);
  for (const ct of pistas.cuit) if (ct.length !== 11) throw new Error(`El CUIT ${ct} no tiene 11 números`);
  if (!pistas.alias.length && !pistas.cbu_cvu.length && !pistas.cuit.length && !pistas.titular.length) {
    throw new Error('Cargá al menos un alias, CBU/CVU, CUIT o titular');
  }
  const previa = existentes.find((x) => x.id === c.id);
  let id = previa ? previa.id : slug(nombre) || 'cuenta';
  if (!previa) {
    let n = 2;
    const base = id;
    while (existentes.some((x) => x.id === id) || id === 'desconocidos' || id === 'revisar') id = `${base}_${n++}`;
  }
  return { ...(previa || {}), id, nombre, pistas };
}

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function iniciarServidor() {
  const srv = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const p = url.pathname;
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'same-origin');

      if (p === '/estado') {
        const n = [...espacios.values()].filter((e) => e.estado === 'conectado').length;
        return res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`Comprobantes: OK (${n} WhatsApp conectados)`);
      }

      // --- Primer usuario (solo si no hay ninguno y desde la misma compu) ---
      if (p === '/api/setup' && req.method === 'GET') {
        const vacio = !(await leerUsuarios()).length;
        return enviarJson(res, 200, { necesita: vacio, local: esLocal(req), conCodigo: Boolean(CFG.codigoInstalacion) });
      }
      if (p === '/api/setup' && req.method === 'POST') {
        if ((await leerUsuarios()).length) return enviarJson(res, 400, { error: 'Ya hay usuarios creados' });
        if (req.headers['content-type'] !== 'application/json') return enviarJson(res, 415, { error: 'JSON' });
        const b = await leerCuerpo(req);
        const codigoOk =
          CFG.codigoInstalacion &&
          String(b.codigo || '').length === CFG.codigoInstalacion.length &&
          crypto.timingSafeEqual(Buffer.from(String(b.codigo)), Buffer.from(CFG.codigoInstalacion));
        if (!esLocal(req) && !codigoOk) {
          if (demasiadosIntentos(ipDe(req))) return enviarJson(res, 429, { error: 'Demasiados intentos. Esperá unos minutos.' });
          return enviarJson(res, 403, { error: CFG.codigoInstalacion ? 'Código de instalación incorrecto' : 'El primer usuario se crea desde la compu donde corre el programa' });
        }
        const espacioLibre = fs.existsSync(path.join(CFG.espaciosDir, 'nayes')) ? 'nayes' : null;
        try {
          await crearUsuarioDatos({ usuario: b.usuario, nombre: b.nombre, clave: b.clave, espacio: espacioLibre, admin: true });
          return enviarJson(res, 200, { ok: true });
        } catch (e) {
          return enviarJson(res, 400, { error: e.message });
        }
      }

      // --- Login / logout ---
      if (p === '/api/login' && req.method === 'POST') {
        if (demasiadosIntentos(ipDe(req))) return enviarJson(res, 429, { error: 'Demasiados intentos. Esperá unos minutos.' });
        const { usuario, clave } = await leerCuerpo(req);
        const u = (await leerUsuarios()).find((x) => x.usuario === String(usuario || '').trim().toLowerCase());
        if (!u || !claveOk(u, clave || '')) return enviarJson(res, 401, { error: 'Usuario o contraseña incorrectos' });
        intentosLogin.delete(ipDe(req));
        obtenerEspacio(u.espacio)
          .then((e) => (e.nube ? null : nube.conectar(e, u.usuario, clave)))
          .catch((e) => log.warn(`[${u.espacio}] No se pudo conectar la nube: ${e.message}`));
        const token = crypto.randomBytes(32).toString('hex');
        sesiones[token] = { usuario: u.usuario, espacio: u.espacio, exp: Date.now() + 60 * DIA };
        await guardarSesiones();
        res.setHeader('Set-Cookie', `nayes_sesion=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 86400}${esHttps(req) ? '; Secure' : ''}`);
        return enviarJson(res, 200, { ok: true });
      }
      // Mudanza: la compu de internet (Railway) recibe los datos de la compu de la casa
      if (p === '/api/mudanza/recibir' && req.method === 'POST') {
        const codigo = req.headers['x-codigo'] || '';
        const esperado = env.MUDANZA_CODIGO || '';
        if (!esperado || codigo.length !== esperado.length || !crypto.timingSafeEqual(Buffer.from(codigo), Buffer.from(esperado))) return enviarJson(res, 403, { error: 'Código incorrecto' });
        if ((await leerUsuarios()).length && !env.MUDANZA_PISAR) return enviarJson(res, 409, { error: 'Este servidor ya tiene datos' });
        const partes = [];
        let total = 0;
        for await (const ch of req) {
          total += ch.length;
          if (total > 900 * 1024 * 1024) return enviarJson(res, 413, { error: 'Demasiado grande' });
          partes.push(ch);
        }
        const tgz = path.join(os.tmpdir(), 'mudanza.tgz');
        await fsp.writeFile(tgz, Buffer.concat(partes));
        await ejecutar('tar', ['-xzf', tgz, '-C', DATA_DIR]);
        await fsp.rm(tgz, { force: true });
        await fsp.rm(MUDADO_PATH, { force: true }).catch(() => {});
        log.info(`📦 Mudanza recibida (${Math.round(total / 1024)} KB). Reiniciando para arrancar con esos datos…`);
        enviarJson(res, 200, { ok: true });
        setTimeout(() => process.exit(1), 1500); // Railway lo vuelve a arrancar solo (sale con 1 para que lo reinicie)
        return;
      }
      // Olvidé mi contraseña: solo desde la misma compu donde corre el programa
      if (p === '/api/recuperar' && req.method === 'POST') {
        if (!esLocal(req)) return enviarJson(res, 403, { error: 'Solo se puede desde la compu donde está el programa' });
        const { usuario, nueva } = await leerCuerpo(req);
        if (String(nueva || '').length < 8) return enviarJson(res, 400, { error: 'La contraseña nueva necesita al menos 8 caracteres' });
        const usuarios = await leerUsuarios();
        const u = usuarios.find((x) => x.usuario === String(usuario || '').trim().toLowerCase());
        if (!u) return enviarJson(res, 400, { error: 'Ese usuario no existe' });
        const esp = await obtenerEspacio(u.espacio);
        let avisoNube = null;
        if (esp.nube) {
          try {
            await nube.cambiarClave(esp, nueva);
          } catch (e) {
            log.warn(`[${esp.id}] Nube: no se pudo cambiar la contraseña (${e.message})`);
            avisoNube = 'En la compu ya cambió. En el celu todavía sigue la contraseña vieja: avisale a Claude para arreglarlo.';
          }
        }
        Object.assign(u, hashClave(nueva));
        await guardarUsuarios(usuarios);
        for (const [t, x] of Object.entries(sesiones)) if (x.usuario === u.usuario) delete sesiones[t];
        await guardarSesiones();
        log.info(`[${esp.id}] Contraseña de ${u.usuario} cambiada desde la compu (olvidada)`);
        return enviarJson(res, 200, { ok: true, aviso: avisoNube });
      }
      if (p === '/api/logout' && req.method === 'POST') {
        const s = sesionDe(req);
        if (s) {
          delete sesiones[s.token];
          await guardarSesiones();
        }
        res.setHeader('Set-Cookie', 'nayes_sesion=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
        return enviarJson(res, 200, { ok: true });
      }

      // --- API privada: todo se resuelve dentro del espacio del usuario ---
      if (p.startsWith('/api/')) {
        const s = sesionDe(req);
        if (!s) return enviarJson(res, 401, { error: 'login' });
        if (req.method === 'POST' && req.headers['content-type'] !== 'application/json') return enviarJson(res, 415, { error: 'JSON' });
        const esp = await obtenerEspacio(s.espacio);

        const usuarios = await leerUsuarios();
        const yo = usuarios.find((u) => u.usuario === s.usuario);
        if (!yo) {
          delete sesiones[s.token];
          return enviarJson(res, 401, { error: 'login' });
        }
        if (p === '/api/yo') {
          return enviarJson(res, 200, { usuario: s.usuario, admin: Boolean(yo.admin), nombre: esp.cfg.nombre || s.usuario, whatsapp: esp.estado, cuentas: esp.cuentasCfg.cuentas.length, modulos: { facturas: tieneFacturas(esp) } });
        }
        if (p === '/api/actualizacion/instalar' && req.method === 'POST') {
          try {
            const r = await buscarActualizacion({ instalar: true });
            return enviarJson(res, 200, { ok: true, instalada: Boolean(r.instalada) });
          } catch (e) {
            return enviarJson(res, 500, { error: 'No se pudo actualizar: ' + e.message });
          }
        }
        if (p.startsWith('/api/admin/')) {
          if (!yo.admin) return enviarJson(res, 403, { error: 'Solo el administrador' });
          if (p === '/api/admin/mudanza' && req.method === 'POST') {
            if (!esLocal(req)) return enviarJson(res, 403, { error: 'Solo desde la compu del programa' });
            const { url: destino, codigo } = await leerCuerpo(req);
            try {
              const r = await mudarA(String(destino || ''), String(codigo || ''));
              return enviarJson(res, 200, { ok: true, ...r });
            } catch (e) {
              return enviarJson(res, 400, { error: e.message });
            }
          }
          if (p === '/api/admin/claves' && req.method === 'GET') {
            return enviarJson(res, 200, { anthropic: Boolean(CFG.anthropicKey) });
          }
          if (p === '/api/admin/claves' && req.method === 'POST') {
            const b = await leerCuerpo(req);
            const k = leerClavesGuardadas();
            if (b.anthropic) {
              const v = String(b.anthropic).trim();
              if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(v)) return enviarJson(res, 400, { error: 'La clave de Claude no tiene el formato correcto (empieza con sk-ant-)' });
              k.anthropic = v;
              CFG.anthropicKey = v;
              anthropic = new Anthropic({ apiKey: v, maxRetries: 4 });
            }
            await escribirJson(CLAVES_PATH, k);
            await fsp.chmod(CLAVES_PATH, 0o600).catch(() => {});
            log.info('Claves actualizadas desde la app');
            return enviarJson(res, 200, { ok: true, anthropic: Boolean(CFG.anthropicKey) });
          }
          if (p === '/api/admin/actualizacion' && req.method === 'GET') {
            return enviarJson(res, 200, { automatica: CFG.autoActualizar, ...estadoActualizacion });
          }
          if (p === '/api/admin/actualizacion' && req.method === 'POST') {
            try {
              const r = await buscarActualizacion({ instalar: true });
              return enviarJson(res, 200, r.hayNueva ? { ok: true, mensaje: 'Había una versión nueva: se instaló y se reinicia en unos segundos.' } : { ok: true, mensaje: 'Ya tenés la última versión.' });
            } catch (e) {
              return enviarJson(res, 500, { error: 'No se pudo actualizar: ' + e.message });
            }
          }
          if (p === '/api/admin/registro') {
            const txt = await fsp.readFile(path.join(DATA_DIR, 'programa.log'), 'utf8').catch(() => '');
            const lineas = txt.trim().split('\n').slice(-400).map((l) => {
              try {
                const j = JSON.parse(l);
                const hora = new Date(j.time).toLocaleString('es-AR', { timeZone: TZ });
                const extra = j.err ? ' · ' + (j.err.message || '') : '';
                return `${hora} ${j.espacio ? '[' + j.espacio + '] ' : ''}${j.msg || ''}${extra}`;
              } catch {
                return l;
              }
            });
            return enviarJson(res, 200, { lineas: lineas.reverse() });
          }
          return enviarJson(res, 404, { error: 'No existe' });
        }
        if (p.startsWith('/api/usuarios')) {
          if (!yo.admin) return enviarJson(res, 403, { error: 'Solo el administrador' });
          if (p === '/api/usuarios') {
            const lista = await Promise.all(
              usuarios.map(async (u) => {
                const e = await obtenerEspacio(u.espacio);
                return { usuario: u.usuario, nombre: e.cfg.nombre || u.usuario, admin: Boolean(u.admin), whatsapp: e.estado, yo: u.usuario === s.usuario, facturas: tieneFacturas(e), stats: estadisticasUso(e, u) };
              })
            );
            return enviarJson(res, 200, { usuarios: lista });
          }
          if (p === '/api/usuarios/crear' && req.method === 'POST') {
            const b = await leerCuerpo(req);
            try {
              await crearUsuarioDatos({ usuario: b.usuario, nombre: b.nombre, clave: b.clave });
              return enviarJson(res, 200, { ok: true });
            } catch (e) {
              return enviarJson(res, 400, { error: e.message });
            }
          }
          if (p === '/api/usuarios/borrar' && req.method === 'POST') {
            const { usuario } = await leerCuerpo(req);
            if (usuario === s.usuario) return enviarJson(res, 400, { error: 'No podés borrar tu propio usuario' });
            const u = usuarios.find((x) => x.usuario === usuario);
            if (!u) return enviarJson(res, 404, { error: 'No existe' });
            const e = espacios.get(u.espacio);
            if (e?.sock) {
              try {
                e.sock.end(undefined);
              } catch {
                /* ignore */
              }
              e.sock = null;
            }
            await guardarUsuarios(usuarios.filter((x) => x.usuario !== usuario));
            for (const [t, x] of Object.entries(sesiones)) if (x.usuario === usuario) delete sesiones[t];
            await guardarSesiones();
            return enviarJson(res, 200, { ok: true }); // sus datos quedan guardados en data/espacios por si acaso
          }
          if (p === '/api/usuarios/facturas' && req.method === 'POST') {
            const { usuario, activar } = await leerCuerpo(req);
            const u = usuarios.find((x) => x.usuario === usuario);
            if (!u) return enviarJson(res, 404, { error: 'No existe' });
            const e = await obtenerEspacio(u.espacio);
            e.cfg.modulos = { ...(e.cfg.modulos || {}), facturas: Boolean(activar) };
            await e.guardarConfig();
            return enviarJson(res, 200, { ok: true });
          }
          if (p === '/api/usuarios/clave' && req.method === 'POST') {
            const { usuario, clave } = await leerCuerpo(req);
            const u = usuarios.find((x) => x.usuario === usuario);
            if (!u) return enviarJson(res, 404, { error: 'No existe' });
            if (String(clave || '').length < 8) return enviarJson(res, 400, { error: 'La contraseña necesita al menos 8 caracteres' });
            Object.assign(u, hashClave(clave));
            await guardarUsuarios(usuarios);
            for (const [t, x] of Object.entries(sesiones)) if (x.usuario === usuario) delete sesiones[t];
            await guardarSesiones();
            return enviarJson(res, 200, { ok: true });
          }
        }
        if (p === '/api/resumen') {
          const periodo = url.searchParams.get('periodo') || 'hoy';
          const items = listar(esp, { periodo });
          const porCuenta = esp.cuentasCfg.cuentas.map((c) => {
            const its = items.filter((i) => i.cuenta_id === c.id);
            return { id: c.id, nombre: c.nombre, cant: its.length, total: its.reduce((t, i) => t + (i.monto || 0), 0) };
          });
          porCuenta.sort((a, b) => b.total - a.total || b.cant - a.cant);
          const rev = items.filter((i) => i.revisar);
          return enviarJson(res, 200, {
            periodo,
            total: items.filter((i) => !i.revisar).reduce((t, i) => t + (i.monto || 0), 0),
            cantidad: items.length,
            ordenados: items.length - rev.length,
            revisar: rev.length,
            revisarLista: rev.slice(0, 3),
            cuentas: porCuenta,
            whatsapp: esp.estado,
            actualizacion: estadoActualizacion.hay || null,
          });
        }
        if (p === '/api/cuentas') {
          return enviarJson(res, 200, { cuentas: esp.cuentasCfg.cuentas.map((c) => ({ id: c.id, nombre: c.nombre, pistas: c.pistas })) });
        }
        if (p === '/api/cuentas/guardar' && req.method === 'POST') {
          const { cuenta } = await leerCuerpo(req);
          try {
            const limpia = limpiarCuenta(cuenta || {}, esp.cuentasCfg.cuentas);
            const i = esp.cuentasCfg.cuentas.findIndex((x) => x.id === limpia.id);
            if (i >= 0) esp.cuentasCfg.cuentas[i] = limpia;
            else {
              if (esp.cuentasCfg.cuentas.length >= 50) throw new Error('Máximo 50 cuentas');
              esp.cuentasCfg.cuentas.push(limpia);
            }
            await esp.guardarCuentas();
            return enviarJson(res, 200, { ok: true, id: limpia.id });
          } catch (e) {
            return enviarJson(res, 400, { error: e.message });
          }
        }
        if (p === '/api/cuentas/borrar' && req.method === 'POST') {
          const { id } = await leerCuerpo(req);
          esp.cuentasCfg.cuentas = esp.cuentasCfg.cuentas.filter((x) => x.id !== id);
          await esp.guardarCuentas();
          return enviarJson(res, 200, { ok: true });
        }
        if (p === '/api/comprobantes') {
          const periodo = url.searchParams.get('periodo') || 'todo';
          const cuenta = url.searchParams.get('cuenta') || null;
          const q = (url.searchParams.get('q') || '').toLowerCase().trim();
          let items = listar(esp, { periodo, cuenta });
          if (q) items = items.filter((i) => [i.pagador, i.remitente, i.numero_operacion, i.cuenta, String(i.monto ?? '')].join(' ').toLowerCase().includes(q));
          return enviarJson(res, 200, { items: items.slice(0, 300) });
        }
        if (p === '/api/comprobante') {
          const c = esp.comprobantes.get(url.searchParams.get('h') || '');
          if (!c) return enviarJson(res, 404, { error: 'No existe' });
          return enviarJson(res, 200, aVista(c, esp));
        }
        if (p === '/api/archivo') {
          const c = esp.comprobantes.get(url.searchParams.get('h') || '');
          if (!c || !c.rutaLocal) return enviarJson(res, 404, { error: 'Sin archivo' });
          const ruta = path.resolve(c.rutaLocal);
          if (!ruta.startsWith(path.resolve(esp.archivosDir) + path.sep)) return enviarJson(res, 403, { error: 'Ruta inválida' });
          const buf = await fsp.readFile(ruta).catch(() => null);
          if (!buf) return enviarJson(res, 404, { error: 'Archivo no encontrado' });
          res.writeHead(200, {
            'Content-Type': aVista(c, esp).mime,
            'Cache-Control': 'private, max-age=86400',
            'Content-Disposition': `inline; filename="${path.basename(ruta)}"`,
          });
          return res.end(buf);
        }
        // ---- Sección Facturas (solo si este usuario la tiene activada) ----
        if (p.startsWith('/api/facturas')) {
          if (!tieneFacturas(esp)) return enviarJson(res, 404, { error: 'La sección Facturas no está activada' });
          try {
            if (p === '/api/facturas') return enviarJson(res, 200, { items: pf.listar(esp), apagado: false });
            if (p === '/api/facturas/estado' && req.method === 'POST') {
              const { id, estado } = await leerCuerpo(req);
              pf.cambiarEstado(esp, String(id || ''), estado);
              nube.marcarFacturasCambio(esp);
              return enviarJson(res, 200, { ok: true });
            }
            if (p === '/api/facturas/editar' && req.method === 'POST') {
              const { id, cambios } = await leerCuerpo(req);
              pf.editar(esp, String(id || ''), cambios || {});
              nube.marcarFacturasCambio(esp);
              return enviarJson(res, 200, { ok: true });
            }
            if (p === '/api/facturas/borrar' && req.method === 'POST') {
              const { id, noEra } = await leerCuerpo(req);
              pf.borrar(esp, String(id || ''), Boolean(noEra));
              nube.marcarFacturasCambio(esp);
              return enviarJson(res, 200, { ok: true });
            }
            if (p === '/api/facturas/boleta') {
              const b = await pf.boleta(esp, url.searchParams.get('f') || '');
              res.writeHead(200, { 'Content-Type': b.mime, 'Cache-Control': 'private, max-age=86400' });
              return res.end(b.buffer);
            }
            if (p === '/api/facturas/revisar' && req.method === 'POST') return enviarJson(res, 200, { ok: true, ...pf.revisarMesFondo(esp) });
          } catch (e) {
            return enviarJson(res, 400, { error: e.message });
          }
          return enviarJson(res, 404, { error: 'No existe' });
        }
        if (p === '/api/borrar' && req.method === 'POST') {
          const { hashes } = await leerCuerpo(req);
          return enviarJson(res, 200, { ok: true, borrados: await borrarComprobantes(esp, hashes) });
        }
        if (p === '/api/asignar' && req.method === 'POST') {
          const { hash, cuenta } = await leerCuerpo(req);
          const c = esp.comprobantes.get(String(hash || ''));
          const valida = ['desconocidos', 'descartados'].includes(cuenta) || esp.cuentasCfg.cuentas.some((x) => x.id === cuenta);
          if (!c || !valida) return enviarJson(res, 400, { error: 'Datos inválidos' });
          await esp.registrar({ tipo: 'reasignar', hash: c.hash, destino: cuenta });
          return enviarJson(res, 200, { ok: true });
        }
        if (p === '/api/whatsapp') {
          return enviarJson(res, 200, { estado: esp.estado, hayQr: Boolean(esp.qr), qrId: esp.qr ? sha256(esp.qr).slice(0, 12) : null, qrSegundos: CFG.qrSegundos, codigo: esp.codigo, error: esp.error || null, numero: esp.cfg.whatsapp_numero || '' });
        }
        if (p === '/api/whatsapp/qr.png') {
          if (!esp.qr) return enviarJson(res, 404, { error: 'Sin QR' });
          const png = await QRCode.toBuffer(esp.qr, { width: 360, margin: 2 });
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
          return res.end(png);
        }
        if (p === '/api/whatsapp/vincular' && req.method === 'POST') {
          const { numero } = await leerCuerpo(req);
          if (esp.estado === 'conectado') return enviarJson(res, 400, { error: 'Ya está conectado' });
          const n = soloDigitos(numero);
          if (numero && (n.length < 10 || n.length > 15)) return enviarJson(res, 400, { error: 'Número inválido. Ej: 5491123456789' });
          await vincularWhatsApp(esp, n);
          return enviarJson(res, 200, { ok: true });
        }
        if (p === '/api/grupos' && req.method === 'GET') {
          try {
            return enviarJson(res, 200, { ok: true, grupos: await listarGrupos(esp) });
          } catch (e) {
            return enviarJson(res, 400, { error: e.message });
          }
        }
        if (p === '/api/grupos' && req.method === 'POST') {
          const { ids } = await leerCuerpo(req);
          await guardarGrupos(esp, ids);
          return enviarJson(res, 200, { ok: true });
        }
        if (p === '/api/releer' && req.method === 'POST') {
          const { horas } = await leerCuerpo(req);
          const h = Math.min(Math.max(Number(horas) || 5, 1), 24 * 35);
          if (esp.estado !== 'conectado') return enviarJson(res, 400, { error: 'WhatsApp no está conectado' });
          if (esp.releyendo) return enviarJson(res, 409, { error: 'Ya está releyendo, esperá un momento' });
          esp.releyendo = true;
          try {
            return enviarJson(res, 200, await releer(esp, h));
          } finally {
            esp.releyendo = false;
          }
        }
        if (p === '/api/whatsapp/desvincular' && req.method === 'POST') {
          await desvincularWhatsApp(esp);
          return enviarJson(res, 200, { ok: true });
        }
        if (p === '/api/nube') {
          return enviarJson(res, 200, { ...nube.estadoNube(esp), link: CFG.linkApp, qr: await QRCode.toDataURL(CFG.linkApp, { width: 360, margin: 1 }) });
        }
        if (p === '/api/nube/conectar' && req.method === 'POST') {
          const { clave } = await leerCuerpo(req);
          const u = usuarios.find((x) => x.usuario === s.usuario);
          if (!u || !claveOk(u, clave || '')) return enviarJson(res, 400, { error: 'La contraseña no es correcta' });
          try {
            await nube.conectar(esp, u.usuario, clave);
            return enviarJson(res, 200, { ok: true, ...nube.estadoNube(esp), link: CFG.linkApp });
          } catch (e) {
            return enviarJson(res, 400, { error: e.message });
          }
        }
        if (p === '/api/clave' && req.method === 'POST') {
          const { actual, nueva } = await leerCuerpo(req);
          if (String(nueva || '').length < 8) return enviarJson(res, 400, { error: 'La contraseña nueva necesita al menos 8 caracteres' });
          const u = usuarios.find((x) => x.usuario === s.usuario);
          if (!u || !claveOk(u, actual || '')) return enviarJson(res, 400, { error: 'La contraseña actual no es correcta' });
          if (esp.nube) await nube.cambiarClave(esp, nueva).catch((e) => log.warn(`[${esp.id}] Nube: no se cambió la contraseña (${e.message})`));
          Object.assign(u, hashClave(nueva));
          await guardarUsuarios(usuarios);
          for (const [t, x] of Object.entries(sesiones)) if (x.usuario === s.usuario && t !== s.token) delete sesiones[t];
          await guardarSesiones();
          return enviarJson(res, 200, { ok: true });
        }
        return enviarJson(res, 404, { error: 'No existe' });
      }

      // --- Archivos de la app ---
      const archivo = p === '/' ? 'index.html' : p.slice(1);
      if (!/^[a-z0-9._-]+$/i.test(archivo)) return res.writeHead(404).end('No encontrado');
      const buf = await fsp.readFile(path.join(APP_DIR, archivo)).catch(() => null);
      if (!buf) return res.writeHead(404).end('No encontrado');
      res.writeHead(200, {
        'Content-Type': TIPOS[path.extname(archivo)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(buf);
    } catch (e) {
      log.error('Error en el servidor web: ' + e.message);
      if (!res.headersSent) res.writeHead(500).end('Error');
    }
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(CFG.puerto, CFG.host, () => {
      srv.off('error', reject);
      srv.on('error', (e) => log.error('Servidor web: ' + e.message));
      log.info(`📱 App de comprobantes: http://localhost:${CFG.puerto}`);
      resolve(srv);
    });
  });
}

// ---------------------------------------------------------------------
// 12b. Actualización automática desde GitHub
//      Baja el código nuevo, reemplaza solo los archivos del programa
//      (nunca toca data/, .env ni cuentas.json) y se reinicia solo.
// ---------------------------------------------------------------------
const APP_ROOT = path.dirname(fileURLToPath(import.meta.url));
const VERSION_PATH = path.join(DATA_DIR, 'version.txt');
let estadoActualizacion = { version: null, ultimaRevision: null, mensaje: '' };

const ejecutar = (cmd, args, opts = {}) =>
  new Promise((ok, mal) => execFile(cmd, args, { windowsHide: true, ...opts }, (e, so, se) => (e ? mal(new Error(se || e.message)) : ok(so))));

async function buscarActualizacion({ forzar = false, instalar = false } = {}) {
  estadoActualizacion.ultimaRevision = new Date().toISOString();
  const actual = (await fsp.readFile(VERSION_PATH, 'utf8').catch(() => '')).trim();
  estadoActualizacion.version = actual ? actual.slice(0, 7) : null;
  const r = await fetch(`https://api.github.com/repos/${CFG.repoGitHub}/commits/main`, { headers: { 'User-Agent': 'comprobantes' } });
  if (!r.ok) throw new Error('GitHub respondió ' + r.status);
  const info = await r.json();
  const ultima = info.sha;
  if (!ultima) throw new Error('No pude leer la versión de GitHub');
  const novedad = String(info.commit?.message || '').split('\n')[0].slice(0, 140);
  if (!actual) {
    // Primera vez: anoto la versión sin reinstalar (ya tiene el código actual)
    await fsp.writeFile(VERSION_PATH, ultima);
    estadoActualizacion.version = ultima.slice(0, 7);
    if (!forzar) return { hayNueva: false };
  }
  if (actual === ultima && !forzar) {
    estadoActualizacion.mensaje = 'Al día';
    estadoActualizacion.hay = null;
    return { hayNueva: false };
  }
  // Hay una nueva: se avisa en la app y se instala solo cuando la usuaria toca "Actualizar"
  estadoActualizacion.hay = { version: ultima.slice(0, 7), novedad };
  estadoActualizacion.mensaje = 'Hay una versión nueva';
  if (!instalar) return { hayNueva: true, instalada: false };
  log.info(`Actualización encontrada (${ultima.slice(0, 7)}). Descargando…`);
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'comprobantes-'));
  const tgz = path.join(tmp, 'codigo.tar.gz');
  const d = await fetch(`https://codeload.github.com/${CFG.repoGitHub}/tar.gz/${ultima}`);
  if (!d.ok) throw new Error('No pude descargar la actualización');
  await fsp.writeFile(tgz, Buffer.from(await d.arrayBuffer()));
  await ejecutar('tar', ['-xzf', tgz, '-C', tmp]);
  const carpeta = (await fsp.readdir(tmp, { withFileTypes: true })).find((x) => x.isDirectory())?.name;
  if (!carpeta) throw new Error('El paquete descargado está vacío');
  const origen = path.join(tmp, carpeta);
  const nunca = new Set(['data', '.env', 'cuentas.json', 'node_modules', '.git']);
  const pkgViejo = await fsp.readFile(path.join(APP_ROOT, 'package.json'), 'utf8').catch(() => '');
  const copiar = async (de, a) => {
    for (const e of await fsp.readdir(de, { withFileTypes: true })) {
      if (nunca.has(e.name)) continue;
      const o = path.join(de, e.name);
      const dst = path.join(a, e.name);
      if (e.isDirectory()) {
        await fsp.mkdir(dst, { recursive: true });
        await copiar(o, dst);
      } else await fsp.copyFile(o, dst);
    }
  };
  await copiar(origen, APP_ROOT);
  const pkgNuevo = await fsp.readFile(path.join(APP_ROOT, 'package.json'), 'utf8');
  if (pkgNuevo !== pkgViejo) {
    log.info('Instalando piezas nuevas (npm install)…');
    await ejecutar(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: APP_ROOT, shell: process.platform === 'win32' });
  }
  await fsp.writeFile(VERSION_PATH, ultima);
  await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  log.info(`✅ Actualizado a ${ultima.slice(0, 7)}. Reiniciando…`);
  reiniciarPrograma();
  return { hayNueva: true, instalada: true };
}

function reiniciarPrograma() {
  setTimeout(() => {
    if (process.platform === 'win32') {
      // En Windows nadie lo vuelve a abrir: dejo programado el arranque y cierro este
      // Arranca uno nuevo que espera a que este cierre (reintenta mientras el puerto siga ocupado)
      spawn(process.execPath, ['index.js'], { cwd: APP_ROOT, detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, NAYES_REINICIO: '1' } }).unref();
    }
    process.exit(process.platform === 'win32' ? 0 : 1); // en el servidor (Railway) se reinicia solo
  }, 1500);
}

function iniciarActualizador() {
  if (!CFG.autoActualizar) return;
  const revisar = () =>
    buscarActualizacion().catch((e) => {
      estadoActualizacion.mensaje = 'No se pudo revisar: ' + e.message;
      log.warn('Actualización: ' + e.message);
    });
  setTimeout(revisar, 60_000); // al minuto de arrancar
  setInterval(revisar, 30 * 60_000); // y cada 30 minutos
}

// ---------------------------------------------------------------------
// 13. Herramientas de consola
// ---------------------------------------------------------------------
function preguntar(rl, texto, oculto = false) {
  return new Promise((resolve) => {
    if (!oculto) return rl.question(texto, resolve);
    const salida = rl._writeToOutput;
    // Muestra un * por cada letra en vez de la contraseña
    rl._writeToOutput = (s) => {
      if (s.includes(texto)) salida.call(rl, texto + '*'.repeat(rl.line.length));
      else if (s === '\r\n' || s === '\n' || s === '\r') salida.call(rl, s);
      else salida.call(rl, '*'.repeat(s.length));
    };
    rl.question(texto, (r) => {
      rl._writeToOutput = salida;
      rl.output.write('\n');
      resolve(r);
    });
  });
}

async function crearUsuario() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
  try {
    console.log('\n=== Crear usuario de la app de comprobantes ===\n');
    const usuario = slug(await preguntar(rl, 'Nombre de usuario (sin espacios, ej: naye): '));
    if (!usuario) throw new Error('Usuario vacío');
    const us = await leerUsuarios();
    const existe = us.find((u) => u.usuario === usuario);
    if (existe) console.log(`(El usuario "${usuario}" ya existe: se le va a cambiar la contraseña.)`);
    let espacio = existe?.espacio;
    if (!espacio) {
      const sugerido = fs.existsSync(path.join(CFG.espaciosDir, 'nayes')) && !us.some((u) => u.espacio === 'nayes') ? 'nayes' : usuario;
      espacio = slug((await preguntar(rl, `Espacio de datos [${sugerido}] (Enter para aceptar): `)) || sugerido);
    }
    if (!ID_OK.test(espacio)) throw new Error('Espacio inválido');
    const nombre = existe ? null : (await preguntar(rl, 'Nombre para mostrar (ej: Juan Pérez): ')).trim();
    const c1 = await preguntar(rl, 'Contraseña (mínimo 8 caracteres): ', true);
    const c2 = await preguntar(rl, 'Repetí la contraseña: ', true);
    if (c1.length < 8) throw new Error('La contraseña necesita al menos 8 caracteres');
    if (c1 !== c2) throw new Error('Las contraseñas no coinciden');
    if (existe) Object.assign(existe, hashClave(c1));
    else us.push({ usuario, espacio, admin: !us.length, ...hashClave(c1), creado: new Date().toISOString() });
    await guardarUsuarios(us);
    const esp = await obtenerEspacio(espacio);
    if (nombre) {
      esp.cfg.nombre = nombre;
      await esp.guardarConfig();
    }
    console.log(`\n✅ Listo. Usuario "${usuario}" → espacio "${espacio}". Ya puede entrar a la app.\n`);
  } finally {
    rl.close();
  }
}

// ---------------------------------------------------------------------
// 14. Arranque
// ---------------------------------------------------------------------
const argValor = (args, nombre) => {
  const i = args.indexOf(nombre);
  return i >= 0 ? args[i + 1] : null;
};

// Lo que la app web (celu) le pide a la compu
const accionesNube = {
  async cuentasDesdeNube(esp, remotas) {
    const cfg = normalizarCuentas({ ...esp.cuentasCfg, cuentas: remotas.cuentas.map((c) => ({ ...(esp.cuentasCfg.cuentas.find((x) => x.id === c.id) || {}), ...c })) });
    esp.cuentasCfg = cfg;
    await esp.guardarCuentas({ desdeNube: remotas.actualizado });
  },
  async pedido(esp, p) {
    if (p.tipo === 'releer') {
      if (esp.estado !== 'conectado') throw new Error('WhatsApp no está conectado');
      if (esp.releyendo) throw new Error('Ya está releyendo, esperá un momento');
      esp.releyendo = true;
      try {
        return await releer(esp, Math.min(Math.max(Number(p.horas) || 5, 1), 24 * 35));
      } finally {
        esp.releyendo = false;
      }
    }
    if (p.tipo === 'asignar') {
      const c = esp.comprobantes.get(String(p.hash || ''));
      const valida = ['desconocidos', 'descartados'].includes(p.cuenta) || esp.cuentasCfg.cuentas.some((x) => x.id === p.cuenta);
      if (!c || !valida) throw new Error('Datos inválidos');
      await esp.registrar({ tipo: 'reasignar', hash: c.hash, destino: p.cuenta });
      return {};
    }
    if (p.tipo === 'vincular') {
      if (esp.estado === 'conectado') throw new Error('Ya está conectado');
      const n = soloDigitos(p.numero);
      if (p.numero && (n.length < 10 || n.length > 15)) throw new Error('Número inválido. Ej: 5491123456789');
      await vincularWhatsApp(esp, n);
      return {};
    }
    if (p.tipo === 'factura_estado') {
      pf.cambiarEstado(esp, String(p.id || ''), p.estado);
      nube.marcarFacturasCambio(esp);
      return {};
    }
    if (p.tipo === 'factura_editar') {
      pf.editar(esp, String(p.id || ''), p.cambios || {});
      nube.marcarFacturasCambio(esp);
      return {};
    }
    if (p.tipo === 'factura_borrar') {
      pf.borrar(esp, String(p.id || ''), Boolean(p.noEra));
      nube.marcarFacturasCambio(esp);
      return {};
    }
    if (p.tipo === 'grupos_listar') return { grupos: await listarGrupos(esp) };
    if (p.tipo === 'grupos_guardar') {
      await guardarGrupos(esp, p.ids);
      return {};
    }
    if (p.tipo === 'factura_revisar') {
      return pf.revisarMesFondo(esp);
    }
    if (p.tipo === 'borrar') return { borrados: await borrarComprobantes(esp, p.hashes) };
    if (p.tipo === 'actualizar') {
      const r = await buscarActualizacion({ instalar: true });
      return { instalada: Boolean(r.instalada) };
    }
    if (p.tipo === 'desvincular') {
      await desvincularWhatsApp(esp);
      return {};
    }
    throw new Error('Pedido desconocido');
  },
};

// Manda todos los datos (usuarios, WhatsApp vinculado, cuentas, comprobantes, facturas, clave de Claude)
// a la compu de internet. Después, esta compu deja de leer WhatsApp para que no lean las dos a la vez.
async function mudarA(destino, codigo) {
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(destino) && !/^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(destino)) throw new Error("Dirección inválida");
  if (!codigo) throw new Error('Falta el código');
  const base = destino.replace(/\/$/, '');
  const prueba = await fetch(base + '/api/setup', { signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!prueba || !prueba.ok) throw new Error('No se pudo conectar con el servidor de internet');
  // La clave de Claude viaja también (si estaba en .env, se pasa a claves.json)
  const k = leerClavesGuardadas();
  if (!k.anthropic && CFG.anthropicKey) await escribirJson(CLAVES_PATH, { ...k, anthropic: CFG.anthropicKey });
  // 1) Se cierran los WhatsApp de esta compu (así no quedan dos usando la misma vinculación)
  for (const esp of espacios.values()) {
    try {
      esp.sock?.end(undefined);
    } catch {
      /* nada */
    }
    esp.sock = null;
    esp.detenido = true;
  }
  nube.detener();
  await new Promise((r) => setTimeout(r, 2000));
  // 2) Se empaqueta la carpeta de datos (sin el registro de la compu)
  const tgz = path.join(os.tmpdir(), 'mudanza-' + Date.now() + '.tgz');
  await ejecutar('tar', ['-czf', tgz, '--exclude=programa.log', '--exclude=programa.pid', '--exclude=version.txt', '--exclude=atajo-grande.txt', '--exclude=mudado.json', '-C', DATA_DIR, '.']);
  const cuerpo = await fsp.readFile(tgz);
  await fsp.rm(tgz, { force: true });
  const r = await fetch(base + '/api/mudanza/recibir', { method: 'POST', headers: { 'x-codigo': codigo, 'Content-Type': 'application/gzip' }, body: cuerpo, signal: AbortSignal.timeout(300000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    // Si falló, esta compu se reinicia y vuelve a leer WhatsApp como siempre
    reiniciarPrograma();
    throw new Error(j.error || 'El servidor no aceptó la mudanza (' + r.status + ')');
  }
  await escribirJson(MUDADO_PATH, { url: base, fecha: new Date().toISOString(), kb: Math.round(cuerpo.length / 1024) });
  log.info(`🚚 Mudanza hecha a ${base}. Esta compu deja de leer WhatsApp.`);
  setTimeout(() => reiniciarPrograma(), 1500);
  return { kb: Math.round(cuerpo.length / 1024) };
}

// Después de mudarse, el ícono "Comprobantes" de la compu abre la app de internet
async function atajoAlLink() {
  if (process.platform !== 'win32') return;
  const ps = `$s=New-Object -ComObject WScript.Shell; foreach($d in @([Environment]::GetFolderPath('Desktop'),[Environment]::GetFolderPath('Programs'))){ $p=Join-Path $d 'Comprobantes.lnk'; if(Test-Path $p){ $l=$s.CreateShortcut($p); $l.Arguments='--app=${CFG.linkApp} --window-size=1280,860'; $l.Save() } }`;
  await ejecutar('powershell', ['-NoProfile', '-Command', ps]);
  // Ya no hace falta que arranque con la compu
  const inicio = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  for (const f of ['Comprobantes Nayes.vbs']) await fsp.rename(path.join(inicio, f), path.join(APP_ROOT, f + '.desactivado')).catch(() => {});
}

// La sección Facturas se activa sola para la administradora si el programa Facturas está en esta compu
const tieneFacturas = (esp) => Boolean(esp.cfg.modulos?.facturas);
async function activarFacturasSiHay() {
  const viejo = process.env.FACTURAS_URL || 'http://127.0.0.1:3000';
  const hayViejo = await fetch(viejo + '/api/estado', { signal: AbortSignal.timeout(4000) }).then((r) => r.ok).catch(() => false);
  const admin = (await leerUsuarios()).find((x) => x.admin);
  if (!admin) return;
  const esp = await obtenerEspacio(admin.espacio);
  if (hayViejo && esp.cfg.modulos?.facturas === undefined) {
    esp.cfg.modulos = { ...(esp.cfg.modulos || {}), facturas: true };
    await esp.guardarConfig();
    log.info(`[${esp.id}] Sección Facturas activada`);
  }
  if (!hayViejo || !tieneFacturas(esp)) return;
  // Pasa los pedidos del programa Facturas viejo a este (una vez) y lo apaga: ahora lo hace este programa
  if (!esp.cfg.facturasImportadas) {
    const n = await pf.importarViejo(esp, viejo);
    esp.cfg.facturasImportadas = true;
    await esp.guardarConfig();
    nube.marcarFacturasCambio(esp);
    log.info(`[${esp.id}] Se pasaron ${n} pedido(s) de factura del programa viejo`);
  }
  await fetch(viejo + '/api/apagar', { method: 'POST', signal: AbortSignal.timeout(4000) }).catch(() => {});
  log.info('Programa Facturas viejo apagado (ahora los pedidos los lee este programa)');
}

// Telegram ya no se usa: borra los archivos y datos que quedaban de eso (una sola vez, sin tocar nada más)
// Borra comprobantes para siempre (de la compu y de la nube). No se vuelven a leer aunque lleguen de nuevo.
async function borrarComprobantes(esp, hashes) {
  let n = 0;
  for (const h of [...new Set((hashes || []).map(String))].slice(0, 500)) {
    const c = esp.comprobantes.get(h);
    if (!c) continue;
    if (c.rutaLocal) {
      const ruta = path.resolve(c.rutaLocal);
      if (ruta.startsWith(path.resolve(esp.archivosDir) + path.sep)) await fsp.rm(ruta, { force: true }).catch(() => {});
    }
    await esp.registrar({ tipo: 'borrar', hash: h });
    await nube.borrarComprobante(esp, h).catch(() => {});
    n++;
  }
  if (n) log.info(`[${esp.id}] Se borraron ${n} archivo(s)`);
  return n;
}

// Cuando se carga o cambia una cuenta, los de "Revisar" que ahora coinciden se ordenan solos (sin gastar Claude)
async function reclasificar(esp) {
  let n = 0;
  for (const c of [...esp.comprobantes.values()]) {
    if (c.destino !== 'desconocidos' || c.reasignado || !c.datos || c.datos.es_comprobante_valido === false) continue;
    const d = decidirDestino(c.datos, esp.cuentasCfg);
    if (!d.esDesconocido && d.cuenta?.id) {
      await esp.registrar({ tipo: 'reasignar', hash: c.hash, destino: d.cuenta.id });
      n++;
    }
  }
  if (n) log.info(`[${esp.id}] ${n} comprobante(s) de "Revisar" se ordenaron solos con las cuentas nuevas`);
  return n;
}

// Lo que ya estaba en "Revisar" y Claude dijo que no es un comprobante pasa a "Descartadas" (una sola vez)
async function descartarViejos() {
  for (const id of await fsp.readdir(CFG.espaciosDir).catch(() => [])) {
    if (!ID_OK.test(id)) continue;
    const esp = await obtenerEspacio(id);
    if (esp.cfg.descartesHechos) continue;
    let n = 0;
    for (const c of esp.comprobantes.values()) {
      if (c.destino === 'desconocidos' && !c.reasignado && c.datos && c.datos.es_comprobante_valido === false) {
        await esp.registrar({ tipo: 'reasignar', hash: c.hash, destino: 'descartados' });
        n++;
      }
    }
    esp.cfg.descartesHechos = true;
    await esp.guardarConfig();
    if (n) log.info(`[${id}] ${n} foto(s) que no eran comprobantes pasaron a "Descartadas"`);
  }
}

// La ventana de la app en la compu ahora es grande (antes era tamaño celu): rehace el ícono una vez
async function agrandarAtajo() {
  if (process.platform !== 'win32') return;
  const marca = path.join(DATA_DIR, 'atajo-grande.txt');
  if (fs.existsSync(marca)) return;
  const ps = `$c='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'; if(!(Test-Path $c)){$c='C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'}; $s=New-Object -ComObject WScript.Shell; foreach($d in @([Environment]::GetFolderPath('Desktop'),[Environment]::GetFolderPath('Programs'))){ $p=Join-Path $d 'Comprobantes.lnk'; if(Test-Path $p){ $l=$s.CreateShortcut($p); $l.TargetPath=$c; $l.Arguments='--app=http://localhost:${CFG.puerto}/ --window-size=1280,860'; $l.Save() } }`;
  await ejecutar('powershell', ['-NoProfile', '-Command', ps]);
  await fsp.writeFile(marca, new Date().toISOString());
}

async function limpiarTelegram() {
  for (const f of ['2-VER-IDS-TELEGRAM.bat', '3-CREAR-TEMAS-TELEGRAM.bat', '4-CREAR-USUARIO.bat', '1-INICIAR.bat', 'Abrir app de comprobantes.url']) await fsp.rm(path.join(APP_ROOT, f), { force: true }).catch(() => {});
  const k = leerClavesGuardadas();
  if (k.telegram) {
    delete k.telegram;
    await escribirJson(CLAVES_PATH, k);
  }
  const envPath = path.join(APP_ROOT, '.env');
  const env0 = await fsp.readFile(envPath, 'utf8').catch(() => null);
  if (env0 && /^\s*TELEGRAM_/m.test(env0)) await fsp.writeFile(envPath, env0.split(/\r?\n/).filter((l) => !/^\s*TELEGRAM_/.test(l)).join('\n'));
  for (const id of await fsp.readdir(CFG.espaciosDir).catch(() => [])) {
    const cp = path.join(CFG.espaciosDir, id, 'config.json');
    const cfg = await leerJson(cp, null);
    if (cfg && Object.keys(cfg).some((x) => x.startsWith('telegram_'))) {
      for (const x of Object.keys(cfg)) if (x.startsWith('telegram_')) delete cfg[x];
      await escribirJson(cp, cfg);
    }
    const cc = path.join(CFG.espaciosDir, id, 'cuentas.json');
    const ct = await leerJson(cc, null);
    if (ct && JSON.stringify(ct).includes('telegram_')) {
      for (const c of [...(ct.cuentas || []), ct.desconocido || {}]) for (const x of Object.keys(c)) if (x.startsWith('telegram_')) delete c[x];
      await escribirJson(cc, ct);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  await asegurarDir(CFG.espaciosDir);
  await migrarDatosViejos();
  await limpiarTelegram().catch((e) => log.warn('Limpieza de Telegram: ' + e.message));
  agrandarAtajo().catch(() => {});
  descartarViejos()
    .then(async () => {
      for (const id of await fsp.readdir(CFG.espaciosDir).catch(() => [])) if (ID_OK.test(id)) await reclasificar(await obtenerEspacio(id));
    })
    .catch((e) => log.warn('Descartar/reclasificar: ' + e.message));

  if (args.includes('--crear-usuario')) return crearUsuario();

  const rutaProbar = argValor(args, '--probar');
  if (rutaProbar) {
    const esp = await obtenerEspacio(argValor(args, '--espacio') || 'nayes');
    const buffer = await fsp.readFile(rutaProbar);
    const e = rutaProbar.toLowerCase().split('.').pop();
    const mime = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[e];
    if (!mime) throw new Error('Formato no soportado: ' + e);
    delete esp.procesados.hashes[sha256(buffer)];
    const r = await procesarArchivo({ esp, buffer, mime, nombreOriginal: path.basename(rutaProbar), remitente: 'prueba local' });
    console.log(JSON.stringify(r?.datos, null, 2));
    console.log('\nDestino:', r?.decision?.cuenta?.nombre, '\n\n' + (r?.caption || '').replace(/<[^>]+>/g, ''));
    return;
  }

  if (!CFG.anthropicKey) log.warn('⚠️ Falta la clave de Claude: cargala en la app (Ajustes → Claves) o en el .env');
  await cargarSesiones();

  // Primero la app: si el puerto está ocupado es porque el programa ya está abierto → no abrir otro
  try {
    // Si viene de una actualización, espera hasta 30 s a que se cierre la versión vieja
    for (let i = 0; ; i++) {
      try {
        await iniciarServidor();
        break;
      } catch (e) {
        if (e.code !== 'EADDRINUSE' || !process.env.NAYES_REINICIO || i >= 30) throw e;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  } catch (e) {
    if (e.code === 'EADDRINUSE') {
      log.error(`El programa ya está abierto (el puerto ${CFG.puerto} está en uso). No se abre otro para no duplicar WhatsApp.`);
      process.exit(0);
    }
    throw e;
  }
  await fsp.writeFile(path.join(DATA_DIR, 'programa.pid'), String(process.pid)).catch(() => {});
  if (CFG.adminKey) {
    leerGastoReal();
    setInterval(leerGastoReal, 60 * 60 * 1000).unref?.();
  }
  if (!mudado) nube.iniciar({
    espacios,
    log,
    acciones: accionesNube,
    extraEstado: (esp) => ({ actualizacion: estadoActualizacion.hay || null, modulos: { facturas: tieneFacturas(esp) }, ia: esp.resumenGastoIA() }),
    facturas: { activa: tieneFacturas, listar: pf.listar, boleta: pf.boleta },
  });
  pf.configurar({
    log,
    claude: () => anthropic,
    modelo: CFG.modelo,
    precioIn: CFG.precioInputMTok,
    precioOut: CFG.precioOutputMTok,
    modeloFuerte: CFG.modeloFuerte,
    precioFuerteIn: CFG.precioFuerteIn,
    precioFuerteOut: CFG.precioFuerteOut,
    sumarGasto: (esp, usd) => esp.sumarGastoIA('facturas', usd),
    // Fotos guardadas de clientes desde una fecha (para buscar tickets en "Revisar el mes")
    fotosGuardadas: async (esp, desde) => {
      const txt = await fsp.readFile(esp.mensajesPath, 'utf8').catch(() => '');
      const out = [];
      const ya = new Set();
      for (const l of txt.split('\n')) {
        if (!l.trim()) continue;
        try {
          const g = JSON.parse(l, BufferJSON.reviver);
          const jid = g.msg?.key?.remoteJid || '';
          if (g.ts < desde || ya.has(g.id) || g.msg?.key?.fromMe || !String(g.mime).startsWith('image/') || !jid || jid.endsWith('@g.us')) continue;
          ya.add(g.id);
          out.push({ id: g.id, jid, ts: g.ts, nombre: g.remitente || '', descargar: () => downloadMediaMessage(g.msg, 'buffer', {}, { logger: pino({ level: 'warn' }), reuploadRequest: esp.sock?.updateMediaMessage }) });
        } catch {
          /* línea rota */
        }
      }
      return out;
    },
    // Pide al celu los mensajes viejos de un solo chat (para Facturas). Devuelve false si no se puede
    pedirHistorial: async (esp, jid, ancla) => {
      if (!esp.sock) return false;
      if (!ancla) {
        if (!esp.chats) esp.chats = await leerJson(path.join(esp.dir, 'chats.json'), {});
        ancla = esp.chats[jid]?.nuevo;
      }
      if (!ancla?.key?.id) return false;
      await esp.sock.fetchMessageHistory(50, ancla.key, ancla.ts);
      return true;
    },
    // true si esa foto ya se leyó como comprobante de pago (no es un ticket)
    esComprobante: (esp, buffer) => {
      const h = esp.procesados.hashes[sha256(buffer)];
      return Boolean(h && h.destino && !['descartado', 'descartados', 'desconocidos'].includes(h.destino));
    },
  });
  if (mudado) {
    // Esta compu ya no hace nada: la app funciona en internet. Se apaga el Facturas viejo por las dudas.
    log.info(`Este programa se mudó a internet (${mudado.url}). En esta compu no se lee WhatsApp.`);
    fetch('http://127.0.0.1:3000/api/apagar', { method: 'POST', signal: AbortSignal.timeout(4000) }).catch(() => {});
    atajoAlLink().catch(() => {});
    return;
  }
  activarFacturasSiHay().catch((e) => log.warn('Facturas: ' + e.message));
  iniciarActualizador();

  // Carga todos los espacios y conecta los WhatsApp que ya estaban vinculados
  const ids = (await fsp.readdir(CFG.espaciosDir, { withFileTypes: true })).filter((d) => d.isDirectory() && ID_OK.test(d.name)).map((d) => d.name);
  for (const id of ids) {
    const esp = await obtenerEspacio(id);
    await limpiarMensajes(esp).catch(() => {});
    if (esp.vinculado()) iniciarWhatsApp(esp).catch((e) => log.error(`[${id}] ${e.message}`));
    else log.info(`[${id}] WhatsApp sin vincular: vinculalo desde la app (Ajustes → WhatsApp).`);
  }
  const us = await leerUsuarios();
  if (!us.length) log.warn(`⚠️ Todavía no hay usuarios: abrí http://localhost:${CFG.puerto} en esta compu para crear el primero.`);
}

process.on('unhandledRejection', (e) => log.error('Promesa rechazada: ' + (e?.stack || e)));
main().catch((e) => {
  log.error(e?.stack || String(e));
  process.exit(1);
});
