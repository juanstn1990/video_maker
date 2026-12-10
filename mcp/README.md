# MCP del video maker

Servidor MCP para que un agente arme videos con el video maker: bajar lo que mandó un cliente por WhatsApp, armar el video con fotos y canción, previsualizarlo y renderizarlo. Usa la misma API HTTP que el editor web.

## Herramientas

| Herramienta | Qué hace |
|---|---|
| `pedidos_whatsapp` | Lista los pedidos de video marcados en el chat (cada 📷 con su 🎼) y su estado: pendiente, en proceso, hecho (con link) o incompleto. |
| `bajar_marcados_whatsapp` | **La forma preferida.** Baja el pedido pendiente más antiguo del chat: las fotos (todas las del álbum, en orden), la canción y el id del pedido. Solo pide el número; con `pedido` baja uno puntual (por ejemplo, para rehacerlo). |
| `ver_medios_whatsapp` | Lista por minuto las fotos, audios y videos de un número en un día (no lee textos). Muestra duración de cada audio y si es nota de voz. |
| `bajar_medios_whatsapp` | Baja y descifra los medios de un rango de horas y devuelve las rutas locales, en orden. La canción suele ser un audio *enviado por nosotros*: usar `incluirEnviados: true`. |
| `letra_cancion` | Transcribe la canción y devuelve la letra, para escribir el título y el subtítulo de la placa. `crear_video` reutiliza esa transcripción. |
| `previsualizar_video` | Renderiza un solo cuadro (PNG) para revisar antes del render completo. |
| `crear_video` | Sube fotos y canción, transcribe (Whisper), arma el proyecto y lo manda a renderizar. Devuelve un `jobId`. Con `pedido` (o si el material vino de `bajar_marcados_whatsapp`) el pedido queda como hecho al terminar. |
| `estado_video` | Avance del render; cuando termina baja el mp4 (`guardarEn`). |
| `renderizar_config` | Renderiza un `VideoConfig` crudo, para lo que las otras no cubren. |

Fotos y audio aceptan: URL http(s) (directa, Google Drive, Dropbox; no hace falta extensión), `data:<tipo>;base64,...` (como lo da Evolution API), ruta local o `/uploads/...`.

## Estándares (siempre)

- **Todo video empieza con una placa de título con dos líneas, acordes a la canción** (`titulo` y `subtituloTitulo` son obligatorios en `crear_video`):
  - `titulo`: el nombre de la persona homenajeada o la ocasión (ej. "Swinson Emanuel", "Feliz cumpleaños Sandra").
  - `subtituloTitulo`: una frase corta tomada o inspirada en la letra (ej. "Mi pequeño bebé, mi dulce canción").
  - Para escribirlos, leer la letra con `letra_cancion`.
- **Títulos: Agbalumo, 90 px** (el subtítulo de la placa va en la misma fuente, a la mitad).
- **Subtítulos de la letra: ADLaM Display, 72 px.**

Definidos en `src/buildConfig.ts` (`FUENTE_TITULO`, `FUENTE_SUBTITULOS`); tienen que coincidir con `frontend/src/constants/fonts.ts`.

## Flujo típico

**Con marcas (preferido).** En el chat del cliente, reaccionar con 📷 (o 📸) a la primera foto del álbum y con 🎼 (o 🎵, 🎶) a la canción. Luego:

1. `bajar_marcados_whatsapp { numero: "3209911919" }` → fotos + canción + id del pedido.
2. `letra_cancion { audio }` → elegir `titulo` y `subtituloTitulo` acordes a la canción.
3. `crear_video { imagenes, audio, titulo, subtituloTitulo, pedido }` → `estado_video { jobId, guardarEn }`.
4. Si el cliente pidió más videos, volver al paso 1: baja el siguiente pendiente.

**Pedidos.** Un cliente puede pedir varios videos en el mismo chat. Cada 📷 se empareja con la 🎼 más cercana en el tiempo (hasta 24 h): cada par es un pedido. Un 📷 o una 🎼 sin pareja es un pedido *incompleto* y no se hace, así nunca se mezclan las fotos de un video con la canción de otro. **Regla de trabajo: marcar cada pedido completo (📷 + 🎼) antes del siguiente.**

