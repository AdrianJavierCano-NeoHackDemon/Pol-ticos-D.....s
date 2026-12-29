# Interfaz

Pensada para cualquier persona, sin conocimientos previos, en computadora y celular. Conserva la paleta aprobada en noviembre de 2026: fondo #F3F5F9, superficies #FFFFFF, navegación #192B3D, texto #243044, acciones #315CB5 y bordes #DCE2EC, como variables en `src/index.css`.

- **Acceso** (`src/Access.tsx`): explica qué hace la app y la diferencia entre denuncia, investigación y sentencia. Solo aparece cuando hay cuentas configuradas.
- **Mis personas**: lista guardada con búsqueda local. Sin personas guardadas, muestra directamente el formulario para agregar la primera.
- **Informe**: un tema por vez, con pestañas de medidor, fuentes y preguntas privadas. Cada botón que consulta a Gemini dice cuántas consultas usa como máximo; si no hay nada vencido, no se ofrece actualizar todo.
- **Comparar**: de 2 a 3 personas de la lista, con veredicto por reglas, medidor y resumen por tema. Abrirla no gasta consultas.
- **Encuestas** (`src/Polls.tsx`): votación, resultados y administración. Las publicadas por consultoras van en el informe y en la comparación.
- **Ayuda**: etiquetas, límites, vigencia, privacidad y borrado de datos.
- **Responsabilidad e imparcialidad** (`src/Legal.tsx`): descargo y declaración, enlazados al pie de cada pantalla y visibles antes de entrar. El aviso corto también encabeza el informe descargado. Es un borrador: falta la revisión de un abogado.

Criterios: denuncia, investigación y sentencia se distinguen por texto e ícono además del color; botones de al menos 44 px; se respeta la preferencia de reducir movimiento.

`npm run test:ui` recorre todo en un navegador real con datos ficticios, incluido un ancho de 390 px sin desborde. No se hizo una auditoría completa de accesibilidad.
