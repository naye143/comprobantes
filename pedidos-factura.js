// Pedidos de factura (antes era el programa "Facturas" aparte).
// Usa la misma conexión de WhatsApp que los comprobantes y Claude para entender los mensajes.
// Solo lee: nunca manda mensajes ni marca nada como leído.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';

let ctx = null; // { log, claude: () => cliente de Anthropic, modelo, sumarGasto(esp, usd), precioIn, precioOut }
export function configurar(c) {
  ctx = c;
}

const DIA = 864e5;
const RE_FACTURA = /\b(fa?c?t?u+ra|fatura|factur\w*|fact\.?\s?[abc]\b|fc\s?[abc]?\b|fac\s?[abc]\b|comprobante fiscal|cuit|cuil|raz[oó]n social|responsable inscripto|resp\.? insc|monotribut\w*|consumidor final)/i;
// Mensajes que son solo la letra: "A", "la B", "b porfa"
const RE_LETRA = /^\s*(la\s+|una\s+)?(fact?\w*\s+)?[abc]\s*[.!]*\s*(porfa|por favor|xfa|gracias|plis|pls)?\s*[.!]*\s*$/i;
const pareceFactura = (t) => RE_FACTURA.test(t) || RE_CUIT.test(t) || RE_LETRA.test(t);
const RE_CUIT = /\b(20|23|24|27|30|33|34)[-\s.]?\d{8}[-\s.]?\d\b/;
const RE_FACTURA_ENVIADA = /(te (mando|paso|env[ií]o) (la )?factura|ah[ií] (va|te va|tenes|tenés) (la )?factura|ya (est[aá] )?facturad|factura (enviada|adjunta))/i;
// Un PDF que manda el local cuenta como factura solo si su nombre lo parece (no presupuestos, remitos, listas…)
// Las facturas de ARCA/AFIP suelen llamarse CUIT_tipo_puntoDeVenta_numero (ej 20940100055_001_00003_00001906.pdf)
const pdfEsFactura = (nombre) => !/presupuesto|remito|pedido|cat[aá]logo|lista|precio|cotiz/i.test(nombre) && (/factura|\bfc\b|\bfact\b/i.test(nombre) || /\d{11}_\d{3}_\d{5}_\d{8}/.test(nombre));
// CUIT/CUIL: el último número es de control. Si no cierra, la IA lo leyó mal (o el cliente lo escribió mal)
export function cuitValido(c) {
  const d = String(c || '').replace(/\D/g, '');
  if (d.length !== 11) return false;
  const p = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const s = p.reduce((t, x, i) => t + x * Number(d[i]), 0);
  let v = 11 - (s % 11);
  if (v === 11) v = 0;
  if (v === 10) return false;
  return v === Number(d[10]);
}
const formatoCuit = (c) => {
  const d = String(c || '').replace(/\D/g, '');
  return d.length === 11 ? `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}` : String(c || '');
};

// Correcciones que hizo la dueña: se le muestran a la IA como ejemplos para que no repita el error
function aprender(esp, ej) {
  const d = cargar(esp).datos;
  d.aprendizajes = [...(d.aprendizajes || []), { ...ej, fecha: new Date().toISOString() }].slice(-25);
}
function textoAprendizajes(esp) {
  const a = cargar(esp).datos.aprendizajes || [];
  if (!a.length) return '';
  const l = a.map((x) => {
    const chat = (x.mensajes || []).slice(-4).map((m) => String(m).replace(/^\[[^\]]*\]\s*/, '').slice(0, 160)).join(' | ');
    if (x.t === 'no_era') return `- NO era pedido de factura (lo anotaste mal). Chat: ${chat || '(solo foto)'}${x.detalle ? ` · Foto: ${x.detalle}` : ''}`;
    return `- Corrección de "${x.campo}": pusiste "${x.ia || '(vacío)'}" y lo correcto era "${x.bien}". Chat: ${chat || '(solo foto)'}`;
  });
  return `\n\nCORRECCIONES QUE HIZO LA DUEÑA EN PEDIDOS ANTERIORES (aprendé de esto y no repitas esos errores):\n${l.join('\n')}`;
}