- Cuenta solo la reacción vigente de cada mensaje: si se quita o se cambia por otro emoji, ese mensaje deja de estar marcado.
- El backend guarda qué pedido generó cada render (`GET /api/pedidos?ids=…`). Un pedido con video terminado es *hecho* y `bajar_marcados_whatsapp` lo salta; si el render falló o se interrumpió, vuelve a *pendiente*.
- Después de bajar un pedido, el MCP lo reserva 30 minutos para que dos ejecuciones seguidas (por ejemplo, de n8n) no hagan el mismo video.
- Si la 📷 está en una foto suelta (no en un álbum), se toma esa y las que siguen sin pausas de más de 2 minutos.
- **Letra aprobada:** `bajar_marcados_whatsapp` busca en el chat la última letra que le mandamos al cliente (con `[Verse]`, `[Chorus]`, `[Coro]`...) antes de la canción, hasta 7 días antes, y la guarda como `letra.txt` junto a la canción. `crear_video` y `letra_cancion` la usan solas para corregir los subtítulos, así los nombres salen como se aprobaron y no como los entiende Whisper. Solo se leen mensajes nuestros, nunca los del cliente.

**Sin marcas.**

1. `ver_medios_whatsapp { numero: "3209911919" }` → ubicar el minuto de las fotos y el audio de la canción.
2. `bajar_medios_whatsapp { numero, desde: "20:18" }` → fotos.
3. `bajar_medios_whatsapp { numero, desde: "20:19", tipos: ["audio"], incluirEnviados: true }` → canción.
4. `previsualizar_video` con esas rutas → revisar un cuadro.
5. `crear_video` → `estado_video { jobId, guardarEn }` hasta que diga "Listo".

## Configuración (variables de entorno)

| Variable | Para qué |
|---|---|
| `VIDEO_MAKER_URL` | Backend del video maker. Por defecto `http://localhost:3001`. |
| `VIDEO_MAKER_OUT` | Carpeta para PNGs, mp4 y medios bajados. Por defecto el tmp del sistema. |
| `EVOLUTION_DB_URL` | Postgres de Evolution API (`postgres://usuario:clave@host:5432/evolution`). Sólo para las herramientas de WhatsApp; la conexión es de sólo lectura. **No ponerla en archivos del repo.** |
| `WHATSAPP_ZONA_HORARIA` | Zona para interpretar fechas y horas. Por defecto `America/Bogota`. |
| `VIDEO_MAKER_PUBLIC_URL` | Dirección del backend para los links de descarga que se le dan a otros (n8n, Evolution). Tiene que ser alcanzable desde ellos. Por defecto, `VIDEO_MAKER_URL`. |
| `MCP_HTTP_PORT` | Si se define, el MCP escucha por HTTP en ese puerto (en `/mcp`) en vez de stdio. |
| `MCP_HTTP_TOKEN` | Obligatorio en modo HTTP (mínimo 16 caracteres). Se manda como `Authorization: Bearer <token>`. |

Registro en Claude Code:

```bash
claude mcp add video-maker \
  -e EVOLUTION_DB_URL='postgres://…' \
  -- npx tsx /ruta/a/video_maker/mcp/src/index.ts
```

## Usarlo desde n8n

1. **Levantar el MCP en modo HTTP** en un servidor que n8n alcance:
   ```bash
   MCP_HTTP_PORT=3333 MCP_HTTP_TOKEN='<token largo>' \
   VIDEO_MAKER_URL=http://localhost:3001 \
   VIDEO_MAKER_PUBLIC_URL=https://videos.tu-dominio.com \
   EVOLUTION_DB_URL='postgres://…' \
   npx tsx src/index.ts
   ```
   `GET /salud` responde `{"ok":true}` (sin token), para chequeos.
2. **En n8n**, al nodo *AI Agent* agregarle la herramienta **MCP Client Tool**: transporte *HTTP Streamable*, URL `http://<servidor>:3333/mcp`, autenticación *Bearer* con el token.
3. **Recibir el video sin que la IA espere:** crear un flujo con un nodo **Webhook** (POST) y pasarle su URL al agente para que la use como `webhook` en `crear_video`. Cuando el render termina, el backend hace POST a esa URL con:
   ```json
   { "jobId": "…", "status": "completed", "message": "Video listo",
     "downloadUrl": "https://videos.tu-dominio.com/api/download/…" }
   ```
   (`status` también puede ser `error` o `cancelled`, con `error`.)
