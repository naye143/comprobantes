// Sección "Facturas": habla con el programa Facturas (el que lee los pedidos de factura de WhatsApp)
// que corre en la misma compu. Este programa no lo reemplaza: solo muestra y maneja sus datos
// dentro de la app de comprobantes (en la compu y en el celu).
const BASE = process.env.FACTURAS_URL || 'http://127.0.0.1:3000';

async function pedir(ruta, opts = {}) {
  const r = await fetch(BASE + ruta, { ...opts, signal: AbortSignal.timeout(8000) });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || 'Facturas respondió ' + r.status);
  }
  return r;
}

// ¿Está prendido el programa Facturas?
export async function disponible() {
  try {
    await pedir('/api/estado');
    return true;
  } catch {
    return false;
  }
}

const limpiarMensajes = (m) => (Array.isArray(m) ? m.slice(-12).map((x) => String(x).slice(0, 400)) : []);

// Lista unificada (pendientes y facturadas), con lo justo para la app
export async function listar() {
  const lista = await (await pedir('/api/facturas')).json();
  return (Array.isArray(lista) ? lista : []).map((f) => ({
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
    condicion_iva: f.condicion_iva || '',
    detalle: f.detalle_boleta || '',
    monto: f.monto_total || '',
    dudoso: f.dudoso === true || f.dudoso === 'true' || f.dudoso === 'True',
    motivo_duda: f.motivo_duda || '',
    boleta: f.boleta || null,
    mensajes: limpiarMensajes(f.mensajes),
  }));
}

export async function cambiarEstado(id, estado) {
  if (!['pendiente', 'facturada'].includes(estado)) throw new Error('Estado inválido');
  await pedir(`/api/facturas/${encodeURIComponent(id)}/estado`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ estado }),
  });
}

export async function borrar(id) {
  await pedir(`/api/facturas/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function boleta(nombre) {
  const r = await pedir('/boletas/' + encodeURIComponent(String(nombre).split(/[\\/]/).pop()));
  return { mime: r.headers.get('content-type') || 'image/jpeg', buffer: Buffer.from(await r.arrayBuffer()) };
}

export async function revisarMes() {
  await pedir('/api/revisar-mes', { method: 'POST' });
}