export function editar(esp, id, cambios) {
  const f = cargar(esp).datos.facturas.find((x) => String(x.id) === String(id));
  if (!f) throw new Error('No encontrada');
  const campos = { cliente: 'cliente_nombre_o_razon_social', cuit: 'cuit', condicion_iva: 'condicion_iva', monto: 'monto_total' };
  for (const [k, campo] of Object.entries(campos)) {
    if (cambios[k] === undefined) continue;
    let v = String(cambios[k] || '').trim().slice(0, 120);
    if (k === 'cuit') v = formatoCuit(v);
    if (k === 'condicion_iva' && !CONDICIONES.includes(v)) continue;
    if (v === String(f[campo] || '')) continue;
    aprender(esp, { t: 'corregido', campo: k, ia: f[campo] || '', bien: v, mensajes: f.mensajes || [] });
    f[campo] = v;
  }
  f.dudoso = false;
  f.motivo_duda = '';
  f.actualizado_en = new Date().toISOString();
  guardar(esp);
}

const CONDICIONES = ['Responsable Inscripto', 'Monotributo', 'Consumidor Final', 'Exento', 'No especificado'];

// ---------- Datos de cada usuario ----------
const rutaDatos = (esp) => path.join(esp.dir, 'facturas.json');
const dirBoletas = (esp) => path.join(esp.dir, 'boletas');
const dirFotos = (esp) => path.join(esp.dir, 'fotos-chat');

function cargar(esp) {
  if (esp.fact) return esp.fact;
  let d = { facturas: [] };
  try {
    d = JSON.parse(fs.readFileSync(rutaDatos(esp), 'utf8'));
    if (!Array.isArray(d.facturas)) d.facturas = [];
  } catch {
    /* todavía no hay */
  }
  let chats = {};
  try {
    chats = JSON.parse(fs.readFileSync(path.join(esp.dir, 'chatlog.json'), 'utf8'));
  } catch {
    /* nada */
  }
  esp.fact = { datos: d, chats, timers: new Map() };
  return esp.fact;
}
function guardar(esp) {
  const f = cargar(esp);
  const tmp = rutaDatos(esp) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(f.datos, null, 1));
  fs.renameSync(tmp, rutaDatos(esp));
  esp.factCambio = Date.now();
}
function guardarChats(esp) {
  clearTimeout(esp.factChatT);
  esp.factChatT = setTimeout(() => {
    const f = cargar(esp);
    // solo lo de los últimos 45 días
    const lim = Date.now() - 45 * DIA;
    for (const [jid, c] of Object.entries(f.chats)) {
      c.msgs = (c.msgs || []).filter((m) => m.ts >= lim).slice(-150);
      if (!c.msgs.length) delete f.chats[jid];
    }
    fsp.writeFile(path.join(esp.dir, 'chatlog.json'), JSON.stringify(f.chats)).catch(() => {});
  }, 4000);
}

// ---------- Lo que ve la app ----------
export function listar(esp) {
  const { facturas } = cargar(esp).datos;
  return facturas
    .map((f) => ({
      id: String(f.id),
      estado: f.estado === 'facturada' ? 'facturada' : 'pendiente',
      creado_en: f.creado_en || null,
      ms: new Date(f.creado_en || 0).getTime() || 0,
      facturada_en: f.facturada_en || null,
      detectada_en_chat: Boolean(f.detectada_en_chat),
      cliente: f.cliente_nombre_o_razon_social || '',
      contacto: f.nombre_contacto || '',
      telefono: f.telefono || '',
      cuit: f.cuit || '',
      cuit_ok: !f.cuit || cuitValido(f.cuit),
      condicion_iva: f.condicion_iva || '',
      detalle: f.detalle_boleta || '',
      monto: f.monto_total || '',
      dudoso: f.dudoso === true || f.dudoso === 'true' || f.dudoso === 'True',
      motivo_duda: f.motivo_duda || '',
      boleta: f.boleta || null,
      mensajes: Array.isArray(f.mensajes) ? f.mensajes.slice(-12).map((x) => String(x).slice(0, 400)) : [],
    }))
    .sort((a, b) => b.ms - a.ms);
}