4. En ese flujo: **HTTP Request** a `downloadUrl` (respuesta: archivo) → enviarlo (Evolution `sendMedia`, Drive, etc.).

Sin webhook, n8n puede consultar `GET {backend}/api/jobs/{jobId}` con un *Wait* entre intentos hasta `status: "completed"`, y después bajar `GET {backend}/api/download/{jobId}`. Mejor eso que hacer que el agente llame a `estado_video` en bucle (cada consulta gasta tokens).

El backend arma `downloadUrl` con su variable `PUBLIC_BASE_URL` (si no, con la dirección por la que lo llamaron). Los renders quedan en `RENDERS_DIR` con su estado en `<jobId>.json`, así que los links sobreviven a reinicios: en Docker, `RENDERS_DIR` tiene que ser un volumen.

## Despliegue en producción (EasyPanel)

El MCP va como **servicio aparte** del video maker, con su propia imagen (`mcp/Dockerfile`).

1. **Usuario de sólo lectura en el Postgres de Evolution** (no usar `postgres`):
   ```sql
   CREATE ROLE mcp_lector LOGIN PASSWORD '<clave larga>';
   GRANT CONNECT ON DATABASE evolution TO mcp_lector;
   GRANT USAGE ON SCHEMA public TO mcp_lector;
   GRANT SELECT ON "Message", "Instance" TO mcp_lector;
   ```
2. **Servicio nuevo** tipo App, desde el repo de GitHub: *Build path* `/mcp`, *Dockerfile* `Dockerfile`. Puerto interno `3333`.
3. **Variables de entorno** del servicio:
   ```
   EVOLUTION_DB_URL=postgres://mcp_lector:<clave>@<servicio-postgres-de-evolution>:5432/evolution
   MCP_HTTP_TOKEN=<token largo al azar>
   VIDEO_MAKER_URL=http://<servicio-video-maker>:3001
   VIDEO_MAKER_PUBLIC_URL=https://<dominio-público-del-video-maker>
   ```
   Con los nombres internos de EasyPanel (mismo proyecto) el Postgres no necesita el puerto 5432 abierto a internet. `MCP_HTTP_PORT` ya viene en `3333` en la imagen.
4. **En el servicio del video maker** agregar `PUBLIC_BASE_URL=https://<dominio-público-del-video-maker>` (para el link que llega al webhook). `OPENAI_API_KEY` ya la tiene: la transcripción la hace el backend.
5. **Dominio**: si n8n está en el mismo proyecto, no hace falta; n8n usa `http://<servicio-mcp>:3333/mcp`. Si está en otro servidor, publicarlo con HTTPS.
6. **Claude (claude.ai):** *Configuración → Conectores → Agregar conector personalizado*, URL `https://<dominio-del-mcp>/mcp`, *Sign-in method* API key con el `MCP_HTTP_TOKEN`, enviado como `Authorization: Bearer`.
7. Verificar: `GET /salud` → `{"ok":true}`. La imagen trae healthcheck con eso.

Lo que el MCP baja de WhatsApp queda en `/tmp/video-maker-mcp` del contenedor y se sube al backend; no necesita volumen.

## Notas

- Evolution no guarda los archivos (salvo S3/MinIO activado): se bajan de WhatsApp y se descifran con la llave del mensaje. Las URLs de WhatsApp vencen a las semanas; si algo ya no se puede bajar, la herramienta lo dice.
- **Evolution a veces borra el contenido de los mensajes** (los deja en `null` con estado `EDITED`): esos medios ya no se pueden bajar de ninguna forma. Con S3/MinIO activado en Evolution, el archivo queda guardado aparte. Conviene bajar el material apenas se marca.
- Si un álbum pierde la referencia a sus fotos, `bajar_marcados_whatsapp` toma la tanda de fotos mandada junto con él y lo avisa.
- Un fallo de subtítulos (OpenAI) hoy cancela `crear_video`; con `subtitulos: false` se hace sin ellos.
