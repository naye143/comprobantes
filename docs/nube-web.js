// Modo "nube": la app abierta desde el link (GitHub) lee los comprobantes de Firebase.
// La compu sube todo ahí; lo que hay que hacer en la compu (releer, vincular) se le pide con "pedidos".
(function () {
  const FBV = '10.14.1';
  const CFG = {
    apiKey: 'AIzaSyBEGW7kHyvEJIXu3csVYfibX3iDy55rZR8',
    authDomain: 'nayes-comprobantes.firebaseapp.com',
    projectId: 'nayes-comprobantes',
    messagingSenderId: '1077253473925',
    appId: '1:1077253473925:web:760f2e8157013e83934bec',
  };
  const DOMINIO = '@nayes.local';
  const DIA = 864e5;
  const cargarScript = (src) =>
    new Promise((ok, mal) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = ok;
      s.onerror = () => mal(new Error('Sin internet'));
      document.head.appendChild(s);
    });

  const N = { usuario: null, uid: null, comprobantes: [], facturas: [], cuentas: [], cuentasAct: 0, estado: null, listo: false, esperas: [] };
  let db, auth, desuscribir = [];

  const listo = (async () => {
    for (const m of ['app', 'auth', 'firestore']) await cargarScript(`https://www.gstatic.com/firebasejs/${FBV}/firebase-${m}-compat.js`);
    firebase.initializeApp(CFG);
    auth = firebase.auth();
    db = firebase.firestore();
    try {
      db.enablePersistence({ synchronizeTabs: true }).catch(() => {});
    } catch {
      /* sin caché offline */
    }
    await new Promise((ok) => {
      const fin = auth.onAuthStateChanged((u) => {
        fin();
        ok();
      });
    });
    if (auth.currentUser) await engancharUsuario(auth.currentUser);
  })();

  const ref = (ruta) => db.doc(`espacios/${N.uid}/${ruta}`);
  const col = (ruta) => db.collection(`espacios/${N.uid}/${ruta}`);

  async function engancharUsuario(u) {
    desuscribir.forEach((f) => f());
    desuscribir = [];
    N.uid = u.uid;
    N.usuario = String(u.email || '').split('@')[0];
    // Marca de "usó la app" (cada 5 min mientras está abierta)
    // (la compu se entera al instante y empieza a mandar su "sigo prendida"; con la app cerrada no gasta)
    const visto = () => {
      if (document.visibilityState !== 'visible') return;
      N.vistoMs = Date.now();
      ref('datos/visto').set({ ms: N.vistoMs }).catch(() => {});
    };
    visto();
    clearInterval(N.vistoTimer);
    N.vistoTimer = setInterval(visto, 5 * 60 * 1000);
    if (!N.vistoVisible) {
      N.vistoVisible = true;
      // al volver a la app (después de tenerla en segundo plano) avisar enseguida, máximo una vez por minuto
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && N.uid && Date.now() - (N.vistoMs || 0) > 60 * 1000) visto();
      });
    }
    let primeros = 0;
    // Se reinician las marcas: si quedaban de un ingreso anterior, el login se quedaba "Entrando…" para siempre
    N.c1 = N.c2 = N.c3 = 0;
    await new Promise((ok) => {
      setTimeout(ok, 15000); // por las dudas: nunca esperar más de 15 s
      const uno = () => ++primeros === 3 && ok();
      desuscribir.push(
        col('comprobantes')
          .orderBy('ms', 'desc')
          .limit(2000)
          .onSnapshot(
            (s) => {
              N.comprobantes = s.docs.map((d) => d.data());
              if (!N.c1) (N.c1 = 1), uno();
              else avisarCambio();
            },
            () => !N.c1 && ((N.c1 = 1), uno())
          ),
        ref('datos/cuentas').onSnapshot(
          (d) => {
            const x = d.data() || {};
            N.cuentas = Array.isArray(x.cuentas) ? x.cuentas : [];
            N.cuentasAct = x.actualizado || 0;
            if (!N.c2) (N.c2 = 1), uno();
          },
          () => !N.c2 && ((N.c2 = 1), uno())
        ),
        col('facturas').onSnapshot(
          (s) => {
            N.facturas = s.docs.map((d) => d.data());
            avisarCambio();
          },
          () => {}
        ),
        ref('datos/estado').onSnapshot(
          (d) => {
            N.estado = d.data() || null;
            if (!N.c3) (N.c3 = 1), uno();
          },
          () => !N.c3 && ((N.c3 = 1), uno())
        )
      );
    });
  }
  let avisoT;
  function avisarCambio() {
    clearTimeout(avisoT);
    avisoT = setTimeout(() => window.dispatchEvent(new Event('nube-cambio')), 400);
  }

  // ---------- Igual que en la compu ----------
  const diaAR = (ms) => new Date(ms - 3 * 3600 * 1000).toISOString().slice(0, 10);
  function enPeriodo(ms, periodo) {
    const d = diaAR(ms);
    const hoy = diaAR(Date.now());
    if (periodo === 'hoy') return d === hoy;
    if (periodo === 'ayer') return d === diaAR(Date.now() - DIA);
    if (periodo === 'mes') return d.slice(0, 7) === hoy.slice(0, 7);
    if (periodo === 'semana') return Date.now() - ms < 7 * DIA;
    if (periodo === '30d') return Date.now() - ms < 30 * DIA;
    if (/^\d{4}-\d{2}-\d{2}$/.test(periodo)) return d === periodo;
    const rango = /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/.exec(periodo || ''); // desde_hasta
    if (rango) return d >= rango[1] && d <= rango[2];
    return true;
  }
  function aVista(c) {
    const cuenta = N.cuentas.find((x) => x.id === c.destino);
    const descartado = c.destino === 'descartados';
    return {
      ...c,
      cuenta_id: c.destino,
      cuenta: cuenta ? cuenta.nombre : descartado ? 'Descartadas (no son comprobantes)' : 'Desconocido / Revisar',
      revisar: !cuenta && !descartado,
      descartado,
      motivo: cuenta ? null : c.motivo || (c.destino !== 'desconocidos' ? 'La cuenta ya no existe' : 'Revisar'),
    };
  }
  const listar = ({ periodo = 'todo', cuenta = null } = {}) =>
    N.comprobantes
      .filter((c) => enPeriodo(c.ms, periodo))
      .map(aVista)
      .filter((v) => (cuenta === 'descartados' ? v.descartado : !v.descartado))
      .filter((v) => !cuenta || cuenta === 'descartados' || (cuenta === 'revisar' ? v.revisar : v.cuenta_id === cuenta));

  const soloDigitos = (s) => String(s || '').replace(/\D/g, '');
  const slug = (s) =>
    String(s || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
  function limpiarCuenta(c, existentes) {
    const nombre = String(c.nombre || '').trim().slice(0, 80);
    if (!nombre) throw new Error('La cuenta necesita un nombre');
    const items = (v) =>
      (Array.isArray(v) ? v : String(v || '').split(/[\n,;]+/))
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
    if (!pistas.alias.length && !pistas.cbu_cvu.length && !pistas.cuit.length && !pistas.titular.length) throw new Error('Cargá al menos un alias, CBU/CVU, CUIT o titular');
    const previa = existentes.find((x) => x.id === c.id);
    let id = previa ? previa.id : slug(nombre) || 'cuenta';
    if (!previa) {
      let n = 2;
      const base = id;
      while (existentes.some((x) => x.id === id) || id === 'desconocidos' || id === 'revisar') id = `${base}_${n++}`;
    }
    return { id, nombre, pistas };
  }
  const guardarCuentas = (cuentas) => ref('datos/cuentas').set({ cuentas, actualizado: Date.now() });

  // recién abierta la app, la compu tarda unos segundos en mandar su "sigo prendida": no decir "apagada" antes de tiempo
  const compuPrendida = () =>
    Boolean(N.estado && (Date.now() - (N.estado.visto || 0) < 3 * 60 * 1000 || Date.now() - (N.vistoMs || 0) < 20 * 1000));
  const estadoWA = () => (!N.estado ? 'sin conectar la compu' : compuPrendida() ? N.estado.estado : 'compu apagada');

  // Le pide algo a la compu y espera la respuesta
  async function pedido(datos, espera = 90) {
    if (!compuPrendida()) throw new Error('La compu está apagada o sin internet. Prendela y probá de nuevo.');
    const d = col('pedidos').doc();
    await d.set({ ...datos, creado: Date.now(), hecho: false });
    return new Promise((ok, mal) => {
      const t = setTimeout(() => {
        fin();
        mal(new Error('La compu no respondió. ¿Está prendida?'));
      }, espera * 1000);
      const fin = d.onSnapshot((s) => {
        const x = s.data();
        if (x && x.hecho) {
          clearTimeout(t);
          fin();
          d.delete().catch(() => {});
          if (x.resultado && x.resultado.ok) ok(x.resultado);
          else mal(new Error((x.resultado && x.resultado.error) || 'No se pudo'));
        }
      });
    });
  }

  // ---------- Archivos (foto/PDF) ----------
  const blobs = new Map();
  window.nubeArchivo = async (hash) => {
    if (blobs.has(hash)) return blobs.get(hash);
    const p = (async () => {
      const d = await ref('archivos/' + hash).get();
      const x = d.data();
      if (!x) throw new Error('Sin archivo');
      const bin = atob(x.b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], { type: x.mime });
    })();
    blobs.set(hash, p);
    p.catch(() => blobs.delete(hash));
    return p;
  };

  window.nubeBoleta = async (id) => {
    const k = 'boleta:' + id;
    if (blobs.has(k)) return blobs.get(k);
    const p = (async () => {
      const x = (await ref('boletas/' + id).get()).data();
      if (!x) throw new Error('Sin foto');
      const bin = atob(x.b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return new Blob([arr], { type: x.mime });
    })();
    blobs.set(k, p);
    p.catch(() => blobs.delete(k));
    return p;
  };

  window.nubeLogin = async (usuario, clave) => {
    await listo;
    const email = String(usuario).trim().toLowerCase() + DOMINIO;
    try {
      const r = await auth.signInWithEmailAndPassword(email, clave);
      await engancharUsuario(r.user);
    } catch (e) {
      throw new Error(/invalid|wrong|not-found|credential/i.test(e.code || '') ? 'Usuario o contraseña incorrectos' : e.code === 'auth/too-many-requests' ? 'Demasiados intentos, esperá unos minutos' : 'No se pudo entrar (¿hay internet?)');
    }
  };

  window.nubeApi = async (url, opts = {}) => {
    await listo;
    if (!auth.currentUser) throw Object.assign(new Error('login'), { login: true });
    const u = new URL(url, location.origin);
    const p = u.pathname.replace(/^.*\/api\//, '/api/');
    const q = (k) => u.searchParams.get(k);
    const body = opts.body ? JSON.parse(opts.body) : {};

    if (p === '/api/facturas') return { items: N.facturas.slice().sort((a, b) => (b.ms || 0) - (a.ms || 0)), apagado: false };
    if (p === '/api/facturas/estado') {
      const f = N.facturas.find((x) => x.id === body.id);
      if (f) f.estado = body.estado;
      await ref('facturas/' + body.id).update({ estado: body.estado }).catch(() => {});
      col('pedidos').add({ tipo: 'factura_estado', id: body.id, estado: body.estado, creado: Date.now(), hecho: false }).catch(() => {});
      return { ok: true };
    }
    if (p === '/api/facturas/borrar') {
      N.facturas = N.facturas.filter((x) => x.id !== body.id);
      await ref('facturas/' + body.id).delete().catch(() => {});
      await ref('boletas/' + body.id).delete().catch(() => {});
      col('pedidos').add({ tipo: 'factura_borrar', id: body.id, noEra: Boolean(body.noEra), creado: Date.now(), hecho: false }).catch(() => {});
      return { ok: true };
    }
    if (p === '/api/facturas/editar') {
      const f = N.facturas.find((x) => x.id === body.id);
      const c = body.cambios || {};
      if (f) Object.assign(f, c, { dudoso: false, motivo_duda: '' });
      await ref('facturas/' + body.id).update({ ...c, dudoso: false, motivo_duda: '' }).catch(() => {});
      col('pedidos').add({ tipo: 'factura_editar', id: body.id, cambios: c, creado: Date.now(), hecho: false }).catch(() => {});
      return { ok: true };
    }
    if (p === '/api/facturas/revisar') return pedido({ tipo: 'factura_revisar' }, 60);
    if (p === '/api/yo') return { modulos: (N.estado && N.estado.modulos) || { facturas: N.facturas.length > 0 }, usuario: N.usuario, nombre: N.usuario, admin: Boolean(N.estado?.admin), whatsapp: estadoWA(), cuentas: N.cuentas.length, nube: true, compu: compuPrendida(), compuNombre: N.estado?.compu || null, usoNube: N.estado?.usoNube || null };
    if (p === '/api/logout') {
      desuscribir.forEach((f) => f());
      await auth.signOut();
      return { ok: true };
    }
    if (p === '/api/resumen') {
      const periodo = q('periodo') || 'hoy';
      const items = listar({ periodo });
      const porCuenta = N.cuentas.map((c) => {
        const its = items.filter((i) => i.cuenta_id === c.id);
        return { id: c.id, nombre: c.nombre, cant: its.length, total: its.reduce((t, i) => t + (i.monto || 0), 0) };
      });
      porCuenta.sort((a, b) => b.total - a.total || b.cant - a.cant);
      const rev = items.filter((i) => i.revisar);
      return {
        periodo,
        total: items.filter((i) => !i.revisar).reduce((t, i) => t + (i.monto || 0), 0),
        cantidad: items.length,
        ordenados: items.length - rev.length,
        revisar: rev.length,
        revisarLista: rev.slice(0, 3),
        cuentas: porCuenta,
        whatsapp: estadoWA(),
        actualizacion: compuPrendida() ? N.estado.actualizacion || null : null,
      };
    }
    if (p === '/api/actualizacion/instalar') return pedido({ tipo: 'actualizar' }, 240);
    if (p === '/api/cuentas') return { cuentas: N.cuentas };
    if (p === '/api/cuentas/guardar') {
      const limpia = limpiarCuenta(body.cuenta || {}, N.cuentas);
      const nuevas = N.cuentas.slice();
      const i = nuevas.findIndex((x) => x.id === limpia.id);
      if (i >= 0) nuevas[i] = limpia;
      else {
        if (nuevas.length >= 50) throw new Error('Máximo 50 cuentas');
        nuevas.push(limpia);
      }
      await guardarCuentas(nuevas);
      return { ok: true, id: limpia.id };
    }
    if (p === '/api/cuentas/borrar') {
      await guardarCuentas(N.cuentas.filter((x) => x.id !== body.id));
      return { ok: true };
    }
    if (p === '/api/comprobantes') {
      let items = listar({ periodo: q('periodo') || 'todo', cuenta: q('cuenta') });
      const texto = (q('q') || '').toLowerCase().trim();
      if (texto) items = items.filter((i) => [i.pagador, i.remitente, i.numero_operacion, i.cuenta, String(i.monto ?? '')].join(' ').toLowerCase().includes(texto));
      return { items: items.slice(0, 300) };
    }
    if (p === '/api/comprobante') {
      const c = N.comprobantes.find((x) => x.hash === q('h'));
      if (!c) throw new Error('No existe');
      return aVista(c);
    }
    if (p === '/api/borrar') {
      const hs = (body.hashes || []).slice(0, 500);
      for (const h of hs) {
        await ref('comprobantes/' + h).delete().catch(() => {});
        await ref('archivos/' + h).delete().catch(() => {});
      }
      // la compu también lo borra (si está apagada, cuando se prenda)
      col('pedidos').add({ tipo: 'borrar', hashes: hs, creado: Date.now(), hecho: false }).catch(() => {});
      return { ok: true, borrados: hs.length };
    }
    if (p === '/api/asignar') {
      const valida = ['desconocidos', 'descartados'].includes(body.cuenta) || N.cuentas.some((x) => x.id === body.cuenta);
      if (!valida) throw new Error('Cuenta inválida');
      await ref('comprobantes/' + body.hash).update(body.cuenta === 'descartados' ? { destino: body.cuenta } : { destino: body.cuenta, motivo: null });
      // la compu también lo anota (si está apagada, lo hace cuando se prenda)
      col('pedidos').add({ tipo: 'asignar', hash: body.hash, cuenta: body.cuenta, creado: Date.now(), hecho: false }).catch(() => {});
      return { ok: true };
    }
    if (p === '/api/whatsapp') {
      const e = N.estado || {};
      return {
        estado: estadoWA(),
        hayQr: compuPrendida() && Boolean(e.qr),
        qrId: e.qrId || null,
        qrUrl: e.qr || null,
        qrSegundos: 120,
        codigo: compuPrendida() ? e.codigo || null : null,
        error: e.error || null,
        numero: e.numero || '',
        compu: compuPrendida(),
      };
    }
    if (p === '/api/whatsapp/vincular') return pedido({ tipo: 'vincular', numero: body.numero || '' }, 60);
    if (p === '/api/whatsapp/desvincular') return pedido({ tipo: 'desvincular' }, 60);
    if (p === '/api/releer') return pedido({ tipo: 'releer', horas: body.horas || 5 }, 900);
    if (p === '/api/usuarios') return pedido({ tipo: 'usuarios', op: 'listar' }, 60);
    if (p.startsWith('/api/usuarios/')) return pedido({ tipo: 'usuarios', op: p.slice('/api/usuarios/'.length), datos: body }, 90);
    if (p === '/api/grupos' && (opts.method || 'GET') === 'GET') return pedido({ tipo: 'grupos_listar' }, 60);
    if (p === '/api/grupos') return pedido({ tipo: 'grupos_guardar', ids: body.ids || [] }, 60);
    throw new Error('No disponible desde el celu');
  };

  window.nubeListo = listo;
})();
