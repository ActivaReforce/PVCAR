import type { PoolClient } from 'pg';
import { getPool } from '../../config/db.js';
import { ESTADO, ROL } from '../../lib/constants.js';
import { horarioTexto, horariosJson, primerHorario, type HorarioDisciplina } from '../../lib/horarios.js';
import { contieneSinTildes, sinTildes } from '../../lib/sql.js';
import { offsetDe } from '../../lib/paginacion.js';
import { cursoConParaleloSql } from '../../lib/paralelo.js';
import type { CobroAlumno, PrecioColegio } from './inscripciones.precios.js';
import type { TipoDocumento } from './inscripciones.documentos.js';
import type {
  ListarInscripcionesQuery,
  ListarNuevosQuery,
  NinoFormulario,
  RepresentanteFormulario,
} from './inscripciones.schemas.js';

/**
 * Acceso a datos de Inscripciones (migracion 0014).
 *
 * Mientras una inscripcion esta pendiente, todo vive en `inscripcion` e
 * `inscripcion_nino`: ningun otro modulo la ve. Usuario, nino y disciplinas
 * nacen al aprobar (decision del cliente, 2026-10-02).
 */

// ---------------------------------------------------------------------------
// Documentos legales

export interface DocumentoLegal {
  doc_id: number;
  doc_tipo: TipoDocumento;
  doc_version: number;
  doc_titulo: string;
  doc_contenido: string;
  doc_fecha: string;
  /** null = borrador: se edita y se borra. Con fecha = publicado, intocable. */
  doc_publicado: string | null;
  /**
   * Ficha y contrato: el colegio al que pertenecen. Sin colegio (null), los
   * generales y el texto base de la ficha y el contrato (0036).
   */
  col_id: number | null;
}

const COLUMNAS_DOC =
  'doc_id, doc_tipo, doc_version, doc_titulo, doc_contenido, doc_fecha, doc_publicado, col_id';

/**
 * Sin colegio: la publicada más alta de cada tipo. Los generales, y la ficha
 * y el contrato que sirven de texto base a los colegios. Puede faltar alguno.
 */
export async function documentosVigentes(): Promise<DocumentoLegal[]> {
  const { rows } = await getPool().query<DocumentoLegal>(
    `SELECT DISTINCT ON (doc_tipo) ${COLUMNAS_DOC}
       FROM public.documento_legal
      WHERE doc_publicado IS NOT NULL AND col_id IS NULL
      ORDER BY doc_tipo, doc_version DESC`,
  );
  return rows;
}

/** La ficha y el contrato vigentes de cada colegio: su última versión publicada. */
export async function propiosVigentes(): Promise<DocumentoLegal[]> {
  const { rows } = await getPool().query<DocumentoLegal>(
    `SELECT DISTINCT ON (col_id, doc_tipo) ${COLUMNAS_DOC}
       FROM public.documento_legal
      WHERE doc_publicado IS NOT NULL AND col_id IS NOT NULL
      ORDER BY col_id, doc_tipo, doc_version DESC`,
  );
  return rows;
}

/** El borrador de cada tipo y colegio, si lo hay (como mucho uno: índice de 0035). */
export async function borradores(): Promise<DocumentoLegal[]> {
  const { rows } = await getPool().query<DocumentoLegal>(
    `SELECT ${COLUMNAS_DOC} FROM public.documento_legal
      WHERE doc_publicado IS NULL ORDER BY doc_tipo`,
  );
  return rows;
}

export interface VersionDocumento {
  doc_id: number;
  doc_tipo: TipoDocumento;
  doc_version: number;
  doc_titulo: string;
  doc_fecha: string;
  doc_publicado: string | null;
  col_id: number | null;
  aceptaciones: number;
}

export async function historialDocumentos(): Promise<VersionDocumento[]> {
  const { rows } = await getPool().query<VersionDocumento>(
    `SELECT d.doc_id, d.doc_tipo, d.doc_version, d.doc_titulo, d.doc_fecha, d.doc_publicado,
            d.col_id,
            (SELECT count(DISTINCT a.ins_id) FROM public.inscripcion_aceptacion a
              WHERE a.doc_id = d.doc_id)::int AS aceptaciones
       FROM public.documento_legal d
      WHERE d.doc_publicado IS NOT NULL
      ORDER BY d.doc_tipo, d.col_id NULLS FIRST, d.doc_version DESC`,
  );
  return rows;
}

export async function obtenerDocumento(
  docId: number,
  client?: PoolClient,
): Promise<DocumentoLegal | null> {
  const { rows } = await (client ?? getPool()).query<DocumentoLegal>(
    `SELECT ${COLUMNAS_DOC} FROM public.documento_legal WHERE doc_id = $1`,
    [docId],
  );
  return rows[0] ?? null;
}

/**
 * Guarda el borrador de un tipo (un general si `colId` es null, o la ficha
 * o el contrato de ese colegio): lo actualiza si ya hay uno, o crea la versión siguiente de ese
 * tipo y colegio. El número se calcula dentro del INSERT; si dos lo crean a
 * la vez, el índice de un-borrador-por-tipo-y-colegio hace fallar al segundo.
 */
export async function guardarBorrador(
  client: PoolClient,
  tipo: TipoDocumento,
  colId: number | null,
  titulo: string,
  contenido: string,
): Promise<DocumentoLegal> {
  const { rows: actualizado } = await client.query<DocumentoLegal>(
    `UPDATE public.documento_legal
        SET doc_titulo = $2, doc_contenido = $3, doc_fecha = now()
      WHERE doc_tipo = $1 AND col_id IS NOT DISTINCT FROM $4::int AND doc_publicado IS NULL
      RETURNING ${COLUMNAS_DOC}`,
    [tipo, titulo, contenido, colId],
  );
  if (actualizado[0]) return actualizado[0];

  const { rows } = await client.query<DocumentoLegal>(
    `INSERT INTO public.documento_legal (doc_tipo, col_id, doc_version, doc_titulo, doc_contenido)
     SELECT $1, $4::int, COALESCE(max(doc_version), 0) + 1, $2, $3
       FROM public.documento_legal WHERE doc_tipo = $1 AND col_id IS NOT DISTINCT FROM $4::int
     RETURNING ${COLUMNAS_DOC}`,
    [tipo, titulo, contenido, colId],
  );
  return rows[0]!;
}

/** Publica un borrador. Devuelve null si no era un borrador. */
export async function publicarBorrador(
  client: PoolClient,
  docId: number,
): Promise<DocumentoLegal | null> {
  const { rows } = await client.query<DocumentoLegal>(
    `UPDATE public.documento_legal SET doc_publicado = now()
      WHERE doc_id = $1 AND doc_publicado IS NULL
      RETURNING ${COLUMNAS_DOC}`,
    [docId],
  );
  return rows[0] ?? null;
}