export function cambiarEstado(esp, id, estado) {
  if (!['pendiente', 'facturada'].includes(estado)) throw new Error('Estado inválido');
  const f = cargar(esp).datos.facturas.find((x) => String(x.id) === String(id));
  if (!f) throw new Error('No encontrada');
  f.estado = estado;
  if (estado === 'facturada') f.facturada_en = new Date().toISOString();
  else delete f.facturada_en;
  delete f.detectada_en_chat;
  guardar(esp);
}

export function borrar(esp, id, noEra = false) {
  const d = cargar(esp).datos;
  const i = d.facturas.findIndex((x) => String(x.id) === String(id));
  if (i < 0) throw new Error('No encontrada');
  const [f] = d.facturas.splice(i, 1);
  if (noEra) aprender(esp, { t: 'no_era', mensajes: f.mensajes || [], detalle: f.detalle_boleta || '' });
  guardar(esp);
  if (f.boleta && !d.facturas.some((x) => x.boleta === f.boleta)) fsp.rm(path.join(dirBoletas(esp), path.basename(f.boleta)), { force: true }).catch(() => {});
}

export async function boleta(esp, nombre) {
  const buffer = await fsp.readFile(path.join(dirBoletas(esp), path.basename(String(nombre))));
  return { mime: 'image/jpeg', buffer };
}

// ---------- Lo que llega por WhatsApp ----------
function textoDe(c) {
  if (!c) return '';
  return (
    c.conversation ||
    c.extendedTextMessage?.text ||
    c.imageMessage?.caption ||
    c.documentMessage?.caption ||
    c.documentMessage?.fileName ||
    c.videoMessage?.caption ||
    ''
  );
}
function tipoDe(c) {
  if (!c) return null;
  if (c.imageMessage) return 'foto';
  if (c.documentMessage) return /pdf/i.test(c.documentMessage.mimetype || c.documentMessage.fileName || '') ? 'pdf' : 'archivo';
  if (c.audioMessage) return 'audio';
  if (c.stickerMessage) return 'sticker';
  if (c.videoMessage) return 'video';
  return null;
}

