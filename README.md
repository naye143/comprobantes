# Comprobantes Nayes

Lee los comprobantes de pago que llegan al WhatsApp Business **Nayes**, los analiza con Claude, decide a qué cuenta fueron y los manda a un grupo de Telegram con **un tema por cuenta** y un tema aparte **"Desconocido / Revisar"**.

---

## 1. Cómo funciona (arquitectura)

```
Cliente manda foto/PDF por WhatsApp
          │
          ▼
[1] Baileys (WhatsApp vinculado por QR, como "dispositivo vinculado")
    · ignora: mensajes propios, estados, canales, grupos, stickers, audios, videos
    · acepta solo JPG / PNG / WEBP / PDF
          │
          ▼
[2] Filtros gratis (antes de gastar IA)
    · tamaño mínimo/máximo · imagen demasiado chica · archivo repetido (hash)
    · freno de gasto diario (LIMITE_DIARIO_USD)
          │
          ▼
[3] Achicar: imagen a máx. 1568 px en JPG · PDF solo primeras 2 páginas
          │
          ▼
[4] Claude Haiku (temperature 0, salida forzada por herramienta = JSON estricto)
    devuelve: es_comprobante_valido, cuenta_id_coincidente, cuenta_etiqueta, monto,
              moneda, fecha_hora, pagador, origen_detectado, receptor_detectado,
              numero_operacion, motivo_duda
          │
          ▼
[5] Doble control en el código (no se confía solo en la IA)
    compara el RECEPTOR contra las pistas de cada cuenta:
      · fuerte: CBU/CVU completo, alias exacto o CUIT exacto
      · débil:  titular o últimos 4 dígitos del CBU
          │
   ┌──────┴────────────────────────────┐
   ▼                                   ▼
 Coincide con UNA cuenta          No es comprobante / no coincide /
 (fuerte, o débil + la IA         coincide con varias / la IA y el código
  eligió la misma)                no están de acuerdo / borroso o cortado
   │                                   │
   ▼                                   ▼
 Tema de esa cuenta              Tema "Desconocido / Revisar"
 data/archivos/<cuenta>/AAAA-MM/ data/archivos/desconocidos/AAAA-MM/
   │                                   │
   └──────────────┬────────────────────┘
                  ▼
 Telegram: archivo ORIGINAL + resumen (monto, fecha, pagador, origen, receptor,
           nº operación, quién lo mandó, aviso de posible duplicado, costo IA)
                  ▼
 data/registro.jsonl (historial de todo lo procesado)
```

**Regla de oro:** ante cualquier duda, va a **Desconocido / Revisar**. Nunca adivina.

---

## 2. Archivos

| Archivo | Para qué |
|---|---|
| `package.json` | dependencias y comandos |
| `.env.example` | copiar a `.env` y completar claves |
| `cuentas.example.json` | copiar a `cuentas.json` y cargar tus cuentas destino |
| `index.js` | todo el programa |

Comandos:

```bash
npm install
npm run temas                 # ver chat_id y message_thread_id de Telegram
npm run crear-temas           # crea los temas automáticamente
npm run probar -- foto.jpg    # prueba un comprobante sin WhatsApp
npm start                     # arranca el lector
```

---

## 3. Configurar las cuentas destino (`cuentas.json`)

Cada cuenta lleva **pistas**: todo lo que puede aparecer como RECEPTOR en un comprobante.

```json
{
  "id": "mp_nayes",
  "nombre": "Mercado Pago Nayes",
  "pistas": {
    "alias": ["nayes.jeans.mp"],
    "titular": ["Nombre Apellido"],
    "cbu_cvu": ["0000003100000000000000"],
    "cuit": ["27-12345678-9"],
    "banco": ["Mercado Pago"]
  },
  "telegram_thread_id": 12
}
```

- Cuantas más pistas, mejor clasifica. El **alias, CVU/CBU y CUIT** son los más seguros.
- Si dos cuentas tienen el mismo titular (por ejemplo, dos bancos a tu nombre), el titular solo **no alcanza** y va a Revisar, salvo que aparezca alias/CBU/CUIT.
- Si querés que una cuenta vaya a otro grupo, agregale `"telegram_chat_id": "-100..."`.