export async function borrarBorrador(client: PoolClient, docId: number): Promise<boolean> {
  const { rowCount } = await client.query(
    'DELETE FROM public.documento_legal WHERE doc_id = $1 AND doc_publicado IS NULL',
    [docId],
  );
  return (rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Precios por colegio (0015)

export interface PrecioListado {
  col_id: number;
  col_nombre: string;
  disciplinas_activas: number;
  precio: number | null;
  descuento_hermano: number | null;
  sede: string | null;
  sede_corta: string | null;
  institucion: string | null;
  minimo_alumnos: number | null;
  /** Interruptor del colegio (0018); null si todavía no tiene valores. */
  abierta: boolean | null;
  fecha_modificacion: string | null;
}

/** Lo que la ficha y el contrato dicen del colegio (0016). */
export interface ColegioDocumento {
  sede: string;
  sede_corta: string;
  institucion: string;
  minimo_alumnos: number;
  tarifa: number;
  descuento_hermano: number;
}

/** numeric llega de pg como texto; aqui se convierte una sola vez. */
const aNumero = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export async function listarPrecios(): Promise<PrecioListado[]> {
  const { rows } = await getPool().query<PrecioListado>(
    `SELECT c.col_id, c.col_nombre,
            (SELECT count(*) FROM public.colegio_actividad_horario d
              WHERE d.col_id = c.col_id AND d.est_id = $1)::int AS disciplinas_activas,
            p.colpre_precio_disciplina      AS precio,
            p.colpre_descuento_hermano      AS descuento_hermano,
            p.colpre_sede                   AS sede,
            p.colpre_sede_corta             AS sede_corta,
            p.colpre_institucion            AS institucion,
            p.colpre_minimo_alumnos         AS minimo_alumnos,
            p.colpre_inscripciones_abiertas AS abierta,
            p.colpre_fecha_modificacion     AS fecha_modificacion
       FROM public.colegio c
       LEFT JOIN public.colegio_precio p ON p.col_id = c.col_id
      ORDER BY c.col_nombre`,
    [ESTADO.ACTIVO],
  );
  return rows.map((r) => ({
    ...r,
    precio: aNumero(r.precio),
    descuento_hermano: aNumero(r.descuento_hermano),
  }));
}

export type PrecioConDocumento = PrecioColegio & { documento: ColegioDocumento };

export async function preciosDe(
  colIds: number[],
  client?: PoolClient,
): Promise<Map<number, PrecioConDocumento>> {
  const mapa = new Map<number, PrecioConDocumento>();
  if (colIds.length === 0) return mapa;
  const { rows } = await (client ?? getPool()).query<{
    col_id: number;
    precio: string;
    descuento: string;
    sede: string;
    sede_corta: string;
    institucion: string;
    minimo_alumnos: number;
  }>(
    `SELECT col_id, colpre_precio_disciplina AS precio, colpre_descuento_hermano AS descuento,
            colpre_sede AS sede, colpre_sede_corta AS sede_corta,
            colpre_institucion AS institucion, colpre_minimo_alumnos AS minimo_alumnos
       FROM public.colegio_precio WHERE col_id = ANY($1::int[])`,
    [colIds],
  );
  for (const r of rows) {
    const precio = Number(r.precio);
    const descuentoHermano = Number(r.descuento);
    mapa.set(r.col_id, {
      precio,
      descuentoHermano,
      documento: {
        sede: r.sede,
        sede_corta: r.sede_corta,
        institucion: r.institucion,
        minimo_alumnos: r.minimo_alumnos,
        tarifa: precio,
        descuento_hermano: descuentoHermano,
      },
    });
  }
  return mapa;
}

export async function existeColegio(colId: number): Promise<boolean> {
  const { rows } = await getPool().query('SELECT 1 FROM public.colegio WHERE col_id = $1', [colId]);
  return rows.length > 0;
}

export async function guardarPrecio(
  client: PoolClient,
  colId: number,
  datos: PrecioColegio & Omit<ColegioDocumento, 'tarifa' | 'descuento_hermano'>,
): Promise<void> {
  await client.query(
    `INSERT INTO public.colegio_precio
         (col_id, colpre_precio_disciplina, colpre_descuento_hermano, colpre_sede,
          colpre_sede_corta, colpre_institucion, colpre_minimo_alumnos)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (col_id) DO UPDATE
        SET colpre_precio_disciplina      = EXCLUDED.colpre_precio_disciplina,
            colpre_descuento_hermano      = EXCLUDED.colpre_descuento_hermano,
            colpre_sede                   = EXCLUDED.colpre_sede,
            colpre_sede_corta             = EXCLUDED.colpre_sede_corta,
            colpre_institucion            = EXCLUDED.colpre_institucion,
            colpre_minimo_alumnos         = EXCLUDED.colpre_minimo_alumnos,
            colpre_fecha_modificacion     = now()`,
    [
      colId,
      datos.precio,
      datos.descuentoHermano,
      datos.sede,
      datos.sede_corta,
      datos.institucion,
      datos.minimo_alumnos,
    ],
  );
}

// ---------------------------------------------------------------------------
// Configuración: el membrete (0016, una sola fila). El IVA es fijo: IVA_PCT.

export interface ConfigInscripcion {
  /** Interruptor general de las inscripciones (0018). */
  abiertas: boolean;
  /** A dónde se transfiere el pago (0019). Texto libre, con saltos de línea. */
  cuenta_bancaria: string | null;
  /** Tope de disciplinas por alumno en el formulario público (0021). */
  max_disciplinas: number;
  /** Ruta en el bucket; null = el membrete de serie. */
  membrete: string | null;
  fecha_modificacion: string;
}

export async function obtenerConfig(client?: PoolClient): Promise<ConfigInscripcion> {
  const { rows } = await (client ?? getPool()).query<ConfigInscripcion>(
    `SELECT inscfg_abiertas AS abiertas, inscfg_cuenta_bancaria AS cuenta_bancaria,
            inscfg_max_disciplinas AS max_disciplinas,
            inscfg_membrete AS membrete,
            inscfg_fecha_modificacion AS fecha_modificacion
       FROM public.inscripcion_config WHERE inscfg_id = 1`,
  );
  const r = rows[0];
  if (!r) throw new Error('Falta la fila de inscripcion_config (migración 0016)');
  return r;
}

export async function guardarCuentaBancaria(client: PoolClient, texto: string | null): Promise<void> {
  await client.query(
    `UPDATE public.inscripcion_config
        SET inscfg_cuenta_bancaria = $1, inscfg_fecha_modificacion = now()
      WHERE inscfg_id = 1`,
    [texto],
  );
}

export async function guardarMaxDisciplinas(client: PoolClient, maximo: number): Promise<void> {
  await client.query(
    `UPDATE public.inscripcion_config
        SET inscfg_max_disciplinas = $1, inscfg_fecha_modificacion = now()
      WHERE inscfg_id = 1`,
    [maximo],
  );
}

export async function guardarAbiertas(client: PoolClient, abiertas: boolean): Promise<void> {
  await client.query(
    `UPDATE public.inscripcion_config
        SET inscfg_abiertas = $1, inscfg_fecha_modificacion = now()
      WHERE inscfg_id = 1`,
    [abiertas],
  );
}

/** Interruptor de un colegio. false si el colegio todavía no tiene valores. */
export async function guardarAbiertaColegio(
  client: PoolClient,
  colId: number,
  abierta: boolean,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE public.colegio_precio
        SET colpre_inscripciones_abiertas = $2, colpre_fecha_modificacion = now()
      WHERE col_id = $1`,
    [colId, abierta],
  );
  return (rowCount ?? 0) > 0;
}

/** Cambia el membrete y devuelve la ruta anterior, para borrarla. */
export async function guardarMembrete(
  client: PoolClient,
  ruta: string | null,
): Promise<string | null> {
  const { rows } = await client.query<{ anterior: string | null }>(
    'SELECT inscfg_membrete AS anterior FROM public.inscripcion_config WHERE inscfg_id = 1 FOR UPDATE',
  );
  await client.query(
    `UPDATE public.inscripcion_config
        SET inscfg_membrete = $1, inscfg_fecha_modificacion = now()
      WHERE inscfg_id = 1`,
    [ruta],
  );
  return rows[0]?.anterior ?? null;
}

export async function borrarPrecio(client: PoolClient, colId: number): Promise<void> {
  await client.query('DELETE FROM public.colegio_precio WHERE col_id = $1', [colId]);
}

// ---------------------------------------------------------------------------
// Lo que el formulario publico necesita ver

export interface DisciplinaOfertada {
  colacthor_id: number;
  col_id: number;
  actividad: string;
  categoria: string | null;
  /** Sus dias con su hora (Disciplinas v2): una disciplina se paga una vez. */
  horarios: HorarioDisciplina[];
  /** "Lun y Mié 15:00–16:00". */
  horario: string;
  /** Cursos para los que es (0038). Vacío = para todos. */
  grados: number[];
}

export interface ColegioOfertado {
  col_id: number;
  col_nombre: string;
  precio: number;
  descuento_hermano: number;
  sede: string;
  sede_corta: string;
  institucion: string;
  minimo_alumnos: number;
  disciplinas: DisciplinaOfertada[];
}

/**
 * Colegios con precio configurado y al menos una disciplina activa, y esas
 * disciplinas. Es lo unico de la base que ve alguien sin sesion: nombres,
 * horarios y precios. Nada de direcciones, contactos ni entrenadores.
 */
export async function ofertaPublica(): Promise<ColegioOfertado[]> {
  const { rows } = await getPool().query<ColegioOfertado>(
    `SELECT col.col_id, col.col_nombre,
            pre.colpre_precio_disciplina      AS precio,
            pre.colpre_descuento_hermano      AS descuento_hermano,
            pre.colpre_sede                   AS sede,
            pre.colpre_sede_corta             AS sede_corta,
            pre.colpre_institucion            AS institucion,
            pre.colpre_minimo_alumnos         AS minimo_alumnos,
            json_agg(json_build_object(
                'colacthor_id', d.colacthor_id,
                'col_id',       d.col_id,
                'actividad',    act.act_nombre,
                'categoria',    cat.cat_nombre,
                'horarios',     ${horariosJson('d')},
                'horario',      ${horarioTexto('d')},
                'grados',       COALESCE((SELECT json_agg(dg.catninograd_id ORDER BY dg.catninograd_id)
                            FROM public.disciplina_grado dg
                           WHERE dg.colacthor_id = d.colacthor_id), '[]'::json)
            ) ORDER BY act.act_nombre, ${primerHorario('d')}) AS disciplinas
       FROM public.colegio_actividad_horario d
       JOIN public.colegio   col ON col.col_id = d.col_id
       JOIN public.colegio_precio pre ON pre.col_id = d.col_id
       JOIN public.actividad act ON act.act_id = d.act_id
       LEFT JOIN public.categoria cat ON cat.cat_id = act.cat_id
      WHERE d.est_id = $1
        AND pre.colpre_inscripciones_abiertas
      GROUP BY col.col_id, col.col_nombre, pre.colpre_precio_disciplina,
               pre.colpre_descuento_hermano, pre.colpre_sede, pre.colpre_sede_corta,
               pre.colpre_institucion, pre.colpre_minimo_alumnos
      ORDER BY col.col_nombre`,
    [ESTADO.ACTIVO],
  );
  return rows.map((r) => ({
    ...r,
    precio: Number(r.precio),
    descuento_hermano: Number(r.descuento_hermano),
  }));
}

export interface GradoOfertado {
  catninograd_id: number;
  catninograd_nombre: string;
}

export async function grados(): Promise<GradoOfertado[]> {
  const { rows } = await getPool().query<GradoOfertado>(
    'SELECT catninograd_id, catninograd_nombre FROM public.categoria_nino_grado ORDER BY catninograd_id',
  );
  return rows;
}

/** Disciplinas por id, con lo necesario para validarlas y escribirlas en el contrato. */
export async function disciplinasPorId(
  ids: number[],
  client?: PoolClient,
): Promise<Array<DisciplinaOfertada & { est_id: number; col_nombre: string }>> {
  if (ids.length === 0) return [];
  const { rows } = await (client ?? getPool()).query<
    DisciplinaOfertada & { est_id: number; col_nombre: string }
  >(
    `SELECT d.colacthor_id, d.col_id, d.est_id, col.col_nombre,
            act.act_nombre AS actividad, cat.cat_nombre AS categoria,
            ${horariosJson('d')} AS horarios,
            ${horarioTexto('d')} AS horario,
            COALESCE((SELECT json_agg(dg.catninograd_id ORDER BY dg.catninograd_id)
                            FROM public.disciplina_grado dg
                           WHERE dg.colacthor_id = d.colacthor_id), '[]'::json) AS grados
       FROM public.colegio_actividad_horario d
       JOIN public.colegio   col ON col.col_id = d.col_id
       JOIN public.actividad act ON act.act_id = d.act_id
       LEFT JOIN public.categoria cat ON cat.cat_id = act.cat_id
      WHERE d.colacthor_id = ANY($1::int[])`,
    [ids],
  );
  return rows;
}

// ---------------------------------------------------------------------------
// Escritura del envio

export async function insertarInscripcion(
  client: PoolClient,
  datos: {
    representante: RepresentanteFormulario;
    comprobante: string;
    total: number;
    ip: string | null;
    navegador: string | null;
    fecha: Date;
    /** La cuenta que ya tenía (sesión iniciada o dada de baja por cédula); null si es nuevo. */
    usuId: number | null;
    /** El mes que paga ('YYYY-MM-01'): el alumno empieza ese mes. */
    mesInicio: string;
  },
): Promise<number> {
  const { rows } = await client.query<{ ins_id: number }>(
    `INSERT INTO public.inscripcion
         (ins_representante, ins_comprobante, ins_ip, ins_navegador, ins_total, ins_fecha, usu_id, ins_mes_inicio)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date)
     RETURNING ins_id`,
    [
      JSON.stringify(datos.representante),
      datos.comprobante,
      datos.ip,
      datos.navegador,
      datos.total,
      datos.fecha,
      datos.usuId,
      datos.mesInicio,
    ],
  );
  return rows[0]!.ins_id;
}

/**
 * Lo que se guarda de cada alumno: lo que escribió el representante y una
 * foto de lo que el sistema puso en sus documentos (datos del colegio,
 * curso, disciplinas y horarios). Con eso el paquete se vuelve a generar
 * idéntico al aprobar, aunque luego cambien los precios o las disciplinas.
 */
export type NinoGuardado = Omit<NinoFormulario, 'disciplinas' | 'nino_id' | 'paralelo'> & {
  /** Desde 0048; las guardadas antes no lo traen (undefined) o llegó sin él (null). */
  paralelo?: string | null;
  documento: {
    colegio: ColegioDocumento;
    curso: string | null;
    actividades: string[];
    horarios: string[];
  };
};

export async function insertarNinoDeInscripcion(
  client: PoolClient,
  datos: {
    insId: number;
    orden: number;
    nino: NinoGuardado;
    disciplinas: number[];
    pdf: string;
    sha256: string;
    cobro: CobroAlumno;
    /** El alumno que ya existía, si se le añaden disciplinas; null si es nuevo. */
    ninoId: number | null;
  },
): Promise<number> {
  const { rows } = await client.query<{ insnino_id: number }>(
    `INSERT INTO public.inscripcion_nino
         (ins_id, insnino_orden, insnino_datos, insnino_disciplinas,
          insnino_pdf, insnino_pdf_sha256, insnino_pdf_enviado_sha256, insnino_precio, nino_id)
     VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8)
     RETURNING insnino_id`,
    [
      datos.insId,
      datos.orden,
      JSON.stringify(datos.nino),
      datos.disciplinas,
      datos.pdf,
      datos.sha256,
      JSON.stringify(datos.cobro),
      datos.ninoId,
    ],
  );
  return rows[0]!.insnino_id;
}

export async function insertarAceptacion(
  client: PoolClient,
  datos: {
    insId: number;
    insninoId: number;
    docId: number;
    sha256: string;
    opciones: Record<string, unknown>;
    fecha: Date;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO public.inscripcion_aceptacion
         (ins_id, insnino_id, doc_id, acep_texto_sha256, acep_opciones, acep_fecha)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      datos.insId,
      datos.insninoId,
      datos.docId,
      datos.sha256,
      JSON.stringify(datos.opciones),
      datos.fecha,
    ],
  );
}

export interface AceptacionGuardada {
  insnino_id: number;
  doc_id: number;
  doc_tipo: TipoDocumento;
  doc_version: number;
  doc_titulo: string;
  doc_contenido: string;
  acep_texto_sha256: string;
  acep_opciones: Record<string, unknown>;
  acep_fecha: string;
}

export async function aceptacionesDe(
  insId: number,
  client?: PoolClient,
): Promise<AceptacionGuardada[]> {
  const { rows } = await (client ?? getPool()).query<AceptacionGuardada>(
    `SELECT a.insnino_id, a.doc_id, d.doc_tipo, d.doc_version, d.doc_titulo, d.doc_contenido,
            a.acep_texto_sha256, a.acep_opciones, a.acep_fecha
       FROM public.inscripcion_aceptacion a
       JOIN public.documento_legal d ON d.doc_id = a.doc_id
      WHERE a.ins_id = $1
      ORDER BY a.insnino_id, a.acep_id`,
    [insId],
  );
  return rows;
}

// ---------------------------------------------------------------------------
// Lectura del modulo interno

export interface InscripcionListada {
  ins_id: number;
  ins_estado: 'pendiente' | 'aprobada';
  ins_fecha: string;
  representante_nombre: string;
  representante_correo: string;
  representante_cedula: string;
  representante_telefono: string;
  ninos: string[];
  /** Los colegios de sus alumnos, sin repetir. */
  colegios: string[];
  total: number | null;
  /** Ya hay un usuario con ese correo o con esa cedula. */
  usuario_existente: boolean;
  /** Algún alumno trae observaciones extra (borde amarillo en la lista). */
  con_observacion: boolean;
}

const F_LISTA = `
    ($1::text IS NULL OR i.ins_estado = $1)
    AND ($2::text IS NULL
         OR ${contieneSinTildes("i.ins_representante->>'nombre'", '$2')}
         OR ${contieneSinTildes("i.ins_representante->>'correo'", '$2')}
         OR ${contieneSinTildes("i.ins_representante->>'cedula'", '$2')}
         OR EXISTS (SELECT 1 FROM public.inscripcion_nino n
                     WHERE n.ins_id = i.ins_id
                       AND ${contieneSinTildes("n.insnino_datos->>'nombre'", '$2')}))
    AND ($5::int IS NULL
         OR EXISTS (SELECT 1 FROM public.inscripcion_nino n
                     WHERE n.ins_id = i.ins_id
                       AND (n.insnino_datos->>'col_id')::int = $5))
`;

/** Coincidencia con un usuario ya existente, por correo o por cedula. */
const USUARIO_EXISTENTE = `
    EXISTS (SELECT 1 FROM public.usuario u
             WHERE lower(trim(u.usu_correo)) = lower(trim(i.ins_representante->>'correo'))
                OR upper(trim(u.usu_cedula)) = upper(trim(i.ins_representante->>'cedula')))
`;

/**
 * `usuId`: solo las de ese representante (quien no es Propietario ni Admin
 * solo ve las suyas). null = todas.
 */
export async function listar(
  query: ListarInscripcionesQuery,
  usuId: number | null,
): Promise<{ items: InscripcionListada[]; total: number }> {
  const buscar = query.buscar && query.buscar.length > 0 ? query.buscar : null;
  const { rows } = await getPool().query<
    Omit<InscripcionListada, 'total'> & { total_cobro: number | null; total: string }
  >(
    `SELECT i.ins_id, i.ins_estado, i.ins_fecha,
            i.ins_representante->>'nombre'   AS representante_nombre,
            i.ins_representante->>'correo'   AS representante_correo,
            i.ins_representante->>'cedula'   AS representante_cedula,
            i.ins_representante->>'telefono' AS representante_telefono,
            COALESCE((SELECT json_agg(n.insnino_datos->>'nombre' ORDER BY n.insnino_orden)
                        FROM public.inscripcion_nino n WHERE n.ins_id = i.ins_id), '[]'::json) AS ninos,
            COALESCE((SELECT json_agg(DISTINCT c.col_nombre)
                        FROM public.inscripcion_nino n
                        JOIN public.colegio c ON c.col_id = (n.insnino_datos->>'col_id')::int
                       WHERE n.ins_id = i.ins_id), '[]'::json) AS colegios,
            i.ins_total::float8 AS total_cobro,
            (i.ins_estado = 'pendiente' AND ${USUARIO_EXISTENTE}) AS usuario_existente,
            EXISTS (SELECT 1 FROM public.inscripcion_nino n
                     WHERE n.ins_id = i.ins_id
                       AND COALESCE(n.insnino_datos->>'observacion_extra', '') <> '') AS con_observacion,
            count(*) OVER() AS total
       FROM public.inscripcion i
      WHERE ${F_LISTA}
        AND ($6::int IS NULL OR i.usu_id = $6)
      ORDER BY (i.ins_estado = 'pendiente') DESC, i.ins_fecha DESC, i.ins_id DESC
      LIMIT $3 OFFSET $4`,
    [query.estado ?? null, buscar, query.limit, offsetDe(query), query.colegio ?? null, usuId],
  );
  const total = rows.length > 0 ? Number(rows[0]?.total ?? 0) : 0;
  return {
    items: rows.map(({ total: _t, total_cobro, ...resto }) => ({ ...resto, total: total_cobro })),
    total,
  };
}

/**
 * Alumnos nuevos (vista del coordinador, 2026-11-18): una fila por alumno de
 * las inscripciones aprobadas que traen alguna disciplina de `disciplinas`
 * (null = todas). Solo se listan esas disciplinas: lo de otros colegios no se
 * enseña. Sin montos.
 */
export interface AlumnoNuevo {
  insnino_id: number;
  ins_id: number;
  alumno: string;
  /** Trae observaciones extra (borde ámbar, como en la lista del Propietario). */
  con_observacion: boolean;
  curso: string | null;
  colegio: string | null;
  disciplinas: string[];
  representante: string;
  telefono: string | null;
  fecha_aprobacion: string | null;
  /** El alumno sigue activo en la plataforma. */
  activo: boolean;
}

export async function listarNuevos(
  query: ListarNuevosQuery,
  disciplinas: number[] | null,
): Promise<{ items: AlumnoNuevo[]; total: number }> {
  const buscar = query.buscar && query.buscar.length > 0 ? query.buscar : null;
  const { rows } = await getPool().query<AlumnoNuevo & { total: string }>(
    `SELECT n.insnino_id,
            i.ins_id,
            n.insnino_datos->>'nombre'                 AS alumno,
            btrim(COALESCE(n.insnino_datos->>'observacion_extra', '')) <> '' AS con_observacion,
            ${cursoConParaleloSql("n.insnino_datos->'documento'->>'curso'", "n.insnino_datos->>'paralelo'")} AS curso,
            d.colegio,
            d.disciplinas,
            COALESCE(i.ins_representante->>'nombre', '') AS representante,
            i.ins_representante->>'telefono'           AS telefono,
            i.ins_fecha_aprobacion                     AS fecha_aprobacion,
            COALESCE(ni.est_id = ${ESTADO.ACTIVO}, false) AS activo,
            count(*) OVER() AS total
       FROM public.inscripcion_nino n
       JOIN public.inscripcion i ON i.ins_id = n.ins_id
       LEFT JOIN public.nino ni ON ni.nino_id = n.nino_id
       CROSS JOIN LATERAL (
         SELECT min(c.col_nombre) AS colegio,
                min(c.col_id)     AS col_id,
                array_agg(act.act_nombre || COALESCE(' · ' || ${horarioTexto('cah')}, '')
                          ORDER BY act.act_nombre) AS disciplinas
           FROM unnest(n.insnino_disciplinas) AS cid
           JOIN public.colegio_actividad_horario cah ON cah.colacthor_id = cid
           JOIN public.colegio   c   ON c.col_id = cah.col_id
           JOIN public.actividad act ON act.act_id = cah.act_id
          WHERE $1::int[] IS NULL OR cah.colacthor_id = ANY($1::int[])
       ) d
      WHERE i.ins_estado = 'aprobada'
        AND d.disciplinas IS NOT NULL
        AND ($3::int IS NULL OR d.col_id = $3)
        AND ($6::int IS NULL OR $6 = ANY(n.insnino_disciplinas))
        AND ($2::text IS NULL
             OR ${contieneSinTildes("COALESCE(n.insnino_datos->>'nombre', '')", '$2')}
             OR ${contieneSinTildes("COALESCE(i.ins_representante->>'nombre', '')", '$2')})
      ORDER BY i.ins_fecha_aprobacion DESC NULLS LAST, i.ins_id DESC, n.insnino_orden
      LIMIT $4 OFFSET $5`,
    [disciplinas, buscar, query.colegio ?? null, query.limit, offsetDe(query), query.disciplina ?? null],
  );
  const total = rows.length > 0 ? Number(rows[0]?.total ?? 0) : 0;
  return { items: rows.map(({ total: _t, ...resto }) => resto), total };
}

/**
 * El aviso del menú (2026-10-07): cuántas pendientes y si el interruptor
 * general está encendido. Una sola consulta, sin listas: se pide cada minuto.
 */
export interface AvisoDelMenu {
  /** Inscripciones por revisar. */
  pendientes: number;
  /** Pagos de mensualidad por revisar (0041). */
  mensualidades: number;
  abiertas: boolean;
}

export async function avisoDelMenu(): Promise<AvisoDelMenu> {
  const { rows } = await getPool().query<AvisoDelMenu>(
    `SELECT (SELECT count(*) FROM public.inscripcion WHERE ins_estado = 'pendiente')::int AS pendientes,
            (SELECT count(*) FROM public.mensualidad_pago WHERE menpag_estado = 'pendiente')::int AS mensualidades,
            COALESCE((SELECT inscfg_abiertas FROM public.inscripcion_config WHERE inscfg_id = 1), false) AS abiertas`,
  );
  return rows[0] ?? { pendientes: 0, mensualidades: 0, abiertas: false };
}

export async function contarPorEstado(
  usuId: number | null,
): Promise<{ pendientes: number; aprobadas: number }> {
  const { rows } = await getPool().query<{ pendientes: number; aprobadas: number }>(
    `SELECT count(*) FILTER (WHERE ins_estado = 'pendiente')::int AS pendientes,
            count(*) FILTER (WHERE ins_estado = 'aprobada')::int  AS aprobadas
       FROM public.inscripcion
      WHERE ($1::int IS NULL OR usu_id = $1)`,
    [usuId],
  );
  return rows[0] ?? { pendientes: 0, aprobadas: 0 };
}

export interface InscripcionFila {
  ins_id: number;
  ins_estado: 'pendiente' | 'aprobada';
  ins_fecha: string;
  ins_representante: RepresentanteFormulario;
  ins_comprobante: string;
  ins_ip: string | null;
  ins_navegador: string | null;
  usu_id: number | null;
  ins_aprobada_por: number | null;
  aprobada_por_nombre: string | null;
  ins_fecha_aprobacion: string | null;
  ins_total: number | null;
  /** El mes que paga ('YYYY-MM-01', 0044). */
  ins_mes_inicio: string;
}

export interface NinoDeInscripcion {
  insnino_id: number;
  insnino_orden: number;
  insnino_datos: NinoGuardado;
  insnino_disciplinas: number[];
  /** El PDF del alumno: el enviado; al aprobar, el aprobado lo sustituye (0020). */
  insnino_pdf: string;
  insnino_pdf_sha256: string;
  /** Huella del PDF que se descargó el representante al enviar. */
  insnino_pdf_enviado_sha256: string;
  insnino_precio: CobroAlumno | null;
  nino_id: number | null;
}

export async function obtener(
  insId: number,
  client?: PoolClient,
  bloquear = false,
): Promise<InscripcionFila | null> {
  const { rows } = await (client ?? getPool()).query<InscripcionFila>(
    `SELECT i.ins_id, i.ins_estado, i.ins_fecha, i.ins_representante, i.ins_comprobante,
            i.ins_ip, i.ins_navegador, i.usu_id, i.ins_aprobada_por,
            ap.usu_nombre AS aprobada_por_nombre, i.ins_fecha_aprobacion,
            i.ins_total::float8 AS ins_total,
            to_char(i.ins_mes_inicio, 'YYYY-MM-DD') AS ins_mes_inicio
       FROM public.inscripcion i
       LEFT JOIN public.usuario ap ON ap.usu_id = i.ins_aprobada_por
      WHERE i.ins_id = $1
      ${bloquear ? 'FOR UPDATE OF i' : ''}`,
    [insId],
  );
  return rows[0] ?? null;
}

/** La inscripción de un alumno inscrito (ficha del coordinador). */
export async function inscripcionDeNino(insninoId: number): Promise<number | null> {
  const { rows } = await getPool().query<{ ins_id: number }>(
    'SELECT ins_id FROM public.inscripcion_nino WHERE insnino_id = $1',
    [insninoId],
  );
  return rows[0]?.ins_id ?? null;
}

export async function ninosDe(insId: number, client?: PoolClient): Promise<NinoDeInscripcion[]> {
  const { rows } = await (client ?? getPool()).query<NinoDeInscripcion>(
    `SELECT insnino_id, insnino_orden, insnino_datos, insnino_disciplinas,
            insnino_pdf, insnino_pdf_sha256, insnino_pdf_enviado_sha256,
            insnino_precio, nino_id
       FROM public.inscripcion_nino
      WHERE ins_id = $1
      ORDER BY insnino_orden`,
    [insId],
  );
  return rows;
}

export interface UsuarioCoincidente {
  usu_id: number;
  usu_nombre: string;
  usu_correo: string;
  usu_cedula: string | null;
  est_id: number;
  es_representante: boolean;
  /** Por que coincide: el correo, la cedula o las dos cosas. */
  por_correo: boolean;
  por_cedula: boolean;
}

export async function usuariosCoincidentes(
  correo: string,
  cedula: string,
  client?: PoolClient,
): Promise<UsuarioCoincidente[]> {
  const { rows } = await (client ?? getPool()).query<UsuarioCoincidente>(
    `SELECT u.usu_id, u.usu_nombre, u.usu_correo, u.usu_cedula, u.est_id,
            EXISTS (SELECT 1 FROM public.usuario_rol ur
                     WHERE ur.usu_id = u.usu_id AND ur.rol_id = $3) AS es_representante,
            lower(trim(u.usu_correo)) = lower(trim($1)) AS por_correo,
            COALESCE(upper(trim(u.usu_cedula)) = upper(trim($2)), false) AS por_cedula
       FROM public.usuario u
      WHERE lower(trim(u.usu_correo)) = lower(trim($1))
         OR upper(trim(u.usu_cedula)) = upper(trim($2))
      ORDER BY u.usu_id`,
    [correo, cedula, ROL.REPRESENTANTE],
  );
  return rows;
}

// ---------------------------------------------------------------------------
// Aprobar y rechazar

export async function marcarAprobada(
  client: PoolClient,
  insId: number,
  usuId: number,
  aprobadaPor: number,
  fecha: Date,
): Promise<void> {
  await client.query(
    `UPDATE public.inscripcion
        SET ins_estado = 'aprobada', usu_id = $2, ins_aprobada_por = $3,
            ins_fecha_aprobacion = $4
      WHERE ins_id = $1`,
    [insId, usuId, aprobadaPor, fecha],
  );
}

export async function fijarNino(
  client: PoolClient,
  insninoId: number,
  ninoId: number,
  pdfAprobado: { ruta: string; sha256: string },
): Promise<void> {
  await client.query(
    `UPDATE public.inscripcion_nino
        SET nino_id = $2, insnino_pdf = $3, insnino_pdf_sha256 = $4
      WHERE insnino_id = $1`,
    [insninoId, ninoId, pdfAprobado.ruta, pdfAprobado.sha256],
  );
}

/** La autorización de la ficha de salud: lo único de las fichas que el alta de Estudiantes no lleva. */
export async function marcarSaludAutorizada(
  client: PoolClient,
  ninoId: number,
  autoriza: boolean,
): Promise<void> {
  await client.query('UPDATE public.nino SET nino_salud_autorizada = $2 WHERE nino_id = $1', [
    ninoId,
    autoriza,
  ]);
}

/** Datos de factura del representante. Pisan los anteriores: son los últimos que dio. */
export async function guardarFactura(
  client: PoolClient,
  padreId: number,
  f: RepresentanteFormulario['factura'],
): Promise<void> {
  await client.query(
    `UPDATE public.padre
        SET padre_factura_nombre = $2, padre_factura_identificacion = $3,
            padre_factura_correo = $4, padre_factura_direccion = $5,
            padre_fecha_modificacion = now()
      WHERE padre_id = $1`,
    [padreId, f.nombre, f.identificacion, f.correo, f.direccion],
  );
}

/** Alta en una disciplina, marcada con la inscripcion de la que viene. */
export async function inscribirEnDisciplina(
  client: PoolClient,
  ninoId: number,
  colacthorId: number,
  insninoId: number,
): Promise<void> {
  await client.query(
    `INSERT INTO public.nino_asignacion (nino_id, colacthor_id, est_id, insnino_id)
     VALUES ($1, $2, $3, $4)`,
    [ninoId, colacthorId, ESTADO.ACTIVO, insninoId],
  );
}

export async function atarConParentesco(
  client: PoolClient,
  ninoId: number,
  padreId: number,
  parentesco: string,
): Promise<void> {
  await client.query(
    `INSERT INTO public.nino_padre (nino_id, padre_id, ninopadre_parentesco)
     VALUES ($1, $2, $3)
     ON CONFLICT (nino_id, padre_id) DO UPDATE SET ninopadre_parentesco = EXCLUDED.ninopadre_parentesco`,
    [ninoId, padreId, parentesco],
  );
}

export async function padreIdDe(client: PoolClient, usuId: number): Promise<number> {
  const { rows } = await client.query<{ padre_id: number }>(
    'SELECT padre_id FROM public.padre WHERE usu_id = $1',
    [usuId],
  );
  return rows[0]!.padre_id;
}

export async function agregarRolRepresentante(client: PoolClient, usuId: number): Promise<void> {
  await client.query(
    `INSERT INTO public.usuario_rol (usu_id, rol_id) VALUES ($1, $2)
     ON CONFLICT (usu_id, rol_id) DO NOTHING`,
    [usuId, ROL.REPRESENTANTE],
  );
}

/** Pone la cedula solo si el usuario no tenia; nunca pisa una que ya existe. */
export async function completarCedula(client: PoolClient, usuId: number, cedula: string): Promise<void> {
  await client.query(
    'UPDATE public.usuario SET usu_cedula = $2 WHERE usu_id = $1 AND usu_cedula IS NULL',
    [usuId, cedula],
  );
}

/** Cambia la cedula aunque ya tuviera una (cuenta dada de baja que vuelve). */
export async function fijarCedula(client: PoolClient, usuId: number, cedula: string): Promise<void> {
  await client.query('UPDATE public.usuario SET usu_cedula = $2 WHERE usu_id = $1', [usuId, cedula]);
}

/** Borra la inscripcion y, en cascada, sus ninos. Devuelve las rutas a limpiar. */
export async function borrar(client: PoolClient, insId: number): Promise<string[]> {
  const { rows } = await client.query<{ ruta: string }>(
    `SELECT ins_comprobante AS ruta FROM public.inscripcion WHERE ins_id = $1
     UNION ALL
     SELECT insnino_pdf FROM public.inscripcion_nino WHERE ins_id = $1`,
    [insId],
  );
  await client.query('DELETE FROM public.inscripcion WHERE ins_id = $1', [insId]);
  return rows.map((r) => r.ruta);
}

export interface DocumentoDeRepresentante {
  ins_id: number;
  ins_fecha: string;
  ins_estado: 'pendiente' | 'aprobada';
  alumno: string;
  colegio: string | null;
  insnino_pdf: string;
}

/** Los PDF de las inscripciones aprobadas de un representante. */
export async function documentosDeRepresentante(usuId: number): Promise<DocumentoDeRepresentante[]> {
  const { rows } = await getPool().query<DocumentoDeRepresentante>(
    `SELECT i.ins_id, i.ins_fecha, i.ins_estado,
            n.insnino_datos->>'nombre' AS alumno,
            c.col_nombre AS colegio,
            n.insnino_pdf
       FROM public.inscripcion i
       JOIN public.inscripcion_nino n ON n.ins_id = i.ins_id
       LEFT JOIN public.colegio c ON c.col_id = (n.insnino_datos->>'col_id')::int
      WHERE i.usu_id = $1
      ORDER BY i.ins_fecha DESC, n.insnino_orden`,
    [usuId],
  );
  return rows;
}

export async function nombresDeGrados(ids: number[]): Promise<Map<number, string>> {
  const mapa = new Map<number, string>();
  if (ids.length === 0) return mapa;
  const { rows } = await getPool().query<GradoOfertado>(
    `SELECT catninograd_id, catninograd_nombre FROM public.categoria_nino_grado
      WHERE catninograd_id = ANY($1::int[])`,
    [ids],
  );
  for (const r of rows) mapa.set(r.catninograd_id, r.catninograd_nombre);
  return mapa;
}

// ---------------------------------------------------------------------------
// Representante que ya tiene cuenta (fase14b-contratos.md §9, 2026-10-06)

export interface CuentaExistente {
  usu_id: number;
  usu_nombre: string;
  usu_correo: string;
  usu_cedula: string | null;
  usu_telefono: string | null;
  est_id: number;
  auth_user_id: string | null;
}

const COLUMNAS_CUENTA = `u.usu_id, u.usu_nombre, u.usu_correo, u.usu_cedula, u.usu_telefono, u.est_id,
                         u.auth_user_id::text AS auth_user_id`;

/** Si hay varias con la misma cédula (no debería), manda la activa. */
export async function cuentaPorCedula(cedula: string, client?: PoolClient): Promise<CuentaExistente | null> {
  const { rows } = await (client ?? getPool()).query<CuentaExistente>(
    `SELECT ${COLUMNAS_CUENTA} FROM public.usuario u
      WHERE upper(trim(u.usu_cedula)) = upper(trim($1))
      ORDER BY (u.est_id = $2) DESC, u.usu_id
      LIMIT 1`,
    [cedula, ESTADO.ACTIVO],
  );
  return rows[0] ?? null;
}

export async function cuentaPorCorreo(correo: string, client?: PoolClient): Promise<CuentaExistente | null> {
  const { rows } = await (client ?? getPool()).query<CuentaExistente>(
    `SELECT ${COLUMNAS_CUENTA} FROM public.usuario u
      WHERE lower(trim(u.usu_correo)) = lower(trim($1))
      LIMIT 1`,
    [correo],
  );
  return rows[0] ?? null;
}

export async function cuentaPorId(usuId: number, client?: PoolClient): Promise<CuentaExistente | null> {
  const { rows } = await (client ?? getPool()).query<CuentaExistente>(
    `SELECT ${COLUMNAS_CUENTA} FROM public.usuario u WHERE u.usu_id = $1`,
    [usuId],
  );
  return rows[0] ?? null;
}

/** Datos de factura guardados del representante, si ya los dio alguna vez. */
export async function facturaDe(usuId: number): Promise<RepresentanteFormulario['factura'] | null> {
  const { rows } = await getPool().query<RepresentanteFormulario['factura']>(
    `SELECT padre_factura_nombre AS nombre, padre_factura_identificacion AS identificacion,
            padre_factura_correo AS correo, padre_factura_direccion AS direccion
       FROM public.padre
      WHERE usu_id = $1 AND padre_factura_nombre IS NOT NULL`,
    [usuId],
  );
  return rows[0] ?? null;
}

export interface DisciplinaActiva {
  colacthor_id: number;
  actividad: string;
  horarios: HorarioDisciplina[];
}

export interface HijoDelRepresentante {
  nino_id: number;
  nombre: string;
  fecha_nacimiento: string | null;
  col_id: number;
  col_nombre: string;
  catninograd_id: number | null;
  /** 0048: null en los anteriores. */
  paralelo: string | null;
  parentesco: string | null;
  modalidad_salida: 'escolar' | 'privado' | null;
  detalle_retiro: string | null;
  salud: string | null;
  imagen: { familias: boolean; redes: boolean; promocional: boolean };
  emergencia: { nombre: string; relacion: string; telefono: string; cedula: string | null } | null;
  retiro: { nombre: string; relacion: string; telefono: string; cedula: string | null } | null;
  /** Disciplinas activas hoy: "ya inscrito", no se cobran y cuentan para el máximo. */
  activas: DisciplinaActiva[];
}

const ACTIVAS_DE = (alias: string) => `COALESCE((
    SELECT json_agg(json_build_object(
               'colacthor_id', d.colacthor_id,
               'actividad', act.act_nombre,
               'horarios', ${horariosJson('d')}) ORDER BY act.act_nombre)
      FROM public.nino_asignacion na
      JOIN public.colegio_actividad_horario d ON d.colacthor_id = na.colacthor_id
      JOIN public.actividad act ON act.act_id = d.act_id
     WHERE na.nino_id = ${alias}.nino_id AND na.est_id = ${ESTADO.ACTIVO}
  ), '[]'::json)`;

const CONTACTO_DE = (alias: string, tipo: 'emergencia' | 'retiro') => `(
    SELECT json_build_object('nombre', c.nincon_nombre, 'relacion', c.nincon_relacion,
                             'telefono', c.nincon_telefono, 'cedula', c.nincon_cedula)
      FROM public.nino_contacto c
     WHERE c.nino_id = ${alias}.nino_id AND c.nincon_tipo = '${tipo}')`;

/**
 * Los hijos activos del representante, con lo necesario para no volver a
 * llenar nada. Datos de menores: solo se piden con su sesión iniciada.
 */
export async function hijosDe(usuId: number, client?: PoolClient): Promise<HijoDelRepresentante[]> {
  const { rows } = await (client ?? getPool()).query<HijoDelRepresentante>(
    `SELECT n.nino_id, n.nino_nombre AS nombre,
            to_char(n.nino_fecha_nacimiento, 'YYYY-MM-DD') AS fecha_nacimiento,
            n.col_id, col.col_nombre, n.catninograd_id, n.nino_paralelo AS paralelo,
            np.ninopadre_parentesco AS parentesco,
            n.nino_modalidad_salida AS modalidad_salida, n.nino_detalle_retiro AS detalle_retiro,
            n.nino_info_salud AS salud,
            json_build_object('familias', COALESCE(n.nino_imagen_familias, false),
                              'redes', COALESCE(n.nino_imagen_redes, false),
                              'promocional', COALESCE(n.nino_imagen_promocional, false)) AS imagen,
            ${CONTACTO_DE('n', 'emergencia')} AS emergencia,
            ${CONTACTO_DE('n', 'retiro')} AS retiro,
            ${ACTIVAS_DE('n')} AS activas
       FROM public.padre p
       JOIN public.nino_padre np ON np.padre_id = p.padre_id
       JOIN public.nino n ON n.nino_id = np.nino_id
       JOIN public.colegio col ON col.col_id = n.col_id
      WHERE p.usu_id = $1 AND n.est_id = $2
      ORDER BY n.nino_nombre`,
    [usuId, ESTADO.ACTIVO],
  );
  return rows;
}

export interface PosibleMismo {
  nino_id: number;
  nino_nombre: string;
  col_nombre: string;
  representantes: string[];
  /** Dado de baja (p. ej. de una inscripción anulada): elegirlo lo reactiva. */
  de_baja: boolean;
  /** Hijo de la cuenta de baja que vuelve: sale elegido por defecto. */
  de_la_cuenta: boolean;
}

/** Espacios repetidos fuera, para comparar nombres escritos por personas distintas. */
const NOMBRE_NORMALIZADO = (expr: string) => sinTildes(`regexp_replace(trim(${expr}), '\\s+', ' ', 'g')`);

/**
 * Las palabras del nombre, sin tildes y ordenadas: "Thomas Santiago Arroyo" y
 * "Santiago Thomas Arroyo" dan lo mismo. Los dos padres escriben el nombre de
 * su hijo a su manera y el orden es lo que más cambia (2026-12-15: así se coló
 * un niño inscrito dos veces, uno por cada representante).
 */
const PALABRAS_DEL_NOMBRE = (expr: string) =>
  `(SELECT array_agg(w ORDER BY w) FROM unnest(string_to_array(${NOMBRE_NORMALIZADO(expr)}, ' ')) AS w WHERE w <> '')`;

/**
 * Alumnos que ya existen con la misma fecha de nacimiento y colegio y además:
 * - las mismas palabras en el nombre (sin tildes, mayúsculas ni orden): puede
 *   ser el mismo niño inscrito por el otro padre; o
 * - hijos de la cuenta dada de baja que vuelve (`cuentaQueVuelve`), aunque el
 *   nombre esté escrito distinto (2026-11-30). Esos salen primero y elegidos.
 * Lo decide el admin al aprobar.
 */
export async function posiblesMismos(
  nombre: string,
  fechaNacimiento: string,
  colId: number,
  cuentaQueVuelve: number | null,
  client?: PoolClient,
): Promise<PosibleMismo[]> {
  const { rows } = await (client ?? getPool()).query<PosibleMismo>(
    `WITH base AS (
     SELECT n.nino_id, n.nino_nombre, col.col_nombre, n.est_id <> ${ESTADO.ACTIVO} AS de_baja,
            ($4::int IS NOT NULL AND EXISTS (
               SELECT 1 FROM public.nino_padre np
                 JOIN public.padre p ON p.padre_id = np.padre_id
                WHERE np.nino_id = n.nino_id AND p.usu_id = $4::int)) AS de_la_cuenta,
            ${PALABRAS_DEL_NOMBRE('n.nino_nombre')} = ${PALABRAS_DEL_NOMBRE('$1::text')} AS mismo_nombre,
            COALESCE((SELECT array_agg(u.usu_nombre ORDER BY u.usu_nombre)
                        FROM public.nino_padre np
                        JOIN public.padre p ON p.padre_id = np.padre_id
                        JOIN public.usuario u ON u.usu_id = p.usu_id
                       WHERE np.nino_id = n.nino_id), '{}') AS representantes
       FROM public.nino n
       JOIN public.colegio col ON col.col_id = n.col_id
      WHERE n.nino_fecha_nacimiento = $2::date
        AND n.col_id = $3)
     SELECT nino_id, nino_nombre, col_nombre, de_baja, de_la_cuenta, representantes
       FROM base
      WHERE mismo_nombre OR de_la_cuenta
      ORDER BY de_la_cuenta DESC, mismo_nombre DESC, nino_id`,
    [nombre, fechaNacimiento, colId, cuentaQueVuelve],
  );
  return rows;
}

/** Si el alumno es hijo de ese representante (para no dejar tocar a un niño ajeno). */
export async function esHijoDe(ninoId: number, usuId: number, client?: PoolClient): Promise<boolean> {
  const { rows } = await (client ?? getPool()).query(
    `SELECT 1 FROM public.nino_padre np
       JOIN public.padre p ON p.padre_id = np.padre_id
      WHERE np.nino_id = $1 AND p.usu_id = $2`,
    [ninoId, usuId],
  );
  return rows.length > 0;
}

/** Disciplinas activas de un alumno (ids), para no volver a inscribirlo en ellas. */
export async function activasDeNino(ninoId: number, client?: PoolClient): Promise<number[]> {
  const { rows } = await (client ?? getPool()).query<{ colacthor_id: number }>(
    'SELECT colacthor_id FROM public.nino_asignacion WHERE nino_id = $1 AND est_id = $2',
    [ninoId, ESTADO.ACTIVO],
  );
  return rows.map((r) => r.colacthor_id);
}

/** Pone los datos que el representante corrigió en el formulario. El correo no: es el de la cuenta. */
export async function actualizarRepresentante(
  client: PoolClient,
  usuId: number,
  datos: { nombre: string; telefono: string },
): Promise<void> {
  await client.query(
    `UPDATE public.usuario
        SET usu_nombre = $2, usu_telefono = $3, usu_fecha_modificacion = now()
      WHERE usu_id = $1`,
    [usuId, datos.nombre, datos.telefono],
  );
}

// ---------------------------------------------------------------------------
// Anular una aprobada (2026-10-26)

/** Una disciplina que tiene el alumno, con lo que ya se registró en ella. */
export interface AsignacionAnulable {
  ninoasig_id: number;
  colacthor_id: number;
  actividad: string;
  horarios: HorarioDisciplina[];
  est_id: number;
  /** La trajo esta inscripción (`nino_asignacion.insnino_id`). */
  de_esta: boolean;
  asistencias: number;
  evaluaciones: number;
}

export interface AlumnoAnulable {
  insnino_id: number;
  /** El alumno tal como lo envió el representante. */
  nombre_enviado: string;
  /** Null si al alumno ya lo borraron en Estudiantes. */
  nino_id: number | null;
  nombre: string | null;
  est_id: number | null;
  foto: string | null;
  /** Lo creó esta aprobación (y no lo tenía de antes). */
  nacio_aqui: boolean;
  /** Otras inscripciones en las que sale. */
  otras_inscripciones: number;
  /** Representantes que no son el de esta inscripción. */
  otros_representantes: number;
  asistencias: number;
  /** Evaluaciones con algún intento o finalizadas: las vacías no son historia. */
  evaluaciones: number;
  /** Novedades en las que sale (su FK no deja borrarlo). */
  novedades: number;
  asignaciones: AsignacionAnulable[];
}

export interface CuentaAnulable {
  usu_id: number;
  usu_nombre: string;
  usu_correo: string;
  usu_foto: string | null;
  auth_user_id: string | null;
  est_id: number;
  padre_id: number | null;
  /** La creó esta aprobación. */
  nacio_aqui: boolean;
  /** Ids de otras inscripciones (pendientes o aprobadas) de esta cuenta. */
  otras_inscripciones: number[];
  /** Roles que no son Representante. */
  otros_roles: string[];
  /** Hijos atados a la cuenta que no vienen en esta inscripción. */
  hijos_fuera: number;
}

/** Evaluación con algún intento o ya finalizada: una vacía no es historia. */
const EVALUACION_CON_DATOS = `(e.evaninopen_fecha_finalizacion IS NOT NULL
                 OR EXISTS (SELECT 1 FROM public.evaluacion_intento ei
                             WHERE ei.evaninopen_id = e.evaninopen_id))`;

/**
 * Lo que trajo una inscripción aprobada, con lo necesario para decidir qué
 * se borra y qué se queda. "Nació aquí" compara con la fecha de aprobación:
 * lo que crea `aprobar` sale en la misma transacción, segundos después (en
 * prod, entre 0,4 y 1,7 s); lo que ya existía es siempre anterior.
 */
export async function anulables(
  insId: number,
  client?: PoolClient,
): Promise<{ alumnos: AlumnoAnulable[]; cuenta: CuentaAnulable | null }> {
  const ejecutor = client ?? getPool();
  const { rows: alumnos } = await ejecutor.query<AlumnoAnulable>(
    `SELECT inn.insnino_id,
            COALESCE(inn.insnino_datos->>'nombre', '') AS nombre_enviado,
            n.nino_id, n.nino_nombre AS nombre, n.est_id, n.nino_foto AS foto,
            COALESCE(n.nino_fecha_creacion >= i.ins_fecha_aprobacion, false) AS nacio_aqui,
            (SELECT count(*) FROM public.inscripcion_nino o
              WHERE o.nino_id = n.nino_id AND o.ins_id <> i.ins_id)::int AS otras_inscripciones,
            (SELECT count(*) FROM public.nino_padre np
               JOIN public.padre p ON p.padre_id = np.padre_id
              WHERE np.nino_id = n.nino_id AND p.usu_id IS DISTINCT FROM i.usu_id)::int AS otros_representantes,
            (SELECT count(*) FROM public.asistencia_nino a WHERE a.nino_id = n.nino_id)::int AS asistencias,
            (SELECT count(*) FROM public.evaluacion_nino_pendiente e
               JOIN public.nino_asignacion na ON na.ninoasig_id = e.ninoasig_id
              WHERE na.nino_id = n.nino_id AND ${EVALUACION_CON_DATOS})::int AS evaluaciones,
            (SELECT count(*) FROM public.novedad_alumno nv WHERE nv.nino_id = n.nino_id)::int AS novedades,
            COALESCE((
              SELECT json_agg(json_build_object(
                       'ninoasig_id', na.ninoasig_id,
                       'colacthor_id', na.colacthor_id,
                       'actividad', act.act_nombre,
                       'horarios', ${horariosJson('d')},
                       'est_id', na.est_id,
                       'de_esta', na.insnino_id IS NOT DISTINCT FROM inn.insnino_id,
                       'asistencias', (SELECT count(*) FROM public.asistencia_nino a
                                        WHERE a.nino_id = na.nino_id AND a.colacthor_id = na.colacthor_id),
                       'evaluaciones', (SELECT count(*) FROM public.evaluacion_nino_pendiente e
                                         WHERE e.ninoasig_id = na.ninoasig_id AND ${EVALUACION_CON_DATOS})
                     ) ORDER BY act.act_nombre, na.ninoasig_id)
                FROM public.nino_asignacion na
                JOIN public.colegio_actividad_horario d ON d.colacthor_id = na.colacthor_id
                JOIN public.actividad act ON act.act_id = d.act_id
               WHERE na.nino_id = n.nino_id
            ), '[]'::json) AS asignaciones
       FROM public.inscripcion_nino inn
       JOIN public.inscripcion i ON i.ins_id = inn.ins_id
       LEFT JOIN public.nino n ON n.nino_id = inn.nino_id
      WHERE inn.ins_id = $1
      ORDER BY inn.insnino_orden`,
    [insId],
  );

  const { rows: cuentas } = await ejecutor.query<CuentaAnulable>(
    `SELECT u.usu_id, u.usu_nombre, u.usu_correo, u.usu_foto,
            u.auth_user_id::text AS auth_user_id, u.est_id, p.padre_id,
            u.usu_fecha_creacion >= i.ins_fecha_aprobacion AS nacio_aqui,
            ARRAY(SELECT o.ins_id FROM public.inscripcion o
                   WHERE o.usu_id = u.usu_id AND o.ins_id <> i.ins_id ORDER BY o.ins_id) AS otras_inscripciones,
            ARRAY(SELECT r.rol_titulo FROM public.usuario_rol ur
                    JOIN public.rol r ON r.rol_id = ur.rol_id
                   WHERE ur.usu_id = u.usu_id AND ur.rol_id <> $2
                   ORDER BY r.rol_id) AS otros_roles,
            (SELECT count(*) FROM public.nino_padre np
              WHERE np.padre_id = p.padre_id
                AND NOT EXISTS (SELECT 1 FROM public.inscripcion_nino inn
                                 WHERE inn.ins_id = i.ins_id AND inn.nino_id = np.nino_id))::int AS hijos_fuera
       FROM public.inscripcion i
       JOIN public.usuario u ON u.usu_id = i.usu_id
       LEFT JOIN public.padre p ON p.usu_id = u.usu_id
      WHERE i.ins_id = $1`,
    [insId, ROL.REPRESENTANTE],
  );

  return { alumnos, cuenta: cuentas[0] ?? null };
}

/**
 * Lo que la anulada deja en la auditoría para el reporte de Inscripciones:
 * la misma fila que enseñaba mientras existía, más cada hijo con su colegio
 * y su valor (para filtrar por colegio y sumar solo lo de ese colegio).
 */
export interface FotoDeAnulada {
  ins_fecha: string;
  representante: { nombre: string; cedula: string; correo: string; telefono: string };
  hijos: Array<{
    nombre: string;
    curso: string | null;
    paralelo: string | null;
    observacion: string | null;
    col_id: number | null; colegio: string | null; disciplinas: string[]; valor: number }>;
  valor: number;
  aprobada_por: string | null;
  ins_fecha_aprobacion: string | null;
}

export async function fotoDeAnulada(insId: number, client: PoolClient): Promise<FotoDeAnulada> {
  const { rows } = await client.query<FotoDeAnulada>(
    `SELECT i.ins_fecha,
            json_build_object(
              'nombre',   COALESCE(i.ins_representante->>'nombre', ''),
              'cedula',   COALESCE(i.ins_representante->>'cedula', ''),
              'correo',   COALESCE(i.ins_representante->>'correo', ''),
              'telefono', COALESCE(i.ins_representante->>'telefono', '')) AS representante,
            COALESCE((
              SELECT json_agg(json_build_object(
                       'nombre', btrim(COALESCE(inn.insnino_datos->>'nombres', inn.insnino_datos->>'nombre', '') ||
                                       ' ' || COALESCE(inn.insnino_datos->>'apellidos', '')),
                       'curso', inn.insnino_datos->'documento'->>'curso',
                       'paralelo', NULLIF(inn.insnino_datos->>'paralelo', ''),
                       'observacion', NULLIF(btrim(COALESCE(inn.insnino_datos->>'observacion_extra', '')), ''),
                       'col_id', c.col_id,
                       'colegio', c.col_nombre,
                       'disciplinas', ARRAY(
                          SELECT act.act_nombre
                            FROM unnest(inn.insnino_disciplinas) AS cid
                            JOIN public.colegio_actividad_horario cah ON cah.colacthor_id = cid
                            JOIN public.actividad act ON act.act_id = cah.act_id
                           ORDER BY act.act_nombre),
                       'valor', COALESCE((inn.insnino_precio->>'total_con_iva')::numeric, 0)
                     ) ORDER BY inn.insnino_orden)
                FROM public.inscripcion_nino inn
                LEFT JOIN LATERAL (
                  SELECT c.col_id, c.col_nombre
                    FROM unnest(inn.insnino_disciplinas) AS cid
                    JOIN public.colegio_actividad_horario cah ON cah.colacthor_id = cid
                    JOIN public.colegio c ON c.col_id = cah.col_id
                   LIMIT 1
                ) c ON true
               WHERE inn.ins_id = i.ins_id
            ), '[]'::json) AS hijos,
            COALESCE(i.ins_total, 0)::float8 AS valor,
            ap.usu_nombre AS aprobada_por,
            i.ins_fecha_aprobacion
       FROM public.inscripcion i
       LEFT JOIN public.usuario ap ON ap.usu_id = i.ins_aprobada_por
      WHERE i.ins_id = $1`,
    [insId],
  );
  return rows[0]!;
}

export async function borrarAsignacion(client: PoolClient, ninoasigId: number): Promise<void> {
  await client.query('DELETE FROM public.nino_asignacion WHERE ninoasig_id = $1', [ninoasigId]);
}

export async function soltarDelPadre(client: PoolClient, ninoId: number, padreId: number): Promise<void> {
  await client.query('DELETE FROM public.nino_padre WHERE nino_id = $1 AND padre_id = $2', [ninoId, padreId]);
}