// Se llama con cada mensaje de un chat (del cliente o del local)
export function anotar(esp, msg, contenido, ts) {
  const jid = msg.key?.remoteJid || '';
  if (!jid || jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return;
  const f = cargar(esp);
  const texto = textoDe(contenido).slice(0, 600);
  const tipo = tipoDe(contenido);
  if (!texto && !tipo) return;
  const c = (f.chats[jid] ||= { msgs: [] });
  if (!msg.key.fromMe && msg.pushName) c.nombre = msg.pushName;
  const numero = (msg.key.senderPn || msg.key.remoteJidAlt || jid).split('@')[0].split(':')[0];
  if (/^\d{8,15}$/.test(numero)) c.telefono = '+' + numero;
  if (c.msgs.some((m) => m.id === msg.key.id)) return;
  c.msgs.push({ id: msg.key.id, ts: ts || Date.now(), local: Boolean(msg.key.fromMe), texto, tipo });
  c.msgs.sort((a, b) => a.ts - b.ts);
  guardarChats(esp);

  const reciente = Date.now() - (ts || Date.now()) < 2 * DIA;
  if (!reciente) return;
  if (msg.key.fromMe) {
    // El local mandó un PDF o dijo "te mando la factura": el pendiente de ese chat queda como hecho
    if ((tipo === 'pdf' && pdfEsFactura(texto)) || RE_FACTURA_ENVIADA.test(texto)) marcarHechaPorChat(esp, jid);
  } else if (pareceFactura(texto)) {
    disparar(esp, jid);
  }
}

// Foto que mandó un cliente (se guarda chica, para mostrarle a Claude las últimas 3 del chat)
export async function anotarFoto(esp, jid, buffer, msgId) {
  if (!jid || jid.endsWith('@g.us')) return;
  try {
    await fsp.mkdir(dirFotos(esp), { recursive: true });
    const chica = await sharp(buffer).rotate().resize({ width: 1400, height: 2400, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer();
    const nombre = `${Date.now()}_${String(msgId || '').replace(/[^\w-]/g, '').slice(0, 30)}.jpg`;
    await fsp.writeFile(path.join(dirFotos(esp), nombre), chica);
    const c = (cargar(esp).chats[jid] ||= { msgs: [] });
    c.fotos = [...(c.fotos || []), { archivo: nombre, ts: Date.now() }].slice(-8);
    guardarChats(esp);
  } catch {
    /* no se pudo achicar: no importa */
  }
}

function marcarHechaPorChat(esp, jid) {
  const lim = Date.now() - 45 * DIA;
  const f = cargar(esp)
    .datos.facturas.filter((x) => x.chat_id === jid && x.estado === 'pendiente' && new Date(x.creado_en).getTime() >= lim)
    .sort((a, b) => String(b.creado_en).localeCompare(String(a.creado_en)))[0];
  if (!f) return;
  f.estado = 'facturada';
  f.facturada_en = new Date().toISOString();
  f.detectada_en_chat = true;
  guardar(esp);
  ctx?.log.info(`[${esp.id}] 🧾 Factura marcada como hecha (se vio en el chat): ${f.cliente_nombre_o_razon_social || f.nombre_contacto || jid}`);
}

// Espera un poco (el cliente suele mandar foto y texto por separado) y analiza el chat
export function disparar(esp, jid, demora = 45000) {
  const f = cargar(esp);
  clearTimeout(f.timers.get(jid));
  f.timers.set(
    jid,
    setTimeout(() => {
      f.timers.delete(jid);
      analizarChat(esp, jid).catch((e) => ctx?.log.warn(`[${esp.id}] Facturas: no se pudo analizar un chat (${e.message})`));
    }, demora)
  );
}

const fechaCorta = (ms) => new Date(ms).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

const HERRAMIENTA = {
  name: 'registrar_pedido_factura',
  description: 'Registra si el cliente pide factura y los datos para hacerla.',
  input_schema: {
    type: 'object',
    properties: {
      pidio_factura: { type: 'boolean' },
      cliente_nombre_o_razon_social: { type: 'string' },
      cuit: { type: 'string' },
      condicion_iva: { type: 'string', enum: CONDICIONES },
      detalle_boleta: { type: 'string' },
      monto_total: { type: 'string' },
      telefono: { type: 'string' },
      ya_facturada: { type: 'boolean' },
      imagen_boleta: { type: 'integer' },
      es_seguro: { type: 'boolean' },
      motivo_duda: { type: 'string' },
    },
    required: ['pidio_factura', 'cliente_nombre_o_razon_social', 'cuit', 'condicion_iva', 'detalle_boleta', 'monto_total', 'telefono', 'ya_facturada', 'imagen_boleta', 'es_seguro', 'motivo_duda'],
  },
};

const INSTRUCCIONES = `Sos un asistente administrativo de un negocio mayorista de ropa en Argentina.
Te paso mensajes de un chat de WhatsApp entre el LOCAL y un CLIENTE y, a veces, fotos numeradas que mandó el cliente.
Muchos clientes piden factura SIN decirlo bien: mandan solo la foto del ticket o la boleta de compra del local, o escriben solo la letra ("A", "B", "la A porfa"), o escriben mal ("fatura", "factu", "fc b"), o mandan solo el CUIT (con o sin guiones, ej 20345678901).
Leé TODO lo que se habló ese día. Si parece que el cliente está recordando o reclamando una factura ("y la factura?", "la A que te pedí"), mirá también los días anteriores para encontrar el ticket, el monto y los datos.
1. pidio_factura: true si el cliente quiere factura. Cuenta: foto de un TICKET o BOLETA de compra del local (aunque no diga nada); pedirla con palabras aunque estén mal escritas; escribir solo la letra A, B o C; mandar un CUIT/CUIL (11 dígitos, con o sin guiones), razón social o condición de IVA. NO cuenta: un REMITO, una nota de pedido o un presupuesto solos (sin ticket, sin letra, sin CUIT ni pedido con palabras); comprobantes de transferencia o de pago solos; fotos de prendas o catálogo; saludos; consultas de precio o stock; un número que claramente es un DNI (7-8 dígitos), un teléfono o un número de pedido.
2. cliente_nombre_o_razon_social: nombre o razón social para la factura. Si no aparece, "".
3. cuit: formato XX-XXXXXXXX-X si podés armarlo (11 dígitos), del texto o de la foto. Si no, "".
4. condicion_iva: una de la lista. Si pide "factura A" suele ser Responsable Inscripto.
5. detalle_boleta: resumen breve (máx. 200 caracteres) del ticket: productos, cantidades, fecha, número. Si no hay ticket, lo que dice el chat de la compra.
6. monto_total: total del ticket tal como figura (ej "45.800,00"). Si no hay, "".
7. telefono: el teléfono del chat que te paso, salvo que el cliente indique otro.
8. ya_facturada: true si DESPUÉS del pedido el LOCAL ya mandó la factura (un PDF de factura electrónica, una imagen de factura, o "te mando la factura"). Un PRESUPUESTO, remito, lista de precios o cuenta de calculadora NO es la factura. Si no estás segura, false.
9. imagen_boleta: número de la foto que es el ticket/boleta (1, 2, 3...). Si ninguna, 0.
10. es_seguro: true si estás segura de pidio_factura (la foto de un ticket o boleta del local ya alcanza para estar segura: todos los tickets dicen "Documento NO válido como factura", eso es normal); false si hay dudas (foto borrosa, número que podría ser DNI o teléfono, CUIT sin contexto, mensaje ambiguo).
11. motivo_duda: si es_seguro es false, la duda en una frase corta y simple. Si no, "".
No inventes datos.`;

async function analizarChat(esp, jid, opts = {}) {
  if (!ctx?.claude()) throw new Error('Falta la clave de Claude');
  const f = cargar(esp);
  const c = f.chats[jid] || { msgs: [] };
  const extra = opts.extra || [];
  if (!c.msgs?.length && !extra.length) return 'nada';
  // Si ya hay un pedido pendiente de este chat en los últimos 30 min, se actualiza ese
  // Todo lo del día del último mensaje, y además lo de los días anteriores (hasta 10 días) por si el cliente "recuerda" un pedido viejo
  const ultimo = opts.dia || c.msgs[c.msgs.length - 1].ts;
  const iniDia = new Date(ultimo);
  iniDia.setHours(0, 0, 0, 0);
  const finDia = iniDia.getTime() + DIA;
  const linea = (m) => `[${fechaCorta(m.ts)}] ${m.local ? 'LOCAL' : 'CLIENTE'}: ${m.tipo ? `(${m.tipo}) ` : ''}${m.texto || ''}`.trim();
  const deHoy = c.msgs.filter((m) => m.ts >= iniDia.getTime() && m.ts < finDia).slice(-80);
  const antes = c.msgs.filter((m) => m.ts < iniDia.getTime() && m.ts >= iniDia.getTime() - 10 * DIA).slice(-50);
  const lineas = deHoy.map(linea);
  const lineasAntes = antes.map(linea);
  const fotos = [];
  for (const ft of c.fotos || []) {
    if (ft.ts < iniDia.getTime() - 10 * DIA || ft.ts >= finDia) continue;
    const b = await fsp.readFile(path.join(dirFotos(esp), ft.archivo)).catch(() => null);
    if (b) fotos.push({ archivo: ft.archivo, b, ts: ft.ts });
  }
  fotos.push(...extra);
  const contenido = [{ type: 'text', text: `${INSTRUCCIONES}${textoAprendizajes(esp)}\n\nTeléfono del chat: ${c.telefono || jid.split('@')[0]}\n\n${lineasAntes.length ? `--- DÍAS ANTERIORES (solo para contexto: si el cliente hoy recuerda o reclama una factura, buscá acá el ticket, el monto o los datos) ---\n${lineasAntes.join('\n')}\n\n` : ''}--- MENSAJES DE ESE DÍA (del más viejo al más nuevo) ---\n${lineas.join('\n') || '(no hay mensajes de texto guardados de ese día: decidí por las fotos)'}` }];
  fotos.forEach((ft, i) => {
    contenido.push({ type: 'text', text: `Foto ${i + 1} (mandada el ${fechaCorta(ft.ts)}):` });
    contenido.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: ft.b.toString('base64') } });
  });
  const preguntar = async (modelo, pIn, pOut) => {
    const res = await ctx.claude().messages.create({
      model: modelo,
      max_tokens: 800,
      tools: [HERRAMIENTA],
      tool_choice: { type: 'tool', name: HERRAMIENTA.name },
      messages: [{ role: 'user', content: contenido }],
    });
    const u = res.usage || {};
    ctx.sumarGasto(esp, ((u.input_tokens || 0) * pIn + (u.output_tokens || 0) * pOut) / 1e6);
    const x = res.content.find((b) => b.type === 'tool_use')?.input;
    if (!x) throw new Error('Claude no devolvió los datos');
    return x;
  };
  let r = await preguntar(ctx.modelo, ctx.precioIn, ctx.precioOut);
  const cuitMal = (x) => x.cuit && !cuitValido(x.cuit);
  // Para no saltearse ningún pedido: si la IA rápida duda, o dice que NO pidió factura pero hay
  // señales (palabras de factura, letra, CUIT o fotos del cliente ese día), lo mira la IA más inteligente
  const senal = deHoy.some((m) => !m.local && pareceFactura(m.texto || '')) || fotos.length > 0;
  if (ctx.modeloFuerte && (!r.es_seguro || (!r.pidio_factura && senal))) {
    try {
      r = await preguntar(ctx.modeloFuerte, ctx.precioFuerteIn, ctx.precioFuerteOut);
      r.revisado_fuerte = true;
    } catch (e) {
      ctx.log.warn(`[${esp.id}] Facturas: la IA más inteligente no respondió (${e.message}); queda lo de la rápida`);
    }
  }
  if (r.cuit) r.cuit = formatoCuit(r.cuit);
  if (r.pidio_factura && cuitMal(r)) {
    r.es_seguro = false;
    r.motivo_duda = `El CUIT ${r.cuit} no es válido (algún número está mal leído o mal escrito). Revisalo antes de facturar.`;
  }
  if (!r.pidio_factura && r.es_seguro) return 'nada';

  const dudoso = !r.es_seguro;
  let elegida = r.imagen_boleta >= 1 && r.imagen_boleta <= fotos.length ? fotos[r.imagen_boleta - 1] : null;
  if (!elegida && dudoso && fotos.length) elegida = fotos[fotos.length - 1];
  let nombreBoleta = null;
  if (elegida) {
    await fsp.mkdir(dirBoletas(esp), { recursive: true });
    nombreBoleta = elegida.archivo;
    await fsp.writeFile(path.join(dirBoletas(esp), nombreBoleta), elegida.b);
  }
  const datos = {
    cliente_nombre_o_razon_social: r.cliente_nombre_o_razon_social || '',
    cuit: r.cuit || '',
    condicion_iva: r.condicion_iva || 'No especificado',
    detalle_boleta: r.detalle_boleta || '',
    monto_total: r.monto_total || '',
    telefono: r.telefono || c.telefono || (/^\d{8,15}$/.test(jid.split('@')[0]) ? '+' + jid.split('@')[0] : ''),
    dudoso,
    motivo_duda: dudoso ? r.motivo_duda || 'No se sabe bien si pidió factura.' : '',
    nombre_contacto: c.nombre || opts.nombre || '',
    chat_id: jid,
    mensajes: lineas,
  };
  if (nombreBoleta) datos.boleta = nombreBoleta;
  if (r.ya_facturada) Object.assign(datos, { estado: 'facturada', facturada_en: new Date().toISOString(), detectada_en_chat: true });

  const lista = f.datos.facturas;
  const lim = Date.now() - 30 * 60 * 1000;
  const existente = opts.dia
    ? lista.find((x) => x.chat_id === jid && Math.abs(new Date(x.creado_en).getTime() - opts.dia) < DIA)
    : lista.find((x) => x.chat_id === jid && x.estado === 'pendiente' && new Date(x.actualizado_en || x.creado_en).getTime() >= lim) ||
      (montoN(r.monto_total) && lista.find((x) => x.chat_id === jid && x.estado === 'pendiente' && montoN(x.monto_total) === montoN(r.monto_total) && Date.now() - new Date(x.creado_en).getTime() < 3 * DIA));
  if (existente) {
    if (!dudoso) existente.motivo_duda = '';
    for (const [k, v] of Object.entries(datos)) if (v !== null && v !== undefined && v !== '' && v !== 'No especificado') existente[k] = v;
    existente.dudoso = dudoso && existente.dudoso !== false;
    existente.actualizado_en = new Date().toISOString();
  } else {
    lista.push({ id: crypto.randomUUID(), estado: 'pendiente', creado_en: new Date(opts.dia || Date.now()).toISOString(), ...datos });
  }
  guardar(esp);
  ctx.log.info(`[${esp.id}] 🧾 ${r.ya_facturada ? 'Pedido ya facturado' : dudoso ? 'Posible pedido de factura (no es seguro)' : 'Pedido de factura'}: ${datos.cliente_nombre_o_razon_social || datos.nombre_contacto || datos.telefono}`);
  return 'nuevo';
}

