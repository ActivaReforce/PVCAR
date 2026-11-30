-- =====================================================================
-- PVCAR — 0049_permiso_representantes.sql
-- Representantes, módulo propio en Permisos (2026-11-30).
--
-- Hasta ahora /representantes usaba permisos prestados: usuarios:ver para
-- verla y estudiantes:editar para atar representados. Desde ahora tiene su
-- casilla en Permisos:
--
--   representantes:ver    — la pantalla y la ficha.
--   representantes:editar — atar o soltar representados y corregir sus
--                           datos (nombre, cédula, correo, teléfono) y su
--                           facturación.
--
-- De serie, solo el Propietario (decisión del cliente). Coordinador y Admin
-- dejan de ver la pantalla; se les puede encender en Permisos.
--
-- Solo añade filas. Idempotente. Todo en una transacción. Igual en dev y
-- en prod.
-- =====================================================================

BEGIN;

INSERT INTO public.rol_permiso (rol_id, modulo, accion)
VALUES (1, 'representantes', 'ver'),
       (1, 'representantes', 'editar')
ON CONFLICT (rol_id, modulo, accion) DO NOTHING;

COMMIT;
