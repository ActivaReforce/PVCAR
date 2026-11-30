import { z } from 'zod';
import { alcanceDe } from '../../lib/alcance.js';
import { auditar } from '../../lib/auditoria.js';
import { firmarFoto, firmarFotos } from '../../lib/storage.js';
import { enTransaccion } from '../../lib/tx.js';
import { getSupabaseAdmin } from '../../config/supabase.js';
import { claveEs } from '../auth/auth.service.js';
import { offsetDe, paginacionSchema } from '../../lib/paginacion.js';
import type { AuthUser } from '../../middleware/auth.js';
import { ApiError } from '../../middleware/error.js';
import * as repo from './representantes.repository.js';

/**
 * Representantes.
 *
 * El módulo que **no existía**. Los representantes se ataban desde la ficha de
 * cada alumno, uno a uno, y no había ninguna pantalla donde ver quiénes son,
 * cuántos hijos tiene cada uno ni si han respondido las encuestas. Sin eso, el
 * módulo de Encuestas no tiene a quién preguntar.
 *
 * Aquí **no se dan de alta personas**: un representante es un usuario con el
 * rol 4, y su ficha de `padre` la crea Usuarios al concederle el rol. Esta
 * pantalla ve y ata; no duplica el alta.
 *
 * Hoy en producción hay **cero**. El módulo se estrena vacío, igual que
 * Encuestas.
 */

export const listarSchema = paginacionSchema.extend({
  buscar: z.string().trim().max(160).optional(),
  estado: z.coerce.number().int().positive().optional(),
});

export const hijosSchema = z.object({
  nino_ids: z
    .array(z.number().int().positive())
    .max(20)
    .refine((ids) => new Set(ids).size === ids.length, 'Hay un alumno repetido'),
});

const campo = (max: number) => z.string().trim().max(max).optional().or(z.literal(''));

/**
 * Datos del representante y de factura (ficha de matrícula, sección A). Las
 * mismas reglas que la inscripción: cédula de 10 números, teléfono en números.
 * En la factura, vacío lo borra.
 */
export const datosSchema = z.object({
  usu_nombre: z.string().trim().min(3, 'Escribe el nombre completo').max(160),
  usu_cedula: z.string().trim().regex(/^\d{10}$/, 'La cédula debe tener 10 números'),
  usu_correo: z.string().trim().toLowerCase().email('Correo inválido').max(160),
  usu_telefono: z
    .string()
    .trim()
    .regex(/^(\d{7,15})?$/, 'El teléfono solo lleva números (entre 7 y 15)')
    .optional(),
  padre_factura_nombre: campo(160),
  padre_factura_identificacion: campo(20),
  padre_factura_correo: z.string().trim().toLowerCase().email('Correo inválido').max(160).optional().or(z.literal('')),
  padre_factura_direccion: campo(300),
});

export const idParamSchema = z.object({ id: z.coerce.number().int().positive() });

export const disponiblesSchema = z.object({
  buscar: z.string().trim().max(160).optional(),
});

const vacioANulo = (v: string | undefined | null): string | null => {
  const t = v?.trim();
  return t && t.length > 0 ? t : null;
};

export type RepresentanteConFoto = repo.RepresentanteListado & { usu_foto_url: string | null };