// Lo arranca y vuelve enseguida (puede tardar varios minutos); los pedidos van apareciendo solos
const revisando = new Set();
export function revisarMesFondo(esp) {
  if (revisando.has(esp.id)) return { enCurso: true };
  revisando.add(esp.id);
  revisarMes(esp)
    .catch((e) => ctx?.log.warn(`[${esp.id}] Facturas: falló la revisión del mes (${e.message})`))
    .finally(() => revisando.delete(esp.id));
  return { iniciado: true };
}

// "Revisar el mes": vuelve a mirar los chats de este mes que tienen señales de pedido y todavía no tienen uno
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const montoN = (m) => String(m || '').trim().replace(/[.,]\d{1,2}$/, '').replace(/\D/g, '');

// Le pide al celu los mensajes viejos de UN chat (de a 50, hasta llegar a la fecha "desde")
async function traerHistorial(esp, jid, desde) {
  if (!ctx?.pedirHistorial) return;
  const f = cargar(esp);
  for (let vuelta = 0; vuelta < 5; vuelta++) {
    const msgs = f.chats[jid]?.msgs || [];
    const viejo = msgs[0];
    if (viejo && viejo.ts < desde) return;
    const antes = msgs.length;
    const ancla = viejo ? { key: { remoteJid: jid, id: viejo.id, fromMe: Boolean(viejo.local) }, ts: viejo.ts } : null;
    const ok = await ctx.pedirHistorial(esp, jid, ancla).catch(() => false);
    if (!ok) return;
    for (let k = 0; k < 25 && (f.chats[jid]?.msgs?.length || 0) === antes; k++) await dormir(1000);
    if ((f.chats[jid]?.msgs?.length || 0) === antes) return; // no llegó nada más
    await dormir(2000);
  }
}

