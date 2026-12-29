# Monitor de Integridad Pública · Mendoza

Aplicación de investigación de registros públicos con React, TypeScript, Express y Gemini con Google Search. Guarda identidades desambiguadas, informes por sección, fuentes y versiones. Calcula un medidor con reglas fijas y públicas sobre antecedentes con fuente; no certifica integridad ni metodologías de organizaciones externas.

## Interfaz de trabajo

La lista de personas y el informe son pantallas separadas. El informe se navega por temas y tiene vistas de fuentes y preguntas privadas, más descarga Markdown de las secciones públicas. [INTERFAZ.md](INTERFAZ.md) describe la interfaz.

## Inicio local con PostgreSQL (destino principal)

Requisitos: Node.js 22 o posterior y PostgreSQL 17 (o Docker Compose). No se necesita una clave Gemini para leer datos ya guardados; sí para investigar o actualizar.

1. Ejecutar `npm ci`.
2. Copiar `.env.example` a `.env` (ignorado por Git).
3. Definir una contraseña local en `POSTGRES_PASSWORD` y la misma, codificada como URL cuando corresponda, en `DATABASE_URL`. No dejar `REEMPLAZAR`.
4. Iniciar la base: `docker compose up -d db`. Alternativamente, crear una base propia en PostgreSQL y configurar su URL.
5. Configurar `GEMINI_API_KEY` únicamente en `.env.local` o en el entorno del servidor. Nunca usar variables `VITE_` para secretos.
6. Ejecutar `npm run dev`; abrir [http://127.0.0.1:3000](http://127.0.0.1:3000).

El servidor aplica las migraciones idempotentes de `migrations/` bajo un bloqueo transaccional. La UI usa /api mediante el proxy de Vite; el navegador nunca importa el SDK de Gemini.

Para probar la interfaz sin PostgreSQL puede usarse `STORE_DRIVER=file` en `.env.local`. Es un almacén de desarrollo de un solo proceso, con escritura atómica y bloqueo; no es el destino de producción y no migra automáticamente sus datos a PostgreSQL.

Producción local: `npm run build` y `npm start`, con PostgreSQL. La aplicación se sirve en [http://127.0.0.1:3001](http://127.0.0.1:3001). No se publicó ni se configuró infraestructura cloud.

## Identidad y privacidad

La clave de caché es SHA-256 de nombre, jurisdicción y cargo/período u otro dato desambiguador, normalizados en acentos, mayúsculas y espacios. No se fusionan identidades por similitud. Cambiar los datos distintivos crea otra identidad; es preferible confirmar datos antes de registrar. El proveedor debe confirmar la identidad; una respuesta ambigua no reemplaza el informe previo.

Los informes de registros públicos son caché compartida entre visitantes que registran la misma identidad. Cada visitante tiene una cookie de sesión aleatoria HttpOnly y SameSite=Strict, con 90 días de duración. La base solo conserva su hash. Las búsquedas guardadas y preguntas se consultan por propietario de sesión; el texto de una pregunta no se devuelve a otras sesiones ni se usa en un informe público. Una pregunta incluye su propia respuesta previa como contexto, nunca preguntas de terceros.

En uso local sin Google, las sesiones anónimas no son cuentas con login, recuperación o sincronización entre dispositivos. Borrar la cookie pierde el acceso a ese historial privado; no se debe ingresar información sensible. **Borrado y retención.** Cada visitante puede quitar una identidad de su biblioteca (`DELETE /api/people/:id`, borra el vínculo y sus preguntas privadas sobre esa persona) o borrar todo su historial y su sesión (`DELETE /api/session`, desde "Cómo funciona"). El informe público no se borra: es caché compartida con otros visitantes. Al vencer la sesión (90 días) un proceso diario elimina automáticamente su biblioteca y sus preguntas; las tareas terminadas se limpian a los 7 días. Una identidad que nadie guarda deja de actualizarse en segundo plano.

Las cuentas con Google cubren la publicación en internet (ver más abajo). Falta redactar los términos de uso y la política de privacidad.

Investigar envía a Google la identidad, la sección solicitada y la versión anterior de esa sección. Una consulta guardada vigente no envía datos a Google. Las claves, URL de base y cookies no se envían al modelo ni se registran en los errores públicos.

## Publicar en internet

El servidor no arranca con una configuración insegura. Para escuchar fuera del equipo exige estas variables:

| Variable | Valor |
|---|---|
| `APP_ORIGIN` | `https://tu-dominio`, exacto y sin barra final |
| `BIND_HOST` | `0.0.0.0`, o la dirección que pida el alojamiento |
| `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET` | Credenciales de un cliente OAuth "Aplicación web" de Google Cloud, guardadas como secretos del alojamiento. Su URI de redirección autorizada es `APP_ORIGIN` + `/api/login/callback` |

- Con esas credenciales, toda la API exige una cuenta; solo quedan abiertos `/api/health`, `/api/access` y el ingreso. No hay contraseñas propias. Se guardan el correo y un identificador derivado del de Google. La sesión dura 30 días; vencer no borra los datos de la cuenta. Cada persona puede borrar su cuenta y sus datos desde "Cómo funciona".
- Los informes son una caché compartida: quien registra la misma identidad ve el mismo informe. La biblioteca y las preguntas son privadas de cada cuenta.
- Topes en 24 horas, con PostgreSQL: `ACCOUNT_CALLS_PER_DAY` por cuenta (24, para comparar tres personas completas) y `GEMINI_MAX_CALLS_PER_DAY` entre todas (200), además del tope por hora. Investigar una persona usa 4 consultas; con todos los temas, 8. Borrar la cuenta y volver a entrar no reinicia el tope.
- Lo guardado antes en una sesión anónima local no se traslada a una cuenta.
- Con `APP_ORIGIN` en `https://`, la cookie es siempre `Secure` y se envía HSTS. El cifrado HTTPS lo aporta el alojamiento o un proxy propio.
- `TRUST_PROXY` indica cuántos proxies hay delante (1 al publicar). Un valor mayor al real permitiría falsear la dirección del visitante y eludir los límites.
- Las respuestas llevan una política de contenido (CSP) que impide ejecutar scripts ajenos o mostrar la app dentro de otro sitio, y piden a los buscadores que no la indexen.

## Caché y actualizaciones verificables

| Entrada | Vigencia |
|---|---|
| Trayectoria | 30 días |
| Situación judicial | 1 día |
| Patrimonio, transparencia, vínculos, financiamiento y decisiones | 7 días |
| Respuesta a una pregunta de esa sesión | 1 día |

- Abrir una identidad o filtrar el historial lee solamente PostgreSQL.
- “Investigar / actualizar vencidas” cubre las cuatro secciones básicas y las adicionales ya solicitadas. Solo consulta entradas faltantes, vencidas o con versión de prompt/modelo distinta.
- “Ampliar investigación” solicita vínculos, financiamiento y decisiones, reutilizando lo vigente.
- “Reconsultar sección ahora” fuerza exclusivamente esa sección. Actualizar una pregunta afecta únicamente esa respuesta privada.
- La clave de deduplicación es identidad+sección; para preguntas incluye propietario+pregunta normalizada. Solicitudes idénticas en paralelo comparten trabajo dentro del proceso y mediante advisory locks de PostgreSQL entre instancias.
- Cada actualización recibe la versión previa y su fecha como contexto. Se guarda una nueva instantánea completa de la sección. No hay un feed documental, ETags ni revalidación HTTP por URL: Gemini puede volver a buscar toda la sección. No se promete actualización exclusivamente por documentos nuevos.
- **Actualización automática (opt-in).** Con `BACKGROUND_REFRESH=true`, PostgreSQL y `GEMINI_API_KEY`, un worker encola cada `BACKGROUND_INTERVAL_SECONDS` (300 por defecto) hasta `BACKGROUND_BATCH` secciones vencidas ya investigadas de identidades guardadas, las más guardadas primero, y las procesa. Las tareas viven en la tabla `research_jobs`: varias instancias no toman la misma, un proceso interrumpido se recupera al vencer su lease de 5 minutos, los fallos se reintentan con espera exponencial (2, 4, 8… hasta 1 h; 5 intentos), la cuota o el presupuesto agotados difieren la tarea sin gastar intentos y los errores de configuración (clave, acceso, modelo) fallan sin reintentar. Una sección que falló no se vuelve a encolar durante 1 hora, y una tarea dada por fallida (errores permanentes o 5 intentos) no se vuelve a crear durante 24 horas. Si nadie guarda ya la identidad, sus tareas pendientes se descartan. `BACKGROUND_BATCH` admite de 1 a 100 y `BACKGROUND_INTERVAL_SECONDS` de 1 a 86400 (mínimo efectivo: 30); un valor inválido impide arrancar. Las llamadas usan el presupuesto compartido y un dueño interno, por lo que el tope por dueño (20 por hora) limita el consumo automático. Está desactivado por defecto porque gasta cuota.
- Los snapshots anteriores son inmutables. Los errores se guardan aparte y no borran el último resultado válido. No hay actualizaciones periódicas ni recálculos de otras personas.
- Cambiar `PROMPT_VERSION` o `GEMINI_MODEL` invalida vigencia, sin borrar historia. Las URLs se deduplican quitando fragmentos y parámetros de seguimiento conocidos, manteniendo otros parámetros significativos.

## Medidor y comparación

`shared/meter.ts` contiene la regla completa y es igual para todas las personas. El modelo solo extrae antecedentes y los clasifica por tipo y etapa; el servidor rechaza cualquier puntaje que proponga.

- Parte de 100 y resta puntos fijos por causa o sanción con fuente. Una denuncia pesa menos que una investigación, y esta menos que una condena. Las denuncias sin avance tienen un máximo conjunto. Una causa cerrada sin condena no resta.
- Cada causa cuenta una vez, por su última etapa. Si la etapa no coincide con el tipo de evidencia, no se cuenta y se avisa.
- Sin las secciones Situación judicial y Transparencia, o sin información suficiente, no hay puntaje: la falta de datos no se muestra como falta de antecedentes.
- El veredicto compara de 2 a 3 personas con esas reglas y exige datos de todas. Una diferencia menor a 5 puntos se informa como no relevante. No evalúa propuestas ni recomienda a quién votar.
- Los pesos son una decisión editorial de esta aplicación, no un estándar oficial. La clasificación depende de la IA: requiere revisión humana antes de difundirse.

## Encuestas

Hay dos clases, siempre separadas del medidor y del veredicto.

- **Publicadas** (sección `polls` del informe): encuestas de consultoras y medios, con ficha técnica y fuente. Lo que la fuente no informa se muestra como faltante; nunca se estima ni se promedia.
- **Propias** (pestaña Encuestas): las crea quien tenga su correo en `ADMIN_EMAILS`. Sin cuentas, en uso local, administra quien usa el equipo. Un voto por cuenta de Google, que no se puede cambiar. Los candidatos no se editan después de publicar.
- **Secreto del voto:** se suma un total por candidato y se guarda aparte una marca que impide votar dos veces, sin opción ni hora. Los resultados avanzan de a 10 votos, se muestran solo a quien ya votó o al cerrar, y nunca se informa el total exacto en curso. Al cerrar se suma la última tanda si tiene 5 votos o más. No es una muestra representativa y alguien con varias cuentas de Google puede votar varias veces.
- **Veda:** ocho días antes de cada fecha de elección cargada, y hasta las 21 de ese día, el servidor retira las encuestas publicadas y los resultados propios, y rechaza votos y búsquedas. Se basa en la Ley 26.215 (art. 44 quáter) y el Código Electoral Nacional (art. 71). **Si no se cargan las fechas, no se aplica.** Las respuestas privadas ya guardadas en “Mis preguntas” no se revisan.

## Retirar un informe reclamado

Quien administra puede retirar un informe desde la ficha de la persona. Se oculta para todas las cuentas, con su historial y las respuestas a preguntas privadas, y no se puede regenerar a mano ni en segundo plano. No borra los datos: reponerlo los vuelve a mostrar.

El retiro alcanza a todo nombre que contenga todas las palabras del nombre retirado, sin importar tildes, signos, orden ni palabras de más, como un título, un cargo o un segundo nombre. Si el nombre retirado tiene una sola palabra, exige coincidencia exacta. Por eso también puede ocultar a un homónimo o a alguien con un nombre más largo. Reponer desde cualquiera de esas fichas quita el retiro para todas.

No reconoce apodos, nombres incompletos o mal escritos, ni a la persona nombrada en el campo del cargo, en una pregunta o en el informe de otra. Tampoco alcanza a las copias descargadas. Al cargar una persona se rechazan los nombres que mezclan el alfabeto latino con otro.

## Evidencia, fuentes y límites

El servidor exige JSON validado con Zod. Denuncia/alegación, investigación judicial, sentencia, registro público y no verificado son categorías distintas. No se aceptan puntajes arbitrarios ni hallazgos verificables sin referencias presentes en las fuentes de búsqueda. “Evidencia insuficiente” es un estado válido; no significa integridad ni culpabilidad.

Se conservan fuentes, fechas declaradas, consultas y soportes devueltos por Google Search, además de sus sugerencias cuando existen. Las sugerencias se muestran en un iframe aislado sin scripts, con CSP; las referencias propuestas por el modelo que no constan en la búsqueda se señalan por separado. Google Search entrega enlaces intermedios propios en lugar de la dirección del documento: el servidor lee únicamente su destino (cabecera `Location`, sin visitar el sitio) para comparar y guardar la dirección real. Si no puede averiguarlo, la validación sigue rechazando el hallazgo. Conservar una referencia no demuestra que una fuente sea correcta ni que respalde la interpretación. Se requiere revisión humana para usos editoriales.

El modelo sigue siendo configurable y el valor de ejemplo conserva el del prototipo. La compatibilidad de Google Search con salida estructurada y la disponibilidad del modelo dependen del servicio/cuenta. Una respuesta rechazada, truncada o inválida falla de forma cerrada; no se hace un segundo llamado automático que duplique costos.

## Concurrencia y consumo

PostgreSQL coordina entre instancias hasta 4 llamadas simultáneas al proveedor (`GEMINI_MAX_CONCURRENT`) y 2 por cuenta, con leases de 90 segundos; quien espera más de 5 minutos recibe un aviso de demanda alta; cada llamada tiene timeout de 60 segundos y un intento de SDK. El presupuesto predeterminado es 60 intentos por hora para toda la aplicación. Por cuenta alcanza para completar tres personas; cuando ya se usó la mitad de la hora, para una. Es configurable el global mediante `GEMINI_MAX_CALLS_PER_HOUR`. Los fallos cuentan como intentos. No se cuentan lecturas ni aciertos de caché.

Hay un límite HTTP adicional por visitante: 30 escrituras y 300 lecturas por minuto y 20 ingresos cada 15 minutos, JSON de hasta 16 KB y entradas de longitud acotada. Se cuenta en memoria, por proceso: es un freno contra abuso, no una defensa contra un ataque distribuido.

Los turnos por tema son filas con vencimiento que se renuevan: esperar a la IA no retiene conexiones. La base usa índices para secciones/versiones, sesiones y consumo. Este diseño habilita varias instancias; no se midió capacidad de usuarios ni se garantiza una cifra de concurrencia. Las cuotas deben medirse y ajustarse antes de escalar. La cola durable cubre solo las actualizaciones en segundo plano: una petición interrumpida de un visitante no se reintenta sola, y el visitante debe repetirla.

## Verificación

- `npm run lint`: TypeScript en modo estricto.
- `npm test`: API HTTP real, validación, identidad, respuestas fuera de orden, caché, fallos y pruebas con PostgreSQL 17 embebido real. Los datos y Gemini se simulan; no consume API.
- `npm run build`: cliente de producción y servidor JavaScript compilado en `dist-server/`.
- `npm run test:client-secret`: comprueba que el cliente compilado no contiene clave, SDK o endpoint directo de Gemini.
- `npm run test:ui`: navegador real, backend y PostgreSQL real, con proveedor ficticio. Requiere Microsoft Edge instalado o `BROWSER_EXECUTABLE`. Ejecutar el build antes.
- `npm run test:production`: inicia el servidor compilado con `node`, migra PostgreSQL real y verifica cliente/API y el error por clave ausente. No depende de tsx en producción.
- `npm run check`: tipos, tests, build, comprobación de secretos y arranque de producción.

PostgreSQL embebido es solo una dependencia de desarrollo para las pruebas. Sus binarios se descargan con npm; puede necesitar `autoRehydrateSymlinks` (ya configurado) o permisos del entorno. No instala servicios ni usuarios del sistema. Los clústeres aislados quedan en `.test-data/`, ignorado por Git. Las capturas se guardan en `outputs/` o en `UI_OUTPUT_DIR`.

Las pruebas automáticas usan proveedores simulados y un servidor HTTP local; no consumen la API de Gemini ni certifican la precisión de informes reales. El estado de la verificación manual se documenta al final.

## Dependencias y estado de entrega

El servidor de producción inicia con JavaScript compilado y no depende de herramientas de desarrollo. Vite y sus plugins son dependencias de desarrollo. Se actualizaron paquetes dentro de sus rangos compatibles y se fijó una resolución `qs >=6.17.1` para las alertas heredadas de Express 4; los tests de API y navegador cubren la integración.

La biblioteca consulta un resumen SQL sin cargar los textos de informes o preguntas de otros visitantes. Las escrituras insertan únicamente nuevas versiones; no reinsertan todo el historial. El expediente devuelve las 10 versiones más recientes de cada sección con el total (`historyTotals`); las anteriores se piden por páginas con `GET /api/people/:id/sections/:section/versions?before=<revision>&limit=10` (1 a 50). Actualizar una sección ya no relee ni reinserta la historia. Las preguntas privadas siguen cargándose completas (hay un máximo de 100 por identidad). Conviene medir con datos representativos. La presencia de PostgreSQL no equivale a una garantía de capacidad.

## Continuar desde otro equipo, Antigravity o un entorno Cloud

El repositorio contiene código, migraciones y pruebas. Las claves, bases, sesiones, informes de ejecución, capturas y dependencias locales no se sincronizan.

```sh
git clone https://github.com/AdrianJavierCano-NeoHackDemon/Pol-ticos-D.....s.git politicos
cd politicos
npm ci
```

Usar Node.js 22 o posterior y configurar PostgreSQL como se indica arriba. Crear un archivo local a partir de `.env.example` y suministrar los secretos fuera de Git. Después ejecutar `npm run dev`; para el servidor compilado, `npm run build` y `npm start`.

Para una demostración sin Gemini: `npm run build` y `npm run demo:local`. Inicia PostgreSQL embebido en loopback, conserva datos ficticios en `data/demo/` y sirve la interfaz en [http://127.0.0.1:3011](http://127.0.0.1:3011). Requiere que esos puertos estén libres y permisos para ejecutar PostgreSQL. En Linux, el proceso PostgreSQL debe ejecutarse con un usuario sin privilegios de root. La prueba de navegador requiere un navegador Chromium compatible y permite configurar `BROWSER_EXECUTABLE` cuando no hay Microsoft Edge.

`scripts/start-real.mjs` es un auxiliar para una verificación manual acotada, no el arranque general del producto. Requiere los archivos privados de configuración e identidad de esa sesión, que deliberadamente no están en Git, y conserva un bloqueo de un intento. Usar el arranque general con PostgreSQL y las variables de entorno para una instalación nueva; no eliminar bloqueos de una verificación anterior para repetir llamadas sin autorización.

## Diagnóstico de la integración Gemini

Se conservan categoría, etapa, estado HTTP y motivos de finalización permitidos, sin guardar mensajes crudos del SDK, claves, cabeceras ni prompts en el diagnóstico. Los errores de red, servidor, cuota, autenticación, respuesta incompleta, JSON, esquema e integridad de referencias tienen pruebas deterministas mediante el SDK real conectado a un servidor HTTP local.

En el SDK bloqueado por este lockfile, configurar `retryOptions.attempts=1` activa una ruta que elimina el estado HTTP de los errores. El adaptador evita esa capa; las pruebas de regresión verifican tanto la pérdida anterior como que el transporte corregido conserva el estado y realiza un solo envío, incluso ante HTTP 429 y 503.

El intento manual real anterior no produjo un informe válido y su causa exacta no pudo reconstruirse con los registros disponibles. Una lectura separada de metadatos del modelo respondió correctamente; eso no verifica generación, cuota, grounding ni citas. La corrección se verificó sin repetir la generación real. No hay un resultado factual real certificado por estas pruebas.

Antes de compartir cambios se puede ejecutar `npm run check:secrets`, o `npm run check:secrets -- --staged` para revisar exclusivamente lo preparado para commit. Solo informa rutas sospechosas; no imprime valores encontrados.
