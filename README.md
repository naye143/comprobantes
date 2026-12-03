# Comprobantes Nayes

Lee los comprobantes de pago que llegan al WhatsApp Business **Nayes**, los analiza con Claude,
decide a qué cuenta fueron y los muestra en la app. Los dudosos van a **Desconocido / Revisar**.

## Cómo funciona

1. **La compu** (este programa) está conectada a WhatsApp como WhatsApp Web y recibe cada foto o PDF.
2. **Claude** lee el comprobante: monto, fecha, pagador, cuenta de origen y destino, número de operación.
3. El programa lo compara con **tus cuentas** (alias, CBU/CVU, CUIT, titular) y lo ordena.
4. Se guarda en la compu y se sube a **Firebase** (proyecto `nayes-comprobantes`).
5. **La app** se abre en la compu (`http://localhost:3456`) o desde cualquier lado con el link
   **https://naye143.github.io/comprobantes/** (mismo usuario y contraseña).

## Uso diario

- `INSTALAR.bat`: instala o reinicia el programa (queda escondido y arranca solo con la compu).
- `5-DETENER.bat`: lo apaga.
- Las actualizaciones aparecen como aviso en la app: tocás **Actualizar** y listo.

## Datos

Todo queda en la carpeta `data/` (no se sube a GitHub): usuarios, sesión de WhatsApp,
cuentas, comprobantes y la clave de Claude.