// Junta pedidos repetidos (mismo chat, mismo monto, pocos días de diferencia)
function juntarRepetidos(esp) {
  const lista = cargar(esp).datos.facturas;
  let n = 0;
  for (let i = lista.length - 1; i >= 0; i--) {
    const b = lista[i];
    if (b.estado !== 'pendiente' || !montoN(b.monto_total)) continue;
    const a = lista.find((x, j) => j !== i && x.chat_id === b.chat_id && montoN(x.monto_total) === montoN(b.monto_total) && Math.abs(new Date(x.creado_en) - new Date(b.creado_en)) < 3 * DIA && new Date(x.creado_en) <= new Date(b.creado_en));
    if (!a) continue;
    for (const [k, v] of Object.entries(b)) if (['id', 'creado_en', 'estado'].indexOf(k) < 0 && v && !a[k]) a[k] = v;
    if (b.dudoso === false) {
      a.dudoso = false;
      a.motivo_duda = '';
    }
    lista.splice(i, 1);
    n++;
  }
  return n;
}

export async function revisarMes(esp) {
  const f = cargar(esp);
  const ini = new Date();
  ini.setDate(1);
  ini.setHours(0, 0, 0, 0);
  let n = 0;
  for (const [jid, c] of Object.entries(f.chats)) {
    const delMes = (c.msgs || []).filter((m) => m.ts >= ini.getTime());
    const fotoDelMes = (c.fotos || []).some((ft) => ft.ts >= ini.getTime());
    if (!fotoDelMes && !delMes.some((m) => !m.local && pareceFactura(m.texto || ''))) continue;
    if (f.datos.facturas.some((x) => x.chat_id === jid && String(x.creado_en) >= ini.toISOString())) continue;
    await analizarChat(esp, jid).catch(() => {});
    n++;
  }
  // Fotos que llegaron este mes y no eran comprobantes de pago (pueden ser tickets o boletas de días anteriores)
  delete f.datos.fotosRevisadas;
  const hechas = (f.datos.fotosRevisadas2 ||= {});
  const guardadas = (await ctx.fotosGuardadas?.(esp, ini.getTime()).catch(() => [])) || [];
  let fotos = 0;
  for (const g of guardadas) {
    if (hechas[g.id]) continue;
    if (f.datos.facturas.some((x) => x.chat_id === g.jid && Math.abs(new Date(x.creado_en).getTime() - g.ts) < 2 * DIA)) {
      hechas[g.id] = 1;
      continue;
    }
    let b;
    try {
      b = await g.descargar();
    } catch {
      continue; // WhatsApp ya no la tiene: se prueba la próxima vez
    }
    hechas[g.id] = 1;
    if (!b || ctx.esComprobante(esp, b)) continue;
    try {
      const chica = await sharp(b).rotate().resize({ width: 1400, height: 2400, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer();
      const archivo = `${g.ts}_${String(g.id).replace(/[^\w-]/g, '').slice(0, 30)}.jpg`;
      const dia0 = new Date(g.ts);
      dia0.setHours(0, 0, 0, 0);
      await traerHistorial(esp, g.jid, dia0.getTime() - DIA);
      await analizarChat(esp, g.jid, { dia: g.ts, nombre: g.nombre, extra: [{ archivo, b: chica, ts: g.ts }] });
      fotos++;
    } catch (e) {
      ctx.log.warn(`[${esp.id}] Facturas: no se pudo revisar una foto (${e.message})`);
    }
  }
  // Pedidos de este mes que se anotaron solo por la foto: trae los mensajes de ese día y los completa
  const completados = (f.datos.completados ||= {});
  let comp = 0;
  for (const x of [...f.datos.facturas]) {
    if (x.estado !== 'pendiente' || completados[x.id] || !x.chat_id || x.chat_id.endsWith('@g.us')) continue;
    const t = new Date(x.creado_en).getTime();
    if (!(t >= ini.getTime() - 5 * DIA)) continue;
    if (Array.isArray(x.mensajes) && x.mensajes.length && !x.dudoso) continue;
    completados[x.id] = 1;
    const dia0 = new Date(t);
    dia0.setHours(0, 0, 0, 0);
    try {
      await traerHistorial(esp, x.chat_id, dia0.getTime() - DIA);
      const extra = [];
      if (x.boleta) {
        const b = await fsp.readFile(path.join(dirBoletas(esp), path.basename(x.boleta))).catch(() => null);
        if (b) extra.push({ archivo: x.boleta, b, ts: t });
      }
      await analizarChat(esp, x.chat_id, { dia: t, extra });
      comp++;
    } catch (e) {
      ctx.log.warn(`[${esp.id}] Facturas: no se pudo completar un pedido (${e.message})`);
    }
  }
  const rep = juntarRepetidos(esp);
  guardar(esp);
  ctx.log.info(`[${esp.id}] 🧾 Revisión del mes: ${n} chat(s), ${fotos} foto(s), ${comp} pedido(s) completados con el chat, ${rep} repetido(s) juntados`);
  return { revisados: n + fotos };
}

// Trae lo que tenía el programa "Facturas" viejo (una sola vez)
export async function importarViejo(esp, url = 'http://127.0.0.1:3000') {
  const r = await fetch(url + '/api/facturas', { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('El programa Facturas no responde');
  const viejas = await r.json();
  const d = cargar(esp).datos;
  const ya = new Set(d.facturas.map((x) => String(x.id)));
  await fsp.mkdir(dirBoletas(esp), { recursive: true });
  let n = 0;
  for (const v of viejas) {
    if (ya.has(String(v.id))) continue;
    if (v.boleta) {
      try {
        const b = await fetch(url + '/boletas/' + encodeURIComponent(v.boleta), { signal: AbortSignal.timeout(15000) });
        if (b.ok) {
          const chica = await sharp(Buffer.from(await b.arrayBuffer())).rotate().resize({ width: 1400, height: 2400, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer();
          v.boleta = path.basename(v.boleta).replace(/\.[^.]+$/, '') + '.jpg';
          await fsp.writeFile(path.join(dirBoletas(esp), v.boleta), chica);
        } else v.boleta = null;
      } catch {
        v.boleta = null;
      }
    }
    d.facturas.push({ ...v, dudoso: v.dudoso === true || v.dudoso === 'true' || v.dudoso === 'True' });
    n++;
  }
  guardar(esp);
  return n;
}