export interface ListaRepresentantes {
  representantes: Array<RepresentanteConFoto & { hijos_lista: repo.HijoEnLista[] }>;
  conteos: repo.ConteosRepresentantes;
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export async function listar(
  actor: AuthUser,
  query: z.infer<typeof listarSchema>,
): Promise<ListaRepresentantes> {
  const alcance = await alcanceDe(actor.usuario);

  const [{ items: lista, total }, conteos] = await Promise.all([
    repo.listarRepresentantes(
      alcance,
      query.buscar && query.buscar.length > 0 ? query.buscar : null,
      query.estado ?? null,
      { limit: query.limit, offset: offsetDe(query) },
    ),
    repo.contarRepresentantes(alcance),
  ]);

  const firmadas = await firmarFotos(lista.map((r) => r.usu_foto));

  return {
    representantes: lista.map((r) => ({
      ...r,
      usu_foto_url: r.usu_foto ? (firmadas.get(r.usu_foto) ?? r.usu_foto) : null,
    })),
    conteos,
    total,
    page: query.page,
    limit: query.limit,
    totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
  };
}

/**
 * Un representante está dentro del alcance si lo está alguno de sus hijos.
 *
 * Los que todavía no tienen ninguno solo los ve quien ve todo: si no, nadie
 * podría llegar a atarles el primero y quedarían invisibles para siempre.
 */
async function exigirVisible(
  actor: AuthUser,
  usuId: number,
): Promise<{ representante: repo.RepresentanteListado; alcance: Awaited<ReturnType<typeof alcanceDe>> }> {
  const representante = await repo.obtenerRepresentante(usuId);
  if (!representante) {
    throw new ApiError(404, 'Ese usuario no es un representante');
  }

  const alcance = await alcanceDe(actor.usuario);
  if (alcance.global) return { representante, alcance };

  const { items: visibles } = await repo.listarRepresentantes(alcance, null, null);
  if (!visibles.some((r) => r.usu_id === usuId)) {
    throw new ApiError(403, 'Ese representante esta fuera de tu alcance');
  }

  return { representante, alcance };
}

export interface FichaRepresentante {
  representante: RepresentanteConFoto;
  hijos: repo.HijoListado[];
}

export async function ficha(actor: AuthUser, usuId: number): Promise<FichaRepresentante> {
  const { representante } = await exigirVisible(actor, usuId);

  const hijos = representante.padre_id ? await repo.listarHijos(representante.padre_id) : [];

  return {
    representante: { ...representante, usu_foto_url: await firmarFoto(representante.usu_foto) },
    hijos,
  };
}

export async function disponibles(
  actor: AuthUser,
  usuId: number,
  buscar: string | undefined,
): Promise<repo.AlumnoDisponible[]> {
  const { representante, alcance } = await exigirVisible(actor, usuId);
  return repo.listarDisponibles(
    representante.padre_id,
    alcance,
    buscar && buscar.length > 0 ? buscar : null,
  );
}

/**
 * Sincroniza los hijos: llega la lista completa que debe tener.
 *
 * Solo se puede atar o soltar alumnos **del alcance de quien guarda**. Sin esa
 * comprobación, la lista que manda la pantalla se tomaría como la verdad
 * completa y un coordinador soltaría sin querer a los hijos de otro colegio que
 * ni siquiera ve. Es el mismo cuidado que en las disciplinas de una evaluación.
 */
export async function sincronizarHijos(
  actor: AuthUser,
  usuId: number,
  deseados: number[],
): Promise<FichaRepresentante> {
  const { representante, alcance } = await exigirVisible(actor, usuId);

  await enTransaccion(async (client) => {
    const padreId = representante.padre_id ?? (await repo.asegurarFicha(client, usuId));
    const actuales = await repo.hijosActuales(client, padreId);

    const aAtar = deseados.filter((id) => !actuales.includes(id));
    const aSoltar = actuales.filter((id) => !deseados.includes(id));

    for (const ninoId of aAtar) {
      if (!(await repo.ninoEnAlcance(client, ninoId, alcance))) {
        throw new ApiError(403, 'Alguno de esos alumnos esta fuera de tu alcance');
      }
      await repo.atar(client, padreId, ninoId);
    }

    for (const ninoId of aSoltar) {
      // Lo que no ves, no lo sueltas.
      if (!(await repo.ninoEnAlcance(client, ninoId, alcance))) continue;
      await repo.soltar(client, padreId, ninoId);
    }

    if (aAtar.length > 0 || aSoltar.length > 0) {
      await auditar(
        {
          actor,
          accion: 'editar',
          entidad: 'representante',
          entidadId: usuId,
          detalle: { nombre: representante.usu_nombre, atados: aAtar, soltados: aSoltar },
        },
        client,
      );
    }
  });

  return ficha(actor, usuId);
}

/** Lo que pasó con la contraseña al cambiar la cédula. */
export type ClaveTrasEditar =
  /** La cédula no cambió, o no tiene cuenta de acceso. */
  | 'sin_cambio'
  /** Seguía siendo la cédula vieja: ahora es la nueva. */
  | 'cambiada'
  /** Ya la había cambiado él: la cédula nueva es solo informativa. */
  | 'propia';

/**
 * Corrige los datos del representante y su facturación (solo Propietario,
 * 2026-11-30: los padres se equivocan al escribirlos en la inscripción).
 *
 * - Correo: es su usuario para entrar; se cambia también en Auth.
 * - Cédula: si su contraseña seguía siendo la cédula vieja (la inicial), pasa
 *   a ser la nueva; si ya la cambió, la suya se queda.
 * - La copia que guarda cada inscripción suya también se corrige, para que los
 *   reportes salgan con lo nuevo. Mensualidades lee siempre de la cuenta.
 */
export async function editarDatos(
  actor: AuthUser,
  usuId: number,
  input: z.infer<typeof datosSchema>,
): Promise<FichaRepresentante & { clave: ClaveTrasEditar }> {
  const { representante: antes } = await exigirVisible(actor, usuId);
  const datos = {
    nombre: input.usu_nombre,
    correo: input.usu_correo,
    cedula: input.usu_cedula,
    telefono: vacioANulo(input.usu_telefono),
  };
  const factura = {
    nombre: vacioANulo(input.padre_factura_nombre),
    identificacion: vacioANulo(input.padre_factura_identificacion),
    correo: vacioANulo(input.padre_factura_correo),
    direccion: vacioANulo(input.padre_factura_direccion),
  };
  const cambiaCorreo = datos.correo !== antes.usu_correo.trim().toLowerCase();
  const cambiaCedula = datos.cedula !== (antes.usu_cedula ?? '').trim();

  // Se asignan dentro de la transacción; el cast evita que TS los dé por fijos.
  let clave = 'sin_cambio' as ClaveTrasEditar;
  let authTocada = null as string | null;

  await enTransaccion(async (client) => {
    const otro = await repo.otroUsuarioCon(client, usuId, datos.correo, datos.cedula);
    if (otro) {
      throw new ApiError(
        409,
        otro.por === 'correo'
          ? `Ese correo ya es de otro usuario (${otro.usu_nombre}).`
          : `Esa cédula ya es de otro usuario (${otro.usu_nombre}).`,
      );
    }

    const padreId = antes.padre_id ?? (await repo.asegurarFicha(client, usuId));
    await repo.actualizarCuenta(client, usuId, datos);
    await repo.actualizarFactura(client, padreId, factura);
    const inscripciones = await repo.corregirInscripciones(client, usuId, datos, factura);

    // Auth al final: si falla, la transacción se deshace y nada queda a medias.
    const authUserId = await repo.authUserIdDe(client, usuId);
    const cambiosAuth: { email?: string; password?: string; email_confirm?: boolean } = {};
    if (authUserId && cambiaCorreo) {
      cambiosAuth.email = datos.correo;
      cambiosAuth.email_confirm = true;
    }
    if (authUserId && cambiaCedula) {
      const sigueSiendoLaCedula = antes.usu_cedula ? await claveEs(antes.usu_correo, antes.usu_cedula) : false;
      clave = sigueSiendoLaCedula ? 'cambiada' : 'propia';
      if (sigueSiendoLaCedula) cambiosAuth.password = datos.cedula;
    }
    if (authUserId && Object.keys(cambiosAuth).length > 0) {
      const { error } = await getSupabaseAdmin().auth.admin.updateUserById(authUserId, cambiosAuth);
      if (error) throw new ApiError(400, `No se pudo actualizar la cuenta de acceso: ${error.message}`);
      authTocada = authUserId;
    }

    await auditar(
      {
        actor,
        accion: 'editar',
        entidad: 'representante',
        entidadId: usuId,
        detalle: {
          antes: {
            nombre: antes.usu_nombre,
            correo: antes.usu_correo,
            cedula: antes.usu_cedula,
            telefono: antes.usu_telefono,
            factura: {
              nombre: antes.padre_factura_nombre,
              identificacion: antes.padre_factura_identificacion,
              correo: antes.padre_factura_correo,
              direccion: antes.padre_factura_direccion,
            },
          },
          despues: { ...datos, factura },
          clave,
          inscripciones_corregidas: inscripciones,
        },
      },
      client,
    );
  }).catch(async (err: unknown) => {
    // Auth cambió y la base no: se devuelve el correo (la contraseña no se
    // puede devolver sin saberla; solo cambia si era la cédula vieja).
    if (authTocada && cambiaCorreo) {
      try {
        await getSupabaseAdmin().auth.admin.updateUserById(authTocada, {
          email: antes.usu_correo,
          email_confirm: true,
          ...(clave === 'cambiada' && antes.usu_cedula ? { password: antes.usu_cedula } : {}),
        });
      } catch (revertir) {
        console.error(`El correo de Auth quedo desincronizado para usu_id=${usuId}:`, revertir);
      }
    }
    throw err;
  });

  return { ...(await ficha(actor, usuId)), clave };
}
