# Video maker

Editor de videos (slideshows de fotos con canción y subtítulos): `frontend/` (React + Remotion), `backend/` (Express: subida, transcripción con Whisper, render), `mcp/` (servidor MCP para que un agente arme videos; ver `mcp/README.md`).

## Estándares del negocio (respetar siempre)

- **Todo video empieza con una placa de título de dos líneas acordes a la canción:** título (nombre de la persona o la ocasión) y subtítulo (frase corta de la letra). En el MCP son obligatorios (`titulo`, `subtituloTitulo`); la letra se lee con `letra_cancion`.
- **Títulos: Agbalumo, 90 px.**
- **Subtítulos: ADLaM Display, 72 px.**
- **Videos del MCP: 720×1280 (vertical) a 14 fps.** Renderizan unas 2,3 veces más rápido que a 1080×1920 y 30 fps, y en WhatsApp se ven igual. Los tamaños de letra de arriba son sobre 1080 de ancho: a 720 el MCP los escala (60 / 48 px) para que se vean igual. Definido en `mcp/src/buildConfig.ts` (`VERTICAL`, `FPS_POR_DEFECTO`).
- **Fotos de unos 5 segundos:** con canción, el MCP repite las fotos en orden (1, 2, 3… 1, 2, 3…) las veces que haga falta para que cada una dure unos 5 s (≈1 s de transición + 4 s sola) y llenen la canción; si hay muchas fotos no repite y van un poco más rápido (mínimo 2 s). `SEGUNDOS_POR_FOTO` en `mcp/src/buildConfig.ts`; `segundosPorImagen` lo cambia para un video y `repetirFotos: false` lo apaga.
- **Transiciones "variadas" por defecto** en el MCP: alterna desenfoque, luz cálida, zoom con estela, empuje, destello, cubo y corazón (`RUEDA_TRANSICIONES`). Las transiciones viven en `frontend/src/remotion/utils/transitions.ts`; sus duraciones se repiten en `mcp/src/buildConfig.ts` y tienen que coincidir.
- **Fondo difuso:** la foto de adelante tiene su propio zoom suave del 92% al 100% (nunca se corta) y el fondo va desenfocado al 1,25% del ancho.

Están definidos en dos lugares, que tienen que coincidir:
- `frontend/src/constants/fonts.ts` → `TITLE_DEFAULT_FONT`, `SUBTITLE_DEFAULT_FONT` (editor web).
- `mcp/src/buildConfig.ts` → `FUENTE_TITULO`, `FUENTE_SUBTITULOS` (videos hechos por el MCP).

No cambiarlos salvo que el usuario lo pida. Si un video armado a mano (`renderizar_config` o JSON propio) trae títulos o subtítulos, usar estas mismas fuentes y tamaños.

Las fuentes de Google que use un video las baja el render solo y espera a tenerlas (`frontend/src/remotion/utils/useVideoFonts.ts`). Una fuente nueva para el selector del editor se agrega en `FONT_OPTIONS` y `GOOGLE_FONTS_URL` (`frontend/src/constants/fonts.ts`).

## Render

El backend renderiza por defecto con el **render rápido** (`backend/src/utils/renderCanvas.ts`): abre en su Chrome la página de `frontend/src/renderer/servidor.ts`, que dibuja en canvas con el mismo `VideoRenderer` del exportador del editor, en tramos paralelos; ffmpeg los une y pega la canción. Es unas 10 veces más rápido que Remotion, que queda de respaldo si algo falla (`RENDER_MOTOR=remotion` para usarlo siempre). Por eso **todo efecto visual existe dos veces**: en los componentes de Remotion y en `VideoRenderer.ts`. Las transiciones se describen una sola vez, en números (`efectoEntrada`/`efectoSalida` en `transitions.ts`), y cada motor las dibuja: un cambio ahí sirve para los dos; uno en `ImageSlide`, `TitleSlide` o `SubtitleLayer` hay que repetirlo en `VideoRenderer.ts`.

## Material de WhatsApp

El MCP se despliega aparte con `mcp/Dockerfile` (modo HTTP para n8n); variables y pasos en `mcp/README.md`.

Convención del equipo: en el chat del cliente se reacciona con 📷 a la primera foto (o al álbum) y con 🎼 a la canción. Cada par 📷 + 🎼 es un *pedido*; un cliente puede tener varios. `bajar_marcados_whatsapp` baja el pedido pendiente más antiguo y salta los que ya tienen video; es la forma preferida de juntar el material (ver `mcp/README.md`). También trae la letra aprobada que le mandamos al cliente en el chat (`letra.txt`), y con ella se corrigen los subtítulos: los nombres tienen que salir como en esa letra. La corrección con la letra (`backend/src/utils/lyricsAlign.ts`) cambia solo el texto palabra por palabra y corta un subtítulo por verso, sin mover los tiempos de Whisper: no volver a usar GPT para reescribir subtítulos, porque los desincroniza.

## Fotos

Al subir una imagen el backend (`backend/src/utils/photo.ts`) aplica la rotación EXIF y, si es una captura de pantalla (Facebook, Instagram, WhatsApp, recuerdos con marco), la recorta a la foto. Encuadre automático: si tiene la orientación del video llena la pantalla; si no (horizontal o cuadrada en un video vertical), va entera con fondo difuminado. Con `DEBUG_CAPTURA=1` el backend explica por qué no detectó una captura.

## Local

- Backend: `cd backend && npx tsx src/index.ts` (puerto 3001; lee `../.env`).
- Si la terminal ya trae una `OPENAI_API_KEY`, esa le gana a la del `.env` (dotenv no pisa variables existentes).
- Hace falta `ffprobe` (paquete `ffmpeg` del sistema) para medir la duración de las canciones.
