# Interfaz de investigación — entrega del 29 de noviembre de 2026

## Paleta aprobada

Fondo #F3F5F9, superficies #FFFFFF, navegación #192B3D, texto #243044, acciones #315CB5 y bordes #DCE2EC. Los colores principales se centralizan como variables en src/index.css. Este ajuste solo modifica presentación.

## Qué cambió

Se reemplazó la cabecera editorial grande por un espacio de trabajo compacto con navegación lateral. La biblioteca permite filtrar identidades guardadas por nombre, cargo o jurisdicción, ignorando diferencias de acentos y mayúsculas, y separar registros con/sin informe. El filtro es local: no busca en internet ni consume Gemini.

El formulario Nueva investigación está separado de la biblioteca. Guardar la identidad conserva el comportamiento existente y no realiza una búsqueda externa. El expediente mantiene la identidad seleccionada aunque se edite otro formulario, y los resultados fuera de orden no reemplazan la persona visible.

El informe tiene un índice de secciones y muestra una sección a la vez. Conserva categorías de evidencia, fechas, errores, fuentes e historial de versiones. El registro de fuentes reúne las referencias únicas de las últimas versiones y distingue las devueltas por búsqueda de las propuestas por el modelo. Esto no certifica la exactitud de una fuente ni el respaldo de una afirmación.

Las preguntas de sesión tienen su propia vista privada. La descarga Markdown incluye las secciones públicas guardadas, sus límites y sus fuentes; no incluye preguntas privadas. La descarga se genera localmente y no consulta al proveedor. Los botones de investigación, ampliación y reconsulta siguen conectados al servidor existente; no se cambió el backend ni su esquema de datos.

## Verificación ejecutada

- npm run lint: TypeScript estricto aprobado.
- npm test: 22 pruebas aprobadas, incluidas API, persistencia, caché, protección de origen, privacidad y PostgreSQL real.
- npm run build: cliente y servidor compilados correctamente. Se observaron avisos no bloqueantes de dependencias; no se cambiaron dependencias para este rediseño.
- npm run test:ui: 1 recorrido ampliado aprobado en Edge real con PostgreSQL real y proveedor ficticio. Cubre alta, caché, cambio de identidad con respuestas en vuelo, historial, filtros con acentos, fuentes deduplicadas, preguntas, descarga sin preguntas privadas y móvil de 390 px sin desborde de página. Sin errores JavaScript.
- npm run test:production: 1 prueba aprobada del servidor compilado, migraciones y cliente/API, sin depender de tsx en producción.
- npm run test:client-secret: cliente compilado sin clave, SDK ni endpoint directo de Gemini.
- npm run check:secrets: sin secretos reportados en los archivos compartibles.

Las capturas se guardan en outputs/ y no se incluyen en Git. Se inspeccionaron las capturas de escritorio y móvil. No se verificó exhaustivamente la accesibilidad ni la compatibilidad de todos los navegadores. No se consumió la API externa ni se hicieron investigaciones sobre personas reales durante estas pruebas.

## Abrir y continuar

Requisitos: Node 22 o posterior, npm y PostgreSQL. Para ver la demostración existente sin clave: npm ci, npm run build y npm run demo:local; abrir http://127.0.0.1:3011. Usa PostgreSQL embebido y datos ficticios, con Gemini desconectado. El script conserva los datos demo locales y no los comparte en Git.

La integración del proveedor ya existe en server/gemini.ts. Para uso real se necesitan la base de datos y la clave del proveedor configuradas exclusivamente en el servidor, fuera de Git y de variables VITE_. Ver README.md. La interfaz lista no acredita una generación real: falta verificar credencial, modelo, cuota y calidad de fuentes con un caso autorizado antes de considerarla operativa con datos reales.

La aplicación no implementa aún cuentas recuperables, sincronización de sesiones entre dispositivos ni todos los requisitos para un servicio público. Para Cloud/Antigravity usar el repositorio, el lockfile y la documentación: las credenciales, bases, voces o automatizaciones de una PC no viajan con Git.