---

## 4. Telegram: grupo con Temas y sus IDs

1. **Crear el bot:** en Telegram buscá **@BotFather** → `/newbot` → elegí nombre → copiá el **token** a `TELEGRAM_BOT_TOKEN`.
2. **Crear el grupo:** grupo nuevo (privado) → Configuración del grupo → **Temas: activar**.
3. **Sumar el bot como administrador** con permiso **"Administrar temas"** y "Enviar mensajes".
4. **Sacar el `chat_id` del grupo:**
   - En la PC: `npm run temas`
   - En el grupo, escribí `/id` en el tema General.
   - La consola muestra `chat_id=-100xxxxxxxxxx` → copialo a `TELEGRAM_CHAT_ID`.
5. **Sacar los `message_thread_id`** (dos caminos):
   - **Automático:** `npm run crear-temas` → crea un tema por cuenta + "Desconocido / Revisar" y te imprime los números para pegar en `cuentas.json`.
   - **Manual:** creá los temas a mano, corré `npm run temas` y escribí `/id` dentro de **cada** tema. Cada línea muestra el nombre del tema y su `message_thread_id`.
   - Otra forma: mantené apretado un mensaje dentro del tema → **Copiar enlace**. El link es `https://t.me/c/1234567890/`**`55`**`/60`: el primer número después del grupo (**55**) es el `message_thread_id`.
6. El tema **General** no lleva ID: dejá `telegram_thread_id: null`.

> Importante: `npm run temas` corre solo mientras configurás. Cuando el programa principal está andando no hace falta.

---

## 5. Probar en la PC

```bash
cp .env.example .env          # completar claves
cp cuentas.example.json cuentas.json   # completar cuentas
npm install
npm run probar -- comprobante.jpg            # solo muestra el resultado
npm run probar -- comprobante.jpg --enviar   # además lo manda a Telegram
npm start                                    # aparece el QR en la consola
```

Escaneá el QR desde el **celular con WhatsApp Business**: Ajustes → **Dispositivos vinculados** → Vincular dispositivo. WhatsApp Web en Chrome sigue funcionando igual (se permiten varios dispositivos vinculados).

---

## 6. Dejarlo en la nube (sin la PC prendida)

La clave es que la carpeta **`auth_whatsapp`** viva en un **disco persistente**. Si se borra, hay que escanear el QR de nuevo.

### Opción A: Railway (la más fácil)

1. Subí la carpeta a un repositorio **privado** de GitHub (sin `.env`; `.gitignore` ya lo excluye).
2. En Railway: **New Project → Deploy from GitHub repo** → elegí el repo.
3. En el servicio: **Settings → Volumes → Add Volume**, montado en **`/data`**.
4. **Variables:** copiá todo lo de `.env` y cambiá:
   - `DATA_DIR=/data` (así sesión, archivos e historial quedan en el volumen)
   - `QR_TOKEN=` una clave larga inventada
   - Si no subiste `cuentas.json`, pegá su contenido en una línea en `CUENTAS_JSON`.
5. **Settings → Networking → Generate Domain**.
6. Abrí `https://TU-DOMINIO/qr?token=TU_QR_TOKEN` en la PC (o en otro celular) y escanealo con el celular de WhatsApp Business.
7. Listo. `https://TU-DOMINIO/` muestra el estado y el gasto de IA del día.

Dejá **una sola réplica**: dos copias con la misma sesión se pelean y WhatsApp las desconecta.

### Opción B: Render
Igual que Railway, pero como **Background Worker o Web Service** con **Persistent Disk** montado en `/data`. El plan gratis se duerme y no tiene disco persistente, así que necesitás un plan pago.

### Opción C: VPS (Hetzner, DigitalOcean, Oracle Cloud, etc.)
```bash
# en el servidor (Ubuntu)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
git clone <tu-repo> comprobantes && cd comprobantes && npm install
cp .env.example .env && nano .env      # DATA_DIR=/home/usuario/comprobantes/data
sudo npm i -g pm2
pm2 start index.js --name comprobantes   # la primera vez mirá el QR con: pm2 logs comprobantes
pm2 save && pm2 startup                  # que arranque solo si se reinicia el servidor
```
En un VPS el disco ya es persistente.

