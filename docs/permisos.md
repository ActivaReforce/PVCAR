# Permisos: qué habilita cada casilla

Vigente desde la migración `0026_permisos_crud.sql` (2026-10-07). Sale de las rutas del backend (`requirePermission` en cada `*.routes.ts`), que es quien decide de verdad: la pantalla solo esconde botones.

**El alcance limita además de la casilla.** Propietario y Admin ven todo; el coordinador, sus colegios; el entrenador y sus auxiliares, sus disciplinas; el representante, solo a sus hijos (`lib/alcance.ts`). Marcar "Ver" nunca amplía el alcance.

| Módulo | Ver | Crear | Editar | Eliminar |
|---|---|---|---|---|
| Tablero | Ver el inicio | — | — | — |
| Usuarios | Lista y fichas (incluidos representantes) | Crear usuario | Datos, foto, roles, dar de baja o reactivar | Borrar del todo |
| Representantes (0049, solo Propietario de serie) | /representantes: lista y fichas | — | Representados; corregir datos (nombre, cédula, correo, teléfono) y facturación. Correo = usuario de acceso; cédula nueva = contraseña si seguía siendo la vieja; se corrige la copia de sus inscripciones (reportes) | — |
| Colegios | Lista y fichas | Crear | Datos, foto y asignar coordinadores | Borrar |
| Actividades | Catálogo | Crear | Editar | Borrar |
| Disciplinas | Lista y horarios | Crear | Horario, dar de baja o reactivar | Borrar |
| Entrenadores | Lista y fichas | *(se crean en Usuarios)* | Asignar disciplinas y auxiliares | *(no existe)* |
| Alumnos | Lista y fichas (filtro por disciplina, solo las de su alcance) | Crear | Datos, foto, inscribir en disciplinas, representantes, baja | Borrar |
| Evaluaciones (plantillas) | Ver las plantillas; el representante, las notas de sus hijos con su detalle (pestaña Mis hijos) | Crear plantilla | Datos, parámetros, vincular a disciplinas, baja | Borrar |
| Calificar evaluaciones | Notas y pendientes de los alumnos | — | Calificar y quitar la pendiente de un alumno | — |
| Asistencia de alumnos | Consultar listas e historial | — | Pasar lista | — |
| Asistencia de personal | Consultar listas | — | Pasar lista | — |
| Encuestas | Lista, vista previa y resultados (solo de las familias de su alcance) | Crear | Preguntas, finalizar, publicar, volver a borrador | Borrar |
| Inscripciones | Propietario: todo. Coordinador: alumnos nuevos (aprobadas) de sus disciplinas, sin montos. Representante: las suyas y sus mensualidades | *(las crea el representante desde el formulario)* | Aprobar, documentos, precios, abrir y cerrar | Rechazar |
| Novedades | Las suyas y las que le tocan (ver abajo) | Escribir una novedad | Pestaña Configuración: correo y avisos | Quitar novedades de la pantalla (también las propias; siguen en Reportes), ver quién escribió cada una y el reporte de Novedades |
| Reportes | Ver, gráficas y Data anterior | Exportar a Excel | — | — |
| Perfil | Ver y editar el propio perfil | — | — | — |
| Permisos | Ver la matriz | — | Guardar la matriz | — |

## Combinaciones que no se pueden guardar

- **Crear, Editar o Eliminar sin Ver** en el mismo módulo. En la pantalla, marcar una de ellas marca Ver; desmarcar Ver quita las demás.
- **Calificar evaluaciones sin Ver en Evaluaciones**: la pestaña de calificar vive dentro de Evaluaciones.

El backend las rechaza con 400 aunque lleguen por otro lado (`permisos.service.ts`). En la pantalla, el icono **!** junto a cada módulo explica en una línea qué hace cada casilla; el texto vive en `AYUDA` de `pages/Permisos.tsx`.

## Reglas que van por encima de la casilla

- **Plantilla de evaluación compartida:** quien no es Propietario ni Admin solo la cambia si **todas** las disciplinas que la usan están en su alcance (`exigirEditable` en `evaluaciones.service.ts`). Si no, 409.
- **Inscripciones y Mensualidades (2026-11-18):** administrar, Mensualidades y Configuración son **solo del Propietario**, se marque a quien se marque (`esPersonal`); el Admin tampoco. Cualquier otro con Ver: el coordinador (o quien tenga disciplinas en su alcance) ve los alumnos nuevos de sus disciplinas (`GET /inscripciones/nuevos`); el representante, las suyas y el pago de sus mensualidades.
- **Encuestas (gestión):** el representante no entra aunque tenga la casilla (`requirePersonal`).
- **Permisos:** guardar exige además ser Propietario o Admin. Al Propietario no se le pueden quitar Ver ni Editar de Permisos: sin ellas nadie podría volver a repartirlos.
- **Correos** (Configuración de Inscripciones): solo Propietario, sin casilla. El de Novedades lo abre la casilla Editar de Novedades (`0029`: Propietario y Admin).
- **Ausencias (punto 9):** no hay casilla propia. Las escribe el sistema al guardar la asistencia de alumnos, a nombre de quien guardó; las ve él, Propietario y Admin, y el representante del alumno si está marcada la casilla del correo de ausencias. Su correo se configura en la pestaña Configuración de Novedades (casilla Editar).
- **Novedades:** sin Eliminar nadie quita ninguna, ni siquiera la suya: lo enviado se queda. Eliminar es una baja: deja de verse en el módulo y sigue en Reportes → Novedades, que también pide Eliminar (Propietario y Admin, todas; otro con Eliminar, las suyas). Propietario y Admin ven todas; el resto, las suyas, las de personal que lo mencionan (si está activo el aviso al mencionado) y, si es representante, las de representantes que lo mencionan y las de sus hijos (si está activo el aviso al representante). Al escribir, Personal lista a quien tiene algún rol que no sea Representante; Alumnos y Representantes, solo los de su alcance; para el representante, su alcance al mencionar son **los alumnos del colegio de sus hijos** (excepción pedida por el cliente el 2026-10-12, solo para mencionar: no le abre fichas ni datos). Las listas se agrupan por colegio cuando hay más de uno. Las generales solo las ven su autor, Propietario y Admin.

## Qué cambió en la 0026

| Antes | Ahora |
|---|---|
| Asistencias: solo "Ver", que también dejaba pasar lista | Ver = consultar · Editar = pasar lista |
| Evaluaciones: "Editar" era calificar **y** cambiar la plantilla; el Entrenador lo tenía para calificar | Evaluaciones = plantilla · Calificar evaluaciones = notas. El Entrenador conserva calificar y pierde cambiar plantillas |
| Encuestas: "Ver" lo hacía todo, con las respuestas de todas las familias | Ver / Crear / Editar / Eliminar, y resultados solo del alcance |
| Permisos: "Ver" dejaba guardar | Ver = mirar · Editar = guardar |
| "Reporte del Estudiante": casilla que no abría nada | Quitada; al representante se le reconoce por su rol |