### Si WhatsApp cierra la sesión
Si la desvinculás desde el celular, el programa guarda la sesión vieja como `auth_whatsapp_cerrada_...` y genera un QR nuevo en `/qr?token=...`.

---

## 7. Costo de la IA y cómo mantenerlo bajo

**Cómo se calcula:** se paga por *tokens* de entrada (lo que se manda: imagen + instrucciones) y de salida (el JSON que devuelve).

- Imagen: `tokens ≈ ⌈ancho/28⌉ × ⌈alto/28⌉`. Una captura de celular 1080×2400 achicada a 706×1568 ≈ **1.460 tokens**.
- Instrucciones + lista de cuentas + formato JSON ≈ **800–1.000 tokens**.
- Respuesta JSON ≈ **200–300 tokens**.
- PDF: cada página cuenta como texto + imagen de la página (≈ 1.500–3.000 tokens por página). Por eso se recortan a 2 páginas.

**Ejemplo con Claude Haiku 5.5** (US$ 0,10 por millón de tokens de entrada y US$ 0,50 de salida, para pedidos de hasta 100k tokens):
`2.400 × 0,10/1.000.000 + 250 × 0,50/1.000.000 ≈ US$ 0,0004 por comprobante` → **unos US$ 0,40 cada 1.000 comprobantes**.

El costo real de cada uno aparece al pie del mensaje en Telegram y el total del día en `/`.

**Qué hace el código para gastar poco:**
- No analiza mensajes de texto, audios, videos, stickers, estados, grupos ni mensajes tuyos.
- Descarta imágenes muy chicas y archivos repetidos (mismo archivo = mismo hash) **sin llamar a la IA**.
- Achica imágenes y recorta PDFs.
- `temperature: 0` y salida forzada con herramienta: respuesta corta, siempre con el mismo formato y sin reintentos por JSON roto.
- `MAX_TOKENS_SALIDA=700` pone techo a la respuesta.
- `LIMITE_DIARIO_USD` corta el gasto: pasado el límite, todo va a Revisar sin analizar.

**Si querés gastar todavía menos:** bajá `IMG_LADO_MAX` a 1200 (menos tokens por imagen, probá que se siga leyendo bien) o `MAX_PAGINAS_PDF=1`.

---

## 8. Avisos importantes

- **Baileys no es oficial de WhatsApp.** Este programa solo *lee* (no responde ni marca como leído), que es el uso de menor riesgo, pero WhatsApp podría desvincular la sesión. Tenelo en cuenta.
- La clave de Anthropic y el token del bot van **solo** en las variables de entorno, nunca en GitHub.
- Telegram guarda los archivos en su nube gratis, así no ocupás espacio de Google. Desde el celular, en cada tema, mantené apretada la foto → **Reenviar** o **Compartir** → WhatsApp del proveedor.

---

## 9. App con usuarios (cada uno ve solo lo suyo)

- La app se abre en `http://localhost:3456` (o en el dominio de la nube) y pide **usuario y contraseña**.
- Cada usuario tiene su **espacio**: su WhatsApp, sus cuentas y sus comprobantes, en `data/espacios/<espacio>/`.
- **Crear un usuario:** doble clic en `4-CREAR-USUARIO.bat` (o `npm run crear-usuario`). La contraseña se guarda cifrada (hash), nunca en texto.
- Los datos que ya tenías pasan solos al espacio `nayes` la primera vez que arranca.
- Desde la app, cada usuario: vincula su WhatsApp (**Ajustes → WhatsApp**, con QR o código), carga sus cuentas (**Ajustes → Mis cuentas**) y cambia su contraseña.
- Telegram es opcional por usuario (`telegram_chat_id` en `data/espacios/<espacio>/config.json`).
- La clave de Claude es una sola (la del `.env`) y paga el consumo de todos. `LIMITE_DIARIO_USD` es por usuario.
