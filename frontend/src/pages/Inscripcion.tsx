import { useEffect, useMemo, useRef, useState } from 'react';
import { CORREO } from '@/lib/correo';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  FileText,
  ImageUp,
  Plus,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext';
import { diaDeCruce, horarioLargo } from '@/lib/horarios';
import { esParaCurso } from '@/lib/cursos';
import { PARALELO_VALIDO, cursoConParalelo, limpiarParalelo } from '@/lib/paralelo';
import { compressImage } from '@/lib/imageCompression';
import PagarMensualidad from '@/components/mensualidades/PagarMensualidad';
import { nombreDeMes } from '@/api/mensualidades';
import {
  dinero,
  documentoPara,
  inscripcionesApi,
  NOMBRE_DOCUMENTO,
  TIPOS_DOCUMENTO,
  type Cobro,
  type CobroAlumno,
  type DisciplinaOfertada,
  type Envio,
  type EnvioRecibido,
  type Formulario,
  type ModalidadSalida,
  type PermisosImagen,
  type TipoDocumento,
  type DisciplinaActiva,
  type HijoDelRepresentante,
} from '@/api/inscripciones';
import DocumentoVista from '@/components/inscripciones/DocumentoVista';
import { AccesoCuenta, EntradaInscripcion, MisHijos } from '@/components/inscripciones/CuentaPrevia';
import {
  analizar,
  fechaLarga,
  porcentaje,
  tarifa,
  textoDeCasilla,
  textoDeSalud,
  type DatosDocumento,
} from '@/components/inscripciones/documento';
import { fechaNacimiento } from '@/components/inscripciones/formato';
import { hoyEc } from '@/lib/fecha';

/**
 * Formulario público de inscripción (Fase 14B).
 *
 * Llega por un correo masivo a representantes que todavía no tienen cuenta,
 * casi siempre en el móvil. Cada dato se escribe **una sola vez** aunque
 * salga en varios documentos: los pasos piden lo que piden las fichas del
 * cliente (matrícula, salud, imagen) y el último paso enseña los seis
 * documentos ya llenos para aceptarlos. Aceptar es firmar: no hay firma
 * dibujada (decisión del cliente, 2026-10-05).
 *
 * Al enviar no se crea ninguna cuenta: queda pendiente hasta que Activa
 * Reforce revise el comprobante. Al aprobarla le llega un correo con su
 * acceso, y su contraseña es su cédula.
 */

const PASOS = ['Tus datos', 'Alumnos', 'Salud, imagen y datos', 'Documentos', 'Pago'] as const;
/** Lo que se acepta en el paso Documentos; los otros tres se contestan en el paso anterior. */
const A_ACEPTAR: Array<[TipoDocumento, string]> = [
  ['ficha_matricula', 'He leído y acepto la ficha de matrícula.'],
  ['contrato', 'He leído y acepto el contrato.'],
  ['politica', 'He leído y acepto la Política de Tratamiento y Protección de Datos Personales.'],
];

interface Representante {
  nombre: string;
  cedula: string;
  correo: string;
  telefono: string;
  /** La factura sale a nombre del representante, salvo que diga otra cosa. */
  facturaPropia: boolean;
  factura: { nombre: string; identificacion: string; correo: string; direccion: string };
}

interface Alumno {
  clave: number;
  /** El hijo que ya existe (§9): se le añaden disciplinas en vez de crearlo. */
  nino_id: number | null;
  /** Lo que ya tiene activo: "ya inscrito", no se cobra, cuenta para el máximo y los cruces. */
  activas: DisciplinaActiva[];
  /** Con disciplinas activas su colegio no se cambia desde aquí. */
  colFijo: boolean;
  nombre: string;
  fecha_nacimiento: string;
  col_id: string;
  catninograd_id: string;
  /** Una letra mayúscula (0048). */
  paralelo: string;
  parentesco: string;
  disciplinas: number[];
  emergencia: { nombre: string; relacion: string; telefono: string };
  retiro: { nombre: string; cedula: string; relacion: string; telefono: string };
  /** "Yo retiraré al menor": la persona autorizada es el representante. */
  yo_retiro: boolean;
  modalidad_salida: ModalidadSalida | '';
  detalle_retiro: string;
  salud_tiene: '' | 'no' | 'si';
  salud_detalle: string;
  salud_autoriza: boolean;
  imagen: PermisosImagen;
  observacion_extra: string;
}

let siguienteClave = 1;
const representanteVacio = (): Representante => ({
  nombre: '',
  cedula: '',
  correo: '',
  telefono: '',
  facturaPropia: true,
  factura: { nombre: '', identificacion: '', correo: '', direccion: '' },
});

const alumnoVacio = (): Alumno => ({
  clave: siguienteClave++,
  nino_id: null,
  activas: [],
  colFijo: false,
  nombre: '',
  fecha_nacimiento: '',
  col_id: '',
  catninograd_id: '',
  paralelo: '',
  parentesco: '',
  disciplinas: [],
  emergencia: { nombre: '', relacion: '', telefono: '' },
  retiro: { nombre: '', cedula: '', relacion: '', telefono: '' },
  yo_retiro: false,
  modalidad_salida: '',
  detalle_retiro: '',
  salud_tiene: '',
  salud_detalle: '',
  salud_autoriza: false,
  imagen: { familias: false, redes: false, promocional: false },
  observacion_extra: '',
});

/** Un hijo que ya existe, con sus datos llenos para revisarlos. */
const alumnoDeHijo = (h: HijoDelRepresentante): Alumno => ({
  ...alumnoVacio(),
  nino_id: h.nino_id,
  activas: h.activas,
  colFijo: h.activas.length > 0,
  nombre: h.nombre,
  fecha_nacimiento: h.fecha_nacimiento ?? '',
  col_id: String(h.col_id),
  catninograd_id: h.catninograd_id ? String(h.catninograd_id) : '',
  paralelo: h.paralelo ?? '',
  parentesco: h.parentesco ?? '',
  emergencia: h.emergencia
    ? { nombre: h.emergencia.nombre, relacion: h.emergencia.relacion, telefono: h.emergencia.telefono }
    : { nombre: '', relacion: '', telefono: '' },
  retiro: h.retiro
    ? { nombre: h.retiro.nombre, cedula: h.retiro.cedula ?? '', relacion: h.retiro.relacion, telefono: h.retiro.telefono }
    : { nombre: '', cedula: '', relacion: '', telefono: '' },
  modalidad_salida: h.modalidad_salida ?? '',
  detalle_retiro: h.detalle_retiro ?? '',
  salud_tiene: h.salud ? 'si' : 'no',
  salud_detalle: h.salud ?? '',
  imagen: h.imagen,
});

/** Solo números (decisión del cliente, 2026-10-05). */
const TELEFONO = /^\d{7,15}$/;
/** Cédula ecuatoriana: exactamente 10 números. */
const CEDULA = /^\d{10}$/;
const soloNumeros = (v: string) => v.replace(/\D/g, '');
const IDENTIFICACION = /^[0-9A-Za-z-]{6,20}$/;

/** La factura que se manda: la propia o la que escribió. */
function facturaDe(r: Representante) {
  return r.facturaPropia
    ? {
        nombre: r.nombre.trim(),
        identificacion: r.cedula.trim(),
        correo: r.correo.trim(),
        direccion: r.factura.direccion.trim(),
      }
    : {
        nombre: r.factura.nombre.trim(),
        identificacion: r.factura.identificacion.trim(),
        correo: r.factura.correo.trim(),
        direccion: r.factura.direccion.trim(),
      };
}

function erroresRepresentante(r: Representante): string[] {
  const e: string[] = [];
  if (r.nombre.trim().length < 3) e.push('Escribe tu nombre completo.');
  if (!CEDULA.test(r.cedula.trim())) e.push('La cédula debe tener 10 números.');
  if (!CORREO.test(r.correo.trim())) e.push('El correo no es válido.');
  if (!TELEFONO.test(r.telefono.trim())) e.push('El teléfono debe tener entre 7 y 15 números.');
  const f = facturaDe(r);
  if (!r.facturaPropia) {
    if (f.nombre.length < 3) e.push('Escribe el nombre para la factura.');
    if (!IDENTIFICACION.test(f.identificacion)) e.push('La cédula o RUC de la factura no es válida.');
    if (!CORREO.test(f.correo)) e.push('El correo para la factura no es válido.');
  }
  if (f.direccion.length < 5) e.push('Escribe la dirección para la factura.');
  return e;
}

function edadEnAnos(aaaammdd: string): number | null {
  const fecha = new Date(`${aaaammdd}T12:00:00Z`);
  if (Number.isNaN(fecha.getTime())) return null;
  return (Date.now() - fecha.getTime()) / (365.25 * 24 * 3600 * 1000);
}

const quienDe = (alumnos: Alumno[], i: number) =>
  alumnos.length > 1 ? `${alumnos[i]!.nombre.trim() || `Alumno ${i + 1}`}: ` : '';

function erroresAlumnos(alumnos: Alumno[]): string[] {
  const e: string[] = [];
  if (alumnos.length === 0) e.push('Elige a qué hijo le añades disciplinas o inscribe a otro.');
  alumnos.forEach((a, i) => {
    const quien = quienDe(alumnos, i);
    if (a.nombre.trim().length < 3) e.push(`${quien}escribe su nombre completo.`);
    const edad = a.fecha_nacimiento ? edadEnAnos(a.fecha_nacimiento) : null;
    if (edad === null) e.push(`${quien}falta la fecha de nacimiento.`);
    else if (edad < 2 || edad > 20) e.push(`${quien}revisa la fecha de nacimiento.`);
    if (!a.parentesco) e.push(`${quien}indica tu parentesco.`);
    if (!a.col_id) e.push(`${quien}elige el colegio.`);
    else if (a.disciplinas.length === 0) e.push(`${quien}elige al menos una disciplina.`);
    if (!a.catninograd_id) e.push(`${quien}elige el curso.`);
    if (!PARALELO_VALIDO.test(a.paralelo ?? '')) e.push(`${quien}escribe el paralelo (una letra: A, B, C…).`);
    const em = a.emergencia;
    if (em.nombre.trim().length < 3 || em.relacion.trim().length < 2 || !TELEFONO.test(em.telefono.trim()))
      e.push(`${quien}completa el contacto de emergencia (nombre, relación y teléfono).`);
    if (!a.yo_retiro && retiroDe(a) === 'incompleto')
      e.push(`${quien}completa los datos de quien lo retira (nombre, cédula, relación y teléfono) o déjalos vacíos.`);
    if (!a.modalidad_salida) e.push(`${quien}elige transporte escolar o privado.`);
  });
  return e;
}

/**
 * La persona autorizada para retirarlo: el representante si marcó "Yo
 * retiraré al menor"; si no, la que escribió, o nadie si dejó todo vacío.
 */
function retiroDe(a: Alumno, rep?: Representante) {
  if (a.yo_retiro && rep) {
    return {
      nombre: rep.nombre.trim(),
      cedula: rep.cedula.trim(),
      relacion: a.parentesco,
      telefono: rep.telefono.trim(),
    };
  }
  const r = {
    nombre: a.retiro.nombre.trim(),
    cedula: a.retiro.cedula.trim(),
    relacion: a.retiro.relacion.trim(),
    telefono: a.retiro.telefono.trim(),
  };
  const campos = Object.values(r);
  if (campos.every((c) => c === '')) return null;
  if (
    r.nombre.length < 3 ||
    r.relacion.length < 2 ||
    !TELEFONO.test(r.telefono) ||
    !IDENTIFICACION.test(r.cedula)
  )
    return 'incompleto' as const;
  return r;
}

function erroresSalud(alumnos: Alumno[]): string[] {
  const e: string[] = [];
  alumnos.forEach((a, i) => {
    const quien = quienDe(alumnos, i);
    if (!a.salud_tiene) e.push(`${quien}responde la pregunta de salud.`);
    if (a.salud_tiene === 'si' && !a.salud_detalle.trim())
      e.push(`${quien}especifica la condición de salud.`);
    if (a.salud_tiene && !a.salud_autoriza)
      e.push(`${quien}marca la autorización del tratamiento de la información de salud.`);
  });
  return e;
}

/** Una clave por envío, la misma en todos sus intentos (backend/lib/unaVez.ts). */
function nuevaClave(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const azar = () => Math.random().toString(36).slice(2);
  return `${Date.now().toString(36)}-${azar()}-${azar()}`;
}

const esperar = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

/**
 * Reintenta el envío si no llegó respuesta (2026-10-20). En el móvil la
 * conexión se cae un momento —al volver de la app del banco, por ejemplo— y
 * el envío no sale; antes se le pedía revisar la conexión y el papá
 * recargaba y lo llenaba todo otra vez. Un error que sí manda el servidor
 * (faltan datos, ya tiene cuenta) no se repite: volvería a decir lo mismo.
 * Los 502–504 sí: son Railway mientras se reinicia.
 */
async function conReintentos<T>(hacer: () => Promise<T>): Promise<T> {
  const pausas = [1500, 3000];
  for (let intento = 0; ; intento++) {
    try {
      return await hacer();
    } catch (err) {
      const reintentable = !(err instanceof ApiError) || [502, 503, 504].includes(err.status);
      if (!reintentable || intento >= pausas.length) throw err;
      await esperar(pausas[intento]);
    }
  }
}

function aBase64(archivo: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => resolve(String(lector.result).split(',')[1] ?? '');
    lector.onerror = () => reject(lector.error);
    lector.readAsDataURL(archivo);
  });
}

/**
 * Qué versión de cada documento leyó: los generales, y la ficha y el
 * contrato de cada colegio elegido (propios o comunes). El backend comprueba
 * que sean exactamente los vigentes.
 */
function documentosLeidos(
  formulario: Formulario,
  alumnos: Alumno[],
): Pick<Envio, 'documentos' | 'documentos_colegio'> {
  const documentos: Envio['documentos'] = {};
  const documentos_colegio: Envio['documentos_colegio'] = {};
  for (const tipo of TIPOS_DOCUMENTO) {
    const comun = formulario.documentos[tipo];
    if (comun) documentos[tipo] = comun.doc_id;
  }
  for (const a of alumnos) {
    const propios = formulario.documentos_colegio[Number(a.col_id)];
    if (!propios) continue;
    for (const tipo of ['ficha_matricula', 'contrato'] as const) {
      const d = propios[tipo];
      if (d) (documentos_colegio[a.col_id] ??= {})[tipo] = d.doc_id;
    }
  }
  return { documentos, documentos_colegio };
}

/** Con qué se llenan los documentos de un alumno, igual que en el PDF. */
function datosDocumento(
  rep: Representante,
  alumno: Alumno,
  formulario: Formulario,
  cobro: CobroAlumno | undefined,
): DatosDocumento {
  const colegio = formulario.colegios.find((c) => String(c.col_id) === alumno.col_id);
  const curso = formulario.grados.find((g) => String(g.catninograd_id) === alumno.catninograd_id);
  const elegidas = (colegio?.disciplinas ?? []).filter((d) => alumno.disciplinas.includes(d.colacthor_id));
  const factura = facturaDe(rep);
  const falta = (t: string, que: string) => t.trim() || `[${que}]`;
  return {
    valores: {
      fecha: fechaLarga(new Date()),
      representante_nombre: falta(rep.nombre, 'tu nombre'),
      representante_cedula: falta(rep.cedula, 'tu cédula'),
      alumno_nombre: falta(alumno.nombre, 'nombre del alumno'),
      sede: colegio?.sede ?? '[sede]',
      sede_corta: colegio?.sede_corta ?? '[sede]',
      institucion: colegio?.institucion ?? '[institución]',
      minimo_alumnos: colegio ? String(colegio.minimo_alumnos) : '[mínimo]',
      tarifa: colegio ? tarifa(colegio.precio) : '[tarifa]',
      descuento_hermano: colegio ? porcentaje(colegio.descuento_hermano) : '[descuento]',
    },
    representante: {
      nombre: rep.nombre.trim(),
      cedula: rep.cedula.trim(),
      telefono: rep.telefono.trim(),
      factura,
      aplicaDescuento: cobro ? (cobro.descuento_pct > 0 ? 'Sí' : 'No') : '',
    },
    alumno: {
      nombre: alumno.nombre.trim(),
      fecha_nacimiento: alumno.fecha_nacimiento ? fechaNacimiento(alumno.fecha_nacimiento) : '',
      curso: cursoConParalelo(curso?.catninograd_nombre, alumno.paralelo || null) ?? '',
      actividades: [...new Set(elegidas.map((d) => d.actividad))].join(', '),
      horarios: elegidas.map((d) => `${d.actividad}: ${horarioLargo(d.horarios)}`).join('; '),
      emergencia: alumno.emergencia,
      retiro: (() => {
        const r = retiroDe(alumno, rep);
        return r && r !== 'incompleto' ? r : { nombre: '', cedula: '', relacion: '', telefono: '' };
      })(),
      modalidad_salida: alumno.modalidad_salida || null,
      detalle_retiro: alumno.detalle_retiro.trim(),
      salud: {
        tiene: alumno.salud_tiene === '' ? null : alumno.salud_tiene === 'si',
        // Sin autorización, el detalle no se guarda: tampoco sale en el documento.
        detalle: alumno.salud_tiene === 'si' ? alumno.salud_detalle.trim() : '',
        autoriza: alumno.salud_autoriza,
      },
      imagen: alumno.imagen,
    },
    fechaFirma: 'al enviar la inscripción',
    aprobacion: null,
  };
}

const Inscripcion = () => {
  const formulario = useQuery({
    queryKey: ['inscripcion-publica', 'formulario'],
    queryFn: () => inscripcionesApi.formulario(),
    staleTime: 5 * 60_000,
  });

  const { user } = useAuth();
  /**
   * inicio: "primera vez", "ya inscribí antes" o "pagar mensualidad". nuevo:
   * el formulario de siempre, sin sesión. cuenta: entró con su cuenta y se le
   * rellena todo (§9). pagar: la mensualidad de sus hijos, con su sesión.
   */
  const [modo, setModo] = useState<'inicio' | 'nuevo' | 'cuenta' | 'pagar'>('inicio');
  const conSesion = modo === 'cuenta' && user !== null;
  /** Al continuar en "Tus datos", si la cédula ya tiene cuenta: que entre. */
  const [pistaCuenta, setPistaCuenta] = useState<string | null | undefined>(undefined);
  const [comprobandoCedula, setComprobandoCedula] = useState(false);
  const [paso, setPaso] = useState(0);
  const [rep, setRep] = useState<Representante>(representanteVacio);
  const [alumnos, setAlumnos] = useState<Alumno[]>(() => [alumnoVacio()]);
  const [acepta, setAcepta] = useState<Record<TipoDocumento, boolean>>(
    () => Object.fromEntries(TIPOS_DOCUMENTO.map((t) => [t, false])) as Record<TipoDocumento, boolean>,
  );
  const [comprobante, setComprobante] = useState<File | null>(null);
  // El mes que paga la inscripción (cliente, 2026-11-16): el en curso o el siguiente.
  const mesesDeInicio = useMemo(() => {
    const [a, m] = hoyEc().split('-').map(Number) as [number, number];
    const siguiente = m === 12 ? `${a + 1}-01-01` : `${a}-${String(m + 1).padStart(2, '0')}-01`;
    return [`${a}-${String(m).padStart(2, '0')}-01`, siguiente];
  }, []);
  const [mesInicio, setMesInicio] = useState(() => mesesDeInicio[0]!);
  const [vista, setVista] = useState<string | null>(null);
  const [preparando, setPreparando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [errores, setErrores] = useState<string[]>([]);
  const [resultado, setResultado] = useState<EnvioRecibido | null>(null);
  const arriba = useRef<HTMLDivElement>(null);
  const claveEnvio = useRef(nuevaClave());

  const queryClient = useQueryClient();

  /**
   * Salir al inicio (2026-12-15). Se reinicia todo el formulario: lo de una
   * cuenta (nombre, cédula, correo, hijos) no debe quedar en pantalla para quien
   * use el mismo equipo después, y al volver a entrar con la cuenta se cargan sus
   * datos de nuevo (`misDatos` se pide una sola vez, por eso se borra de la caché).
   */
  const volverAlInicio = () => {
    if (vista) URL.revokeObjectURL(vista);
    queryClient.removeQueries({ queryKey: ['inscripcion-publica', 'mis-datos'] });
    setRep(representanteVacio());
    setAlumnos([alumnoVacio()]);
    setAcepta(Object.fromEntries(TIPOS_DOCUMENTO.map((t) => [t, false])) as Record<TipoDocumento, boolean>);
    setComprobante(null);
    setVista(null);
    setMesInicio(mesesDeInicio[0]!);
    setPistaCuenta(undefined);
    setErrores([]);
    setPaso(0);
    setModo('inicio');
  };

  const misDatos = useQuery({
    queryKey: ['inscripcion-publica', 'mis-datos', user?.usu_id],
    queryFn: () => inscripcionesApi.misDatos(),
    enabled: conSesion,
    // Una sola vez: recargarlo al volver a la pestaña borraría lo que lleva escrito.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  /**
   * Al entrar con su cuenta: sus datos llenos; los hijos los elige él. Si su
   * cuenta no tiene cédula se queda la que escribió, y los alumnos nuevos que
   * ya llenó no se pierden (entra a mitad cuando el envío le pide sesión).
   */
  useEffect(() => {
    const d = misDatos.data;
    if (!d) return;
    const r = d.representante;
    const f = r.factura;
    const cedula = r.cedula ?? rep.cedula;
    setRep({
      nombre: r.nombre,
      cedula,
      correo: r.correo,
      telefono: r.telefono ?? '',
      facturaPropia: !f || (f.nombre === r.nombre && f.identificacion === cedula && f.correo === r.correo),
      factura: f ?? { nombre: '', identificacion: '', correo: '', direccion: '' },
    });
    setAlumnos((antes) => antes.filter((a) => a.nino_id === null && a.nombre.trim() !== ''));
    setPistaCuenta(undefined);
    // Solo al llegar sus datos: rep.cedula es la de ese momento.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [misDatos.data]);

  // El total lo calcula el backend con los precios de la base, para que lo
  // que se ve aquí sea exactamente lo que dirán los documentos.
  const seleccion = alumnos
    .filter((a) => a.col_id && a.disciplinas.length > 0)
    .map((a) => ({
      col_id: Number(a.col_id),
      disciplinas: [...a.disciplinas].sort((x, y) => x - y),
      nino_id: a.nino_id,
    }));
  const cotizacion = useQuery({
    queryKey: ['inscripcion-publica', 'cotizacion', seleccion, conSesion],
    queryFn: () => inscripcionesApi.cotizar(seleccion, conSesion),
    enabled: paso >= 2 && seleccion.length > 0 && seleccion.length === alumnos.length,
  });

  const subir = () => arriba.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const irA = (nuevo: number) => {
    setErrores([]);
    setPaso(nuevo);
    subir();
  };

  const siguiente = async () => {
    const e =
      paso === 0
        ? erroresRepresentante(rep)
        : paso === 1
          ? erroresAlumnos(alumnos)
          : paso === 2
            ? [
                ...erroresSalud(alumnos),
                ...(acepta.autorizacion_datos ? [] : ['Falta autorizar el tratamiento de datos personales.']),
              ]
            : paso === 3
              ? A_ACEPTAR.filter(([t]) => !acepta[t]).map(([t]) => `Falta aceptar: ${NOMBRE_DOCUMENTO[t]}.`)
              : [];
    if (e.length > 0) {
      setErrores(e);
      subir();
      return;
    }
    // Sin sesión, "Tus datos" comprueba la cédula y el correo: si ya tiene
    // cuenta, que entre en vez de llenar todo de nuevo (§9).
    if (paso === 0 && !conSesion) {
      setComprobandoCedula(true);
      try {
        const r = await inscripcionesApi.identificar(rep.cedula.trim(), rep.correo.trim());
        if (r.estado === 'cuenta') {
          setPistaCuenta(r.correo_pista);
          subir();
          return;
        }
      } catch {
        // Si falla la consulta se sigue: el envío vuelve a comprobarlo.
      } finally {
        setComprobandoCedula(false);
      }
    }
    irA(paso + 1);
  };

  const elegirComprobante = async (archivo: File | undefined) => {
    setErrores([]);
    if (!archivo) return;
    if (!archivo.type.startsWith('image/')) {
      setErrores(['El comprobante tiene que ser una foto o captura (imagen).']);
      return;
    }
    setPreparando(true);
    try {
      // JPEG siempre: una captura del banco en PNG pesa diez veces más.
      const comprimido = await compressImage(archivo, {
        maxSizeMB: 1,
        maxWidthOrHeight: 1800,
        initialQuality: 0.85,
        fileType: 'image/jpeg',
      });
      if (comprimido.size > 2 * 1024 * 1024) {
        setErrores(['La imagen pesa demasiado incluso comprimida. Prueba con una captura.']);
        return;
      }
      if (vista) URL.revokeObjectURL(vista);
      setComprobante(comprimido);
      setVista(URL.createObjectURL(comprimido));
    } finally {
      setPreparando(false);
    }
  };

  const enviar = async () => {
    const datos = formulario.data;
    if (!datos || !comprobante) {
      setErrores(['Sube la foto o captura del comprobante de pago.']);
      return;
    }
    const mime = ['image/jpeg', 'image/png', 'image/webp'].includes(comprobante.type)
      ? comprobante.type
      : 'image/jpeg';

    setEnviando(true);
    setErrores([]);
    try {
      const envio: Envio = {
        representante: {
          nombre: rep.nombre.trim(),
          cedula: rep.cedula.trim(),
          correo: rep.correo.trim(),
          telefono: rep.telefono.trim(),
          factura: facturaDe(rep),
        },
        ninos: alumnos.map((a) => ({
          nombre: a.nombre.trim(),
          fecha_nacimiento: a.fecha_nacimiento,
          col_id: Number(a.col_id),
          catninograd_id: Number(a.catninograd_id),
          paralelo: a.paralelo,
          parentesco: a.parentesco,
          nino_id: a.nino_id,
          disciplinas: a.disciplinas,
          emergencia: {
            nombre: a.emergencia.nombre.trim(),
            relacion: a.emergencia.relacion.trim(),
            telefono: a.emergencia.telefono.trim(),
          },
          retiro: (() => {
            const r = retiroDe(a, rep);
            return r === 'incompleto' ? null : r;
          })(),
          modalidad_salida: a.modalidad_salida as ModalidadSalida,
          detalle_retiro: a.detalle_retiro.trim() || null,
          salud: {
            tiene: a.salud_tiene === 'si',
            detalle: a.salud_tiene === 'si' ? a.salud_detalle.trim() : null,
            autoriza: a.salud_autoriza,
          },
          imagen: a.imagen,
          observacion_extra: a.observacion_extra.trim() || null,
        })),
        ...documentosLeidos(datos, alumnos),
        acepta: Object.fromEntries(TIPOS_DOCUMENTO.map((t) => [t, true])) as Record<TipoDocumento, true>,
        comprobante: { mime, base64: await aBase64(comprobante) },
        mes_inicio: mesInicio,
      };
      const recibido = await conReintentos(() =>
        inscripcionesApi.enviar(envio, conSesion, claveEnvio.current),
      );
      claveEnvio.current = nuevaClave();
      setResultado(recibido);
      subir();
    } catch (err) {
      const detalles = err instanceof ApiError ? (err.details as { codigo?: string; correo_pista?: string } | undefined) : undefined;
      if (err instanceof ApiError && detalles?.codigo === 'tiene_cuenta') {
        // Su cédula o su correo ya tienen cuenta: que entre (§9).
        setPistaCuenta(detalles.correo_pista ?? null);
        setErrores([err.message]);
        setPaso(0);
      } else if (err instanceof ApiError && err.status === 409) {
        // Cambió un documento o una disciplina mientras llenaba: se recarga
        // y se le devuelve al paso que tiene que revisar.
        await formulario.refetch();
        const problemas = (err.details as { problemas?: string[] } | undefined)?.problemas;
        if (problemas) {
          setErrores([err.message, ...problemas]);
          setPaso(1);
        } else {
          setAcepta(Object.fromEntries(TIPOS_DOCUMENTO.map((t) => [t, false])) as Record<TipoDocumento, boolean>);
          setErrores([err.message]);
          setPaso(2);
        }
      } else if (err instanceof ApiError) {
        // El backend dice qué falta y dónde ("Alumno 1 · Salud: …").
        const problemas = (err.details as { problemas?: string[] } | undefined)?.problemas ?? [];
        setErrores(problemas.length > 0 ? problemas : [err.message]);
      } else {
        setErrores([
          'No salió el envío: parece que se cortó la conexión. No recargues la página, tus datos siguen aquí. Revisa tu señal y vuelve a pulsar Enviar.',
        ]);
      }
      subir();
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="min-h-screen bg-muted/30">
      <header className="border-b bg-background">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          <img src="/activaIcon.png" alt="" className="h-9 w-9 rounded" />
          <div className="leading-tight">
            <p className="font-bold tracking-wide">ACTIVA REFORCE</p>
            <p className="text-xs text-muted-foreground">Inscripción</p>
          </div>
        </div>
      </header>

      <main ref={arriba} className="mx-auto max-w-3xl scroll-mt-4 px-4 py-6">
        {formulario.isLoading && <p className="py-16 text-center text-muted-foreground">Cargando…</p>}
        {formulario.isError && (
          <Aviso titulo="No se pudo abrir el formulario">Revisa tu conexión y recarga la página.</Aviso>
        )}
        {/* Cerradas, la puerta sigue para pagar la mensualidad. */}
        {formulario.data && !formulario.data.disponible && !resultado && modo !== 'inicio' && modo !== 'pagar' && (
          <div className="space-y-4">
            <VolverAlInicio onClick={volverAlInicio} />
            <Aviso titulo="Las inscripciones no están abiertas">Vuelve a intentarlo más tarde o escríbenos.</Aviso>
          </div>
        )}

        {resultado && <Exito resultado={resultado} correo={rep.correo.trim()} cuenta={conSesion} />}

        {formulario.data && !resultado && modo === 'inicio' && (
          <EntradaInscripcion
            abiertas={formulario.data.disponible}
            onNuevo={(cedula) => {
              setRep((r) => ({ ...r, cedula }));
              setModo('nuevo');
            }}
            onCuenta={() => setModo('cuenta')}
            onPagar={() => setModo('pagar')}
          />
        )}

        {modo === 'pagar' && user && (
          <div className="space-y-4">
            <Button variant="ghost" className="h-11" onClick={() => setModo('inicio')}>
              ← Volver
            </Button>
            <PagarMensualidad />
          </div>
        )}

        {/* Sin sesión (caducó, o aún se está abriendo) no hay nada que pagar: siempre una salida. */}
        {modo === 'pagar' && !user && (
          <div className="space-y-4">
            <VolverAlInicio onClick={volverAlInicio} />
            <p className="py-10 text-center text-muted-foreground">Cargando…</p>
          </div>
        )}

        {formulario.data?.disponible && !resultado && modo === 'cuenta' && misDatos.isLoading && (
          <div className="space-y-4">
            <VolverAlInicio onClick={volverAlInicio} />
            <p className="py-10 text-center text-muted-foreground">Cargando tus datos…</p>
          </div>
        )}
        {/* Sin esto, si falla la carga no se ve nada: ni el formulario ni un aviso. */}
        {formulario.data?.disponible && !resultado && modo === 'cuenta' && misDatos.isError && (
          <div className="space-y-4">
            <VolverAlInicio onClick={volverAlInicio} />
            <Aviso titulo="No se pudieron cargar tus datos">Revisa tu conexión y recarga la página.</Aviso>
          </div>
        )}

        {formulario.data?.disponible &&
          !resultado &&
          (modo === 'nuevo' || (modo === 'cuenta' && misDatos.data)) && (
          <div className="space-y-5">
            {/* Siempre arriba, en todos los pasos. Más allá del primero pide confirmar: borra lo escrito. */}
            <VolverAlInicio
              onClick={() => {
                if (paso > 0 && !window.confirm('Se borra lo que llevas escrito. ¿Volver al inicio?')) return;
                volverAlInicio();
              }}
            />
            <ol className="grid grid-cols-5 gap-2" aria-label="Pasos">
              {PASOS.map((nombre, i) => (
                <li key={nombre} className="min-w-0">
                  <div className={`h-1.5 rounded-full ${i <= paso ? 'bg-primary' : 'bg-muted-foreground/20'}`} />
                  <p
                    className={`mt-1 truncate text-xs ${i === paso ? 'font-medium text-foreground' : 'text-muted-foreground'}`}
                    aria-current={i === paso ? 'step' : undefined}
                  >
                    {nombre}
                  </p>
                </li>
              ))}
            </ol>

            {errores.length > 0 && (
              <div role="alert" className="rounded-md border border-destructive/50 bg-destructive/5 p-3 text-sm">
                <p className="mb-1 flex items-center gap-2 font-medium text-destructive">
                  <AlertTriangle className="h-4 w-4" /> Revisa esto antes de seguir
                </p>
                <ul className="list-disc space-y-0.5 pl-5">
                  {errores.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            )}

            <section className="space-y-5 rounded-lg border bg-background p-4 sm:p-6">
              {paso === 0 && (
                <>
                  <PasoRepresentante
                    rep={rep}
                    onChange={setRep}
                    cuenta={conSesion}
                    cedulaFija={conSesion && Boolean(misDatos.data?.representante.cedula)}
                  />
                  {pistaCuenta !== undefined && !conSesion && (
                    <AccesoCuenta pista={pistaCuenta} onEntrar={() => setModo('cuenta')} />
                  )}
                </>
              )}
              {paso === 1 && (
                <PasoAlumnos
                  alumnos={alumnos}
                  onChange={setAlumnos}
                  formulario={formulario.data}
                  rep={rep}
                  hijos={conSesion ? (misDatos.data?.hijos ?? []) : null}
                />
              )}
              {paso === 2 && (
                <PasoSalud
                  alumnos={alumnos}
                  onChange={setAlumnos}
                  formulario={formulario.data}
                  rep={rep}
                  aceptaDatos={acepta.autorizacion_datos}
                  onAceptaDatos={(v) => setAcepta((a) => ({ ...a, autorizacion_datos: v }))}
                />
              )}
              {paso === 3 && (
                <PasoDocumentos
                  formulario={formulario.data}
                  rep={rep}
                  alumnos={alumnos}
                  cobro={cotizacion.data}
                  acepta={acepta}
                  onAcepta={(t, v) => setAcepta((a) => ({ ...a, [t]: v }))}
                />
              )}
              {paso === 4 && (
                <PasoPago
                  cuentaBancaria={formulario.data.cuenta_bancaria}
                  vista={vista}
                  preparando={preparando}
                  onArchivo={elegirComprobante}
                  alumnos={alumnos}
                  cobro={cotizacion.data}
                  cargandoCobro={cotizacion.isFetching}
                  cuenta={conSesion}
                  meses={mesesDeInicio}
                  mesInicio={mesInicio}
                  onMesInicio={setMesInicio}
                />
              )}
            </section>

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
              {paso > 0 ? (
                <Button variant="outline" className="h-12 sm:h-10" onClick={() => irA(paso - 1)} disabled={enviando}>
                  <ArrowLeft className="mr-2 h-4 w-4" /> Atrás
                </Button>
              ) : (
                <span />
              )}
              {paso < PASOS.length - 1 ? (
                <Button
                  className="h-12 sm:h-10"
                  onClick={() => void siguiente()}
                  disabled={(paso === 3 && A_ACEPTAR.some(([t]) => !acepta[t])) || comprobandoCedula}
                >
                  {comprobandoCedula ? 'Comprobando…' : 'Continuar'} <ArrowRight className="ml-2 h-4 w-4" />
                </Button>
              ) : (
                <Button className="h-12 sm:h-10" onClick={enviar} disabled={enviando || preparando || !comprobante}>
                  {enviando ? 'Enviando…' : 'Enviar inscripción'}
                </Button>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

// ---------------------------------------------------------------------------

/** La salida a la puerta de /inscripcion ("primera vez", "ya inscribí", "pagar mensualidad"). */
const VolverAlInicio = ({ onClick }: { onClick: () => void }) => (
  <Button type="button" variant="ghost" className="h-12 sm:h-10" onClick={onClick}>
    <ArrowLeft className="mr-2 h-4 w-4" /> Volver al inicio
  </Button>
);

const Aviso = ({ titulo, children }: { titulo: string; children: React.ReactNode }) => (
  <div className="rounded-lg border bg-background p-6 text-center">
    <p className="text-lg font-semibold">{titulo}</p>
    <p className="mt-2 text-sm text-muted-foreground">{children}</p>
  </div>
);

const Campo = ({
  id,
  etiqueta,
  ayuda,
  children,
}: {
  id: string;
  etiqueta: string;
  ayuda?: string;
  children: React.ReactNode;
}) => (
  <div className="space-y-1.5">
    <Label htmlFor={id}>{etiqueta}</Label>
    {children}
    {ayuda && <p className="text-xs text-muted-foreground">{ayuda}</p>}
  </div>
);

const Texto = ({
  id,
  etiqueta,
  ayuda,
  valor,
  onChange,
  ...resto
}: {
  id: string;
  etiqueta: string;
  ayuda?: string;
  valor: string;
  onChange: (v: string) => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'id'>) => (
  <Campo id={id} etiqueta={etiqueta} ayuda={ayuda}>
    <Input id={id} value={valor} onChange={(e) => onChange(e.target.value)} className="h-11" {...resto} />
  </Campo>
);

const PasoRepresentante = ({
  rep,
  onChange,
  cuenta,
  cedulaFija,
}: {
  rep: Representante;
  onChange: (r: Representante) => void;
  /** Entró con su cuenta: el correo es el de la cuenta (se cambia en Perfil). */
  cuenta: boolean;
  /** Su cuenta ya tiene cédula: no se cambia desde aquí. */
  cedulaFija: boolean;
}) => {
  const poner = (campo: 'nombre' | 'cedula' | 'correo' | 'telefono') => (v: string) =>
    onChange({ ...rep, [campo]: v });
  const ponerFactura = (campo: keyof Representante['factura']) => (v: string) =>
    onChange({ ...rep, factura: { ...rep.factura, [campo]: v } });
  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">Tus datos</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {cuenta
            ? 'Revisa tus datos: si algo cambió, corrígelo y se actualizará al aprobar la inscripción.'
            : 'Eres el representante legal: con estos datos se crea tu cuenta en la plataforma.'}
        </p>
      </div>
      <Texto id="rep-nombre" etiqueta="Nombres y apellidos" valor={rep.nombre} onChange={poner('nombre')} autoComplete="name" />
      <Texto
        id="rep-cedula"
        etiqueta="Cédula"
        ayuda={
          cedulaFija
            ? 'Es la de tu cuenta.'
            : 'Su cédula será su contraseña para entrar a la plataforma. Podrás cambiarla después.'
        }
        disabled={cedulaFija}
        valor={rep.cedula}
        onChange={(v) => poner('cedula')(soloNumeros(v))}
        autoComplete="off"
        inputMode="numeric"
        maxLength={10}
      />
      <Texto
        id="rep-correo"
        etiqueta="Correo electrónico"
        ayuda={
          cuenta
            ? 'Es el de tu cuenta: se cambia desde tu Perfil en la plataforma.'
            : 'Aquí te llegará el aviso cuando se apruebe la inscripción.'
        }
        disabled={cuenta}
        valor={rep.correo}
        onChange={poner('correo')}
        type="email"
        autoComplete="email"
      />
      <Texto
        id="rep-telefono"
        etiqueta="Teléfono"
        valor={rep.telefono}
        onChange={(v) => poner('telefono')(soloNumeros(v))}
        type="tel"
        inputMode="numeric"
        maxLength={15}
        autoComplete="tel"
      />

      <div className="space-y-4 border-t pt-5">
        <h2 className="font-semibold">Facturación</h2>
        <div className="flex min-h-11 items-center justify-between gap-3">
          <Label htmlFor="factura-propia">La factura va a mi nombre, con mi cédula y mi correo</Label>
          <Switch
            id="factura-propia"
            checked={rep.facturaPropia}
            onCheckedChange={(v) => onChange({ ...rep, facturaPropia: v })}
          />
        </div>
        {!rep.facturaPropia && (
          <>
            <Texto id="fac-nombre" etiqueta="Nombres y apellidos para factura" valor={rep.factura.nombre} onChange={ponerFactura('nombre')} />
            <Texto
              id="fac-id"
              etiqueta="Cédula o RUC"
              valor={rep.factura.identificacion}
              onChange={ponerFactura('identificacion')}
              maxLength={20}
            />
            <Texto
              id="fac-correo"
              etiqueta="Correo electrónico para factura"
              valor={rep.factura.correo}
              onChange={ponerFactura('correo')}
              type="email"
            />
          </>
        )}
        <Texto id="fac-direccion" etiqueta="Dirección para factura" valor={rep.factura.direccion} onChange={ponerFactura('direccion')} autoComplete="street-address" />
      </div>
    </>
  );
};

const PasoAlumnos = ({
  alumnos,
  onChange,
  formulario,
  rep,
  hijos,
}: {
  alumnos: Alumno[];
  onChange: (a: Alumno[]) => void;
  formulario: Formulario;
  rep: Representante;
  /** Con sesión: sus hijos, para añadirles disciplinas (§9). null sin sesión. */
  hijos: HijoDelRepresentante[] | null;
}) => {
  const cambiar = (clave: number, cambios: Partial<Alumno>) =>
    onChange(alumnos.map((a) => (a.clave === clave ? { ...a, ...cambios } : a)));

  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">Alumnos</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {hijos
            ? 'Añade disciplinas a uno de tus hijos o inscribe a otro. Cada uno tendrá sus propios documentos.'
            : 'Si inscribes a más de un hijo, agrégalos aquí. Cada uno tendrá sus propios documentos.'}
        </p>
      </div>

      {hijos && (
        <MisHijos
          hijos={hijos}
          elegidos={alumnos.map((a) => a.nino_id).filter((id): id is number => id !== null)}
          onElegir={(h) => onChange([...alumnos, alumnoDeHijo(h)])}
        />
      )}

      {alumnos.map((a, i) => (
        <FichaAlumno
          key={a.clave}
          alumno={a}
          numero={alumnos.length > 1 ? i + 1 : null}
          formulario={formulario}
          rep={rep}
          onChange={(c) => cambiar(a.clave, c)}
          onQuitar={
            alumnos.length > 1 || hijos
              ? () => onChange(alumnos.filter((x) => x.clave !== a.clave))
              : null
          }
        />
      ))}

      {alumnos.length < 8 && (
        <Button variant="outline" className="h-11 w-full" onClick={() => onChange([...alumnos, alumnoVacio()])}>
          <Plus className="mr-2 h-4 w-4" /> {hijos ? 'Inscribir a otro hijo' : 'Agregar otro alumno'}
        </Button>
      )}
    </>
  );
};

const FichaAlumno = ({
  alumno,
  numero,
  formulario,
  rep,
  onChange,
  onQuitar,
}: {
  alumno: Alumno;
  numero: number | null;
  formulario: Formulario;
  rep: Representante;
  onChange: (c: Partial<Alumno>) => void;
  onQuitar: (() => void) | null;
}) => {
  const id = (campo: string) => `alumno-${alumno.clave}-${campo}`;
  const colegio = formulario.colegios.find((c) => String(c.col_id) === alumno.col_id);

  const curso = alumno.catninograd_id ? Number(alumno.catninograd_id) : null;

  /**
   * Las de su curso, agrupadas por actividad: "Fútbol" con sus grupos, cada
   * uno con sus días. Sin curso elegido no se enseña ninguna. Las que ya
   * tiene activas salen siempre, aunque ya no sean de su curso (se le cambió
   * el curso o a la disciplina se le quitó): cuentan para el máximo y, si no
   * se vieran, el tope no se entendería.
   */
  const porActividad = useMemo(() => {
    const grupos = new Map<string, DisciplinaOfertada[]>();
    if (curso === null) return [];
    for (const d of colegio?.disciplinas ?? []) {
      const activa = alumno.activas.some((a) => a.colacthor_id === d.colacthor_id);
      if (!activa && !esParaCurso(d.grados, curso)) continue;
      grupos.set(d.actividad, [...(grupos.get(d.actividad) ?? []), d]);
    }
    return [...grupos.entries()];
  }, [colegio, curso, alumno.activas]);

  /** Activas que el colegio ya no ofrece: no tienen casilla, pero se nombran. */
  const activasFuera = alumno.activas.filter(
    (a) => !(colegio?.disciplinas ?? []).some((d) => d.colacthor_id === a.colacthor_id),
  );

  /** Al cambiar de curso se sueltan las elegidas que no son para el nuevo. */
  const cambiarCurso = (v: string) =>
    onChange({
      catninograd_id: v,
      disciplinas: alumno.disciplinas.filter((id) => {
        const d = colegio?.disciplinas.find((x) => x.colacthor_id === id);
        return !d || esParaCurso(d.grados, Number(v));
      }),
    });

  const maximo = formulario.max_disciplinas;
  // Las que ya tiene activas cuentan para el máximo y para los cruces (§9).
  const yaActiva = (id: number) => alumno.activas.some((a) => a.colacthor_id === id);
  const elegidas = [
    ...alumno.activas,
    ...(colegio?.disciplinas ?? []).filter((d) => alumno.disciplinas.includes(d.colacthor_id)),
  ];
  /**
   * Por qué no se puede marcar una: ya la tiene, el tope por alumno o un
   * cruce de horario con una elegida. El backend lo comprueba igual; aquí se
   * explica antes.
   */
  const bloqueo = (d: DisciplinaOfertada): string | null => {
    if (yaActiva(d.colacthor_id)) return 'Ya inscrito';
    if (alumno.disciplinas.includes(d.colacthor_id)) return null;
    if (alumno.disciplinas.length + alumno.activas.length >= maximo) {
      return `Ya tiene ${maximo}, el máximo`;
    }
    for (const otra of elegidas) {
      const dia = diaDeCruce(d.horarios, otra.horarios);
      if (dia) return `Se cruza con ${otra.actividad} el ${dia.toLowerCase()}`;
    }
    return null;
  };

  const alternar = (colacthorId: number, marcado: boolean) =>
    onChange({
      disciplinas: marcado
        ? [...alumno.disciplinas, colacthorId]
        : alumno.disciplinas.filter((d) => d !== colacthorId),
    });

  return (
    <div className="space-y-4 rounded-md border p-3 sm:p-4">
      {(numero !== null || onQuitar) && (
        <div className="flex items-center justify-between">
          <p className="font-medium">
            {alumno.nino_id !== null ? alumno.nombre || 'Tu hijo' : numero !== null ? `Alumno ${numero}` : 'Alumno'}
          </p>
          {onQuitar && (
            <Button variant="ghost" size="sm" onClick={onQuitar} className="text-destructive">
              <Trash2 className="mr-1 h-4 w-4" /> Quitar
            </Button>
          )}
        </div>
      )}

      <Texto id={id('nombre')} etiqueta="Nombres y apellidos del estudiante" valor={alumno.nombre} onChange={(v) => onChange({ nombre: v })} autoComplete="off" />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Campo id={id('nacimiento')} etiqueta="Fecha de nacimiento">
          <Input
            id={id('nacimiento')}
            type="date"
            max={hoyEc()}
            value={alumno.fecha_nacimiento}
            onChange={(e) => onChange({ fecha_nacimiento: e.target.value })}
            className="h-11"
          />
        </Campo>
        <Campo id={id('parentesco')} etiqueta="Tú eres su…">
          <Select value={alumno.parentesco} onValueChange={(v) => onChange({ parentesco: v })}>
            <SelectTrigger id={id('parentesco')} className="h-11">
              <SelectValue placeholder="Elige" />
            </SelectTrigger>
            <SelectContent>
              {formulario.parentescos.map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Campo>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6rem]">
        <Campo id={id('colegio')} etiqueta="Colegio">
          <Select
            value={alumno.col_id}
            onValueChange={(v) => onChange({ col_id: v, disciplinas: [] })}
            disabled={alumno.colFijo}
          >
            <SelectTrigger id={id('colegio')} className="h-11">
              <SelectValue placeholder="Elige el colegio" />
            </SelectTrigger>
            <SelectContent>
              {formulario.colegios.map((c) => (
                <SelectItem key={c.col_id} value={String(c.col_id)}>
                  {c.col_nombre}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Campo>
        <Campo id={id('grado')} etiqueta="Curso">
          <Select value={alumno.catninograd_id} onValueChange={cambiarCurso}>
            <SelectTrigger id={id('grado')} className="h-11">
              <SelectValue placeholder="Elige el curso" />
            </SelectTrigger>
            <SelectContent>
              {formulario.grados.map((g) => (
                <SelectItem key={g.catninograd_id} value={String(g.catninograd_id)}>
                  {g.catninograd_nombre}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Campo>
        {/* Paralelo (0048): una sola letra, siempre en mayúscula. */}
        <Campo id={id('paralelo')} etiqueta="Paralelo">
          <Input
            id={id('paralelo')}
            value={alumno.paralelo ?? ''}
            onChange={(e) => onChange({ paralelo: limpiarParalelo(e.target.value) })}
            placeholder="A"
            maxLength={1}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            inputMode="text"
            aria-describedby={id('paralelo-ayuda')}
            className="h-11 text-center text-lg font-semibold uppercase"
          />
          <span id={id('paralelo-ayuda')} className="sr-only">
            Una letra, por ejemplo A
          </span>
        </Campo>
      </div>

      {colegio && curso === null && (
        <p className="border-t pt-5 text-sm text-muted-foreground">
          Elige el curso para ver las disciplinas disponibles.
        </p>
      )}

      {colegio && curso !== null && (
        <section className="space-y-3 border-t pt-5">
          <h2 className="font-semibold">
            Disciplina contratada{' '}
            <span className="text-sm font-normal text-muted-foreground">
              · {dinero(colegio.precio)} al mes más IVA, cada una
            </span>
          </h2>
          <p className="text-sm text-muted-foreground">
            Puedes elegir hasta {maximo} {maximo === 1 ? 'disciplina' : 'disciplinas'}, sin que sus
            horarios se crucen. Cada una incluye todos sus días.
          </p>
          {activasFuera.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Ya inscrito en:{' '}
              {activasFuera.map((a) => `${a.actividad} (${horarioLargo(a.horarios)})`).join(', ')}
            </p>
          )}
          {porActividad.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No hay disciplinas para este curso en {colegio.col_nombre}.
            </p>
          )}
          {porActividad.map(([actividad, horarios]) => (
            <div key={actividad} className="rounded-md bg-muted/40 p-3">
              <p className="mb-2 text-sm font-medium">{actividad}</p>
              <div className="space-y-1">
                {horarios.map((d) => {
                  const cid = id(`disc-${d.colacthor_id}`);
                  const motivo = bloqueo(d);
                  return (
                    <label
                      key={d.colacthor_id}
                      htmlFor={cid}
                      className={`flex min-h-11 items-center gap-3 rounded px-1 ${motivo ? 'cursor-not-allowed' : 'cursor-pointer'}`}
                    >
                      <Checkbox
                        id={cid}
                        checked={alumno.disciplinas.includes(d.colacthor_id) || yaActiva(d.colacthor_id)}
                        disabled={motivo !== null}
                        onCheckedChange={(v) => alternar(d.colacthor_id, v === true)}
                      />
                      <span className={`min-w-0 text-sm ${motivo ? 'text-muted-foreground' : ''}`}>
                        <span className="break-words">{horarioLargo(d.horarios)}</span>
                        {motivo && <span className="block text-xs">{motivo}</span>}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="space-y-3 border-t pt-5">
        <h2 className="font-semibold">Contacto alterno de emergencia</h2>
        <Texto id={id('em-nombre')} etiqueta="Nombres y apellidos" valor={alumno.emergencia.nombre} onChange={(v) => onChange({ emergencia: { ...alumno.emergencia, nombre: v } })} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Texto id={id('em-relacion')} etiqueta="Relación con el menor" valor={alumno.emergencia.relacion} onChange={(v) => onChange({ emergencia: { ...alumno.emergencia, relacion: v } })} />
          <Texto
            id={id('em-telefono')}
            etiqueta="Teléfono"
            type="tel"
            inputMode="numeric"
            maxLength={15}
            valor={alumno.emergencia.telefono}
            onChange={(v) => onChange({ emergencia: { ...alumno.emergencia, telefono: soloNumeros(v) } })}
          />
        </div>
      </section>

      <section className="space-y-3 border-t pt-5">
        <h2 className="font-semibold">Retiro del menor y transporte</h2>
        <div className="flex min-h-11 items-center justify-between gap-3">
          <Label htmlFor={id('yo-retiro')}>Yo retiraré al menor</Label>
          <Switch
            id={id('yo-retiro')}
            checked={alumno.yo_retiro}
            onCheckedChange={(v) => onChange({ yo_retiro: v })}
          />
        </div>
        {(() => {
          // Con "Yo retiraré al menor" salen sus datos, sin poder cambiarlos.
          const r = alumno.yo_retiro
            ? { nombre: rep.nombre, cedula: rep.cedula, relacion: alumno.parentesco, telefono: rep.telefono }
            : alumno.retiro;
          const poner = (campo: keyof Alumno['retiro']) => (v: string) =>
            onChange({ retiro: { ...alumno.retiro, [campo]: campo === 'telefono' ? soloNumeros(v) : v } });
          return (
            <>
              <Texto id={id('re-nombre')} etiqueta="Persona autorizada para retirar al menor" valor={r.nombre} onChange={poner('nombre')} disabled={alumno.yo_retiro} />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Texto id={id('re-cedula')} etiqueta="Cédula / identificación" maxLength={20} valor={r.cedula} onChange={poner('cedula')} disabled={alumno.yo_retiro} />
                <Texto id={id('re-relacion')} etiqueta="Relación con el menor" valor={r.relacion} onChange={poner('relacion')} disabled={alumno.yo_retiro} />
                <Texto
                  id={id('re-telefono')}
                  etiqueta="Teléfono"
                  type="tel"
                  inputMode="numeric"
                  maxLength={15}
                  valor={r.telefono}
                  onChange={poner('telefono')}
                  disabled={alumno.yo_retiro}
                />
              </div>
            </>
          );
        })()}
        <Campo id={id('modalidad')} etiqueta="Modalidad de salida / recorrido">
          <RadioGroup
            id={id('modalidad')}
            value={alumno.modalidad_salida}
            onValueChange={(v) => onChange({ modalidad_salida: v as ModalidadSalida })}
            className="flex flex-wrap gap-x-6 gap-y-2"
          >
            {(
              [
                ['escolar', 'Transporte escolar'],
                ['privado', 'Transporte privado'],
              ] as const
            ).map(([valor, texto]) => (
              <label key={valor} htmlFor={id(`mod-${valor}`)} className="flex min-h-11 cursor-pointer items-center gap-2">
                <RadioGroupItem id={id(`mod-${valor}`)} value={valor} />
                <span className="text-sm">{texto}</span>
              </label>
            ))}
          </RadioGroup>
        </Campo>
        <Campo id={id('detalle-retiro')} etiqueta="Detalle del recorrido, ruta o instrucciones de retiro (opcional)">
          <Textarea
            id={id('detalle-retiro')}
            value={alumno.detalle_retiro}
            onChange={(e) => onChange({ detalle_retiro: e.target.value })}
            maxLength={500}
          />
        </Campo>
      </section>

      <section className="space-y-3 border-t pt-5">
        <h2 className="font-semibold">Observaciones extra (opcional)</h2>
        <Campo id={id('observacion')} etiqueta="Cualquier cosa que debamos saber del alumno y no esté arriba">
          <Textarea
            id={id('observacion')}
            value={alumno.observacion_extra}
            onChange={(e) => onChange({ observacion_extra: e.target.value })}
            maxLength={1000}
          />
        </Campo>
      </section>
    </div>
  );
};

/**
 * Las fichas de salud y de imagen. Las preguntas y las casillas salen del
 * texto publicado de cada documento: si Activa cambia la redacción, aquí
 * cambia también.
 */
const PasoSalud = ({
  alumnos,
  onChange,
  formulario,
  rep,
  aceptaDatos,
  onAceptaDatos,
}: {
  alumnos: Alumno[];
  onChange: (a: Alumno[]) => void;
  formulario: Formulario;
  rep: Representante;
  aceptaDatos: boolean;
  onAceptaDatos: (v: boolean) => void;
}) => {
  const [politica, setPolitica] = useState(false);
  const autorizacion = formulario.documentos.autorizacion_datos?.doc_contenido;
  const bloquesDatos = autorizacion ? analizar(autorizacion) : [];
  const introDatos = bloquesDatos.flatMap((b) => (b.t === 'parrafo' ? [b.texto] : []));
  const enlacePolitica =
    bloquesDatos.flatMap((b) => (b.t === 'politica' ? [b.texto] : []))[0] ??
    'Ver Política de Tratamiento y Protección de Datos Personales';
  const casillaDatos =
    textoDeCasilla(autorizacion, 'acepta') ?? 'Autorizo el tratamiento de mis datos personales y los del menor.';
  const docPolitica = formulario.documentos.politica!;
  const cambiar = (clave: number, cambios: Partial<Alumno>) =>
    onChange(alumnos.map((a) => (a.clave === clave ? { ...a, ...cambios } : a)));
  const medicos = formulario.documentos.datos_medicos?.doc_contenido;
  const imagen = formulario.documentos.imagen?.doc_contenido;
  const pregunta = textoDeSalud(medicos) ?? '¿Existe alguna condición de salud que debamos conocer?';
  const autoriza = textoDeCasilla(medicos, 'autoriza') ?? 'Autorizo el tratamiento de esta información de salud.';
  const introImagen = imagen
    ? analizar(imagen).filter((b) => b.t === 'parrafo').map((b) => (b.t === 'parrafo' ? b.texto : ''))
    : [];
  const permisos: Array<[keyof PermisosImagen, string]> = [
    ['familias', textoDeCasilla(imagen, 'familias') ?? 'Compartir con las familias del grupo'],
    ['redes', textoDeCasilla(imagen, 'redes') ?? 'Publicar en redes sociales'],
    ['promocional', textoDeCasilla(imagen, 'promocional') ?? 'Material promocional'],
  ];

  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">Salud, imagen y tratamiento de datos</h1>
        <p className="mt-1 text-sm text-muted-foreground">Salud e imagen, por cada alumno.</p>
      </div>
      {alumnos.map((a, i) => {
        const id = (c: string) => `salud-${a.clave}-${c}`;
        return (
          <div key={a.clave} className="space-y-5 rounded-md border p-3 sm:p-4">
            {alumnos.length > 1 && <p className="font-medium">{a.nombre.trim() || `Alumno ${i + 1}`}</p>}

            <section className="space-y-3">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Información de salud</h2>
              <p className="text-sm">{pregunta}</p>
              <RadioGroup
                value={a.salud_tiene}
                onValueChange={(v) => cambiar(a.clave, { salud_tiene: v as 'no' | 'si' })}
                className="flex flex-wrap gap-x-6 gap-y-2"
              >
                {(
                  [
                    ['no', 'No'],
                    ['si', 'Sí'],
                  ] as const
                ).map(([valor, texto]) => (
                  <label key={valor} htmlFor={id(valor)} className="flex min-h-11 cursor-pointer items-center gap-2">
                    <RadioGroupItem id={id(valor)} value={valor} />
                    <span className="text-sm">{texto}</span>
                  </label>
                ))}
              </RadioGroup>
              {a.salud_tiene === 'si' && (
                <Campo id={id('detalle')} etiqueta="Especifique">
                  <Textarea
                    id={id('detalle')}
                    value={a.salud_detalle}
                    onChange={(e) => cambiar(a.clave, { salud_detalle: e.target.value })}
                    maxLength={1000}
                  />
                </Campo>
              )}
              {a.salud_tiene && (
                <>
                  <label htmlFor={id('autoriza')} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border p-3">
                    <Checkbox
                      id={id('autoriza')}
                      checked={a.salud_autoriza}
                      onCheckedChange={(v) => cambiar(a.clave, { salud_autoriza: v === true })}
                      className="mt-0.5"
                    />
                    <span className="text-sm">{autoriza}</span>
                  </label>
                  <p className="text-xs text-muted-foreground">
                    Esta información será de acceso restringido y solo se compartirá con la institución
                    educativa, personal médico o servicios de emergencia cuando sea necesario para proteger al
                    menor.
                  </p>
                </>
              )}
            </section>

            <section className="space-y-3 border-t pt-4">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Uso de imagen</h2>
              {introImagen.map((t) => (
                <p key={t} className="text-sm text-muted-foreground">
                  {t}
                </p>
              ))}
              {permisos.map(([clave, texto]) => (
                <label key={clave} htmlFor={id(`img-${clave}`)} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border p-3">
                  <Checkbox
                    id={id(`img-${clave}`)}
                    checked={a.imagen[clave]}
                    onCheckedChange={(v) => cambiar(a.clave, { imagen: { ...a.imagen, [clave]: v === true } })}
                    className="mt-0.5"
                  />
                  <span className="text-sm">{texto}</span>
                </label>
              ))}
            </section>
          </div>
        );
      })}

      <section className="space-y-3 rounded-md border p-3 sm:p-4">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Tratamiento de datos personales
        </h2>
        {introDatos.map((t) => (
          <p key={t} className="text-sm text-muted-foreground">
            {t}
          </p>
        ))}
        <label htmlFor="acepta-datos" className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border p-3">
          <Checkbox
            id="acepta-datos"
            checked={aceptaDatos}
            onCheckedChange={(v) => onAceptaDatos(v === true)}
            className="mt-0.5"
          />
          <span className="text-sm">
            {casillaDatos}
            {alumnos.length > 1 ? ` (para los ${alumnos.length} alumnos)` : ''}
          </span>
        </label>
        <button
          type="button"
          onClick={() => setPolitica(true)}
          className="text-left text-sm text-primary underline underline-offset-2"
        >
          {enlacePolitica}
        </button>
      </section>

      <Dialog open={politica} onOpenChange={setPolitica}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{NOMBRE_DOCUMENTO.politica}</DialogTitle>
            <DialogDescription>Versión {docPolitica.doc_version}</DialogDescription>
          </DialogHeader>
          <DocumentoVista
            tipo="politica"
            titulo={docPolitica.doc_titulo}
            contenido={docPolitica.doc_contenido}
            datos={datosDocumento(rep, alumnos[0]!, formulario, undefined)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
};

/**
 * Para leer y confirmar: una tarjeta por documento, ya lleno, que se abre en
 * una ventana. Salud, imagen y tratamiento de datos ya se contestaron en el
 * paso anterior; aquí solo se aceptan la ficha, el contrato y la política
 * (decisión del cliente, 2026-10-05).
 */
const PasoDocumentos = ({
  formulario,
  rep,
  alumnos,
  acepta,
  onAcepta,
  cobro,
}: {
  formulario: Formulario;
  rep: Representante;
  alumnos: Alumno[];
  acepta: Record<TipoDocumento, boolean>;
  onAcepta: (t: TipoDocumento, v: boolean) => void;
  cobro: Cobro | undefined;
}) => {
  const [claveAlumno, setClaveAlumno] = useState(alumnos[0]?.clave ?? 0);
  const [abierto, setAbierto] = useState<TipoDocumento | null>(null);
  const indice = Math.max(0, alumnos.findIndex((a) => a.clave === claveAlumno));
  const alumno = alumnos[indice]!;
  const datos = datosDocumento(rep, alumno, formulario, cobro?.alumnos[indice]);
  const doc = abierto ? documentoPara(formulario, Number(alumno.col_id) || null, abierto) : undefined;
  const varios = alumnos.length > 1 ? ` (para los ${alumnos.length} alumnos)` : '';

  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">Documentos</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Están llenos con lo que escribiste. Toca cada uno para leerlo y acepta al final.
        </p>
      </div>

      {alumnos.length > 1 && (
        <Campo id="docs-alumno" etiqueta="Documentos de">
          <Select value={String(alumno.clave)} onValueChange={(v) => setClaveAlumno(Number(v))}>
            <SelectTrigger id="docs-alumno" className="h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {alumnos.map((a, i) => (
                <SelectItem key={a.clave} value={String(a.clave)}>
                  {a.nombre.trim() || `Alumno ${i + 1}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Campo>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {TIPOS_DOCUMENTO.map((tipo) => (
          <button
            key={tipo}
            type="button"
            onClick={() => setAbierto(tipo)}
            className="flex min-h-14 items-center gap-3 rounded-md border p-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <FileText className="h-5 w-5 flex-shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{NOMBRE_DOCUMENTO[tipo]}</span>
              <span className="block text-xs text-muted-foreground">Toca para leerlo</span>
            </span>
          </button>
        ))}
      </div>

      <div className="space-y-2 border-t pt-5">
        {A_ACEPTAR.map(([tipo, texto]) => (
          <label
            key={tipo}
            htmlFor={`acepta-${tipo}`}
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border p-3"
          >
            <Checkbox
              id={`acepta-${tipo}`}
              checked={acepta[tipo]}
              onCheckedChange={(v) => onAcepta(tipo, v === true)}
              className="mt-0.5"
            />
            <span className="text-sm">
              {texto.replace(/\.$/, '')}
              {varios}.
            </span>
          </label>
        ))}
      </div>

      <Dialog open={abierto !== null} onOpenChange={(v) => !v && setAbierto(null)}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{abierto ? NOMBRE_DOCUMENTO[abierto] : ''}</DialogTitle>
            <DialogDescription>
              {alumnos.length > 1 ? `De ${alumno.nombre.trim() || 'este alumno'}` : 'Lleno con tus datos'}
            </DialogDescription>
          </DialogHeader>
          {abierto && doc && (
            <DocumentoVista
              tipo={abierto}
              titulo={doc.doc_titulo}
              contenido={doc.doc_contenido}
              datos={datos}
              onVerPolitica={() => setAbierto('politica')}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
};

const PasoPago = ({
  cuentaBancaria,
  vista,
  preparando,
  onArchivo,
  alumnos,
  cobro,
  cargandoCobro,
  cuenta,
  meses,
  mesInicio,
  onMesInicio,
}: {
  cuentaBancaria: string | null;
  vista: string | null;
  preparando: boolean;
  onArchivo: (f: File | undefined) => void;
  alumnos: Alumno[];
  cobro: Cobro | undefined;
  cargandoCobro: boolean;
  /** Entró con su cuenta: ya está activa, solo lo nuevo espera la aprobación. */
  cuenta: boolean;
  /** El mes en curso y el siguiente. */
  meses: string[];
  mesInicio: string;
  onMesInicio: (mes: string) => void;
}) => (
  <>
    <div>
      <h1 className="text-xl font-semibold">Pago</h1>
    </div>

    <fieldset className="space-y-2 rounded-md border p-3">
      <legend className="px-1 text-sm font-semibold">¿En qué mes empieza?</legend>
      <RadioGroup value={mesInicio} onValueChange={onMesInicio} className="grid gap-2 sm:grid-cols-2">
        {meses.map((m) => (
          <Label
            key={m}
            htmlFor={`mes-inicio-${m}`}
            className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3 font-normal has-[[data-state=checked]]:border-primary"
          >
            <RadioGroupItem id={`mes-inicio-${m}`} value={m} />
            {nombreDeMes(m)}
          </Label>
        ))}
      </RadioGroup>
      <p className="text-xs text-muted-foreground">
        Este pago es el del primer mes. Si eliges {nombreDeMes(meses[1]!)}, {alumnos.length > 1 ? 'tus hijos empiezan' : 'tu hijo empieza'} a
        entrenar en {nombreDeMes(meses[1]!).split(' ')[0]!.toLowerCase()} y {nombreDeMes(meses[0]!).split(' ')[0]!.toLowerCase()} no se
        cobra. Las mensualidades se pagan desde el mes siguiente al que elijas.
      </p>
    </fieldset>

    <div className="rounded-md border">
      {cobro ? (
        <>
          <ul className="divide-y">
            {cobro.alumnos.map((c, i) => (
              <li key={alumnos[i]?.clave ?? i} className="flex items-start justify-between gap-3 p-3 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium">{alumnos[i]?.nombre.trim() || `Alumno ${i + 1}`}</p>
                  <p className="text-muted-foreground">
                    {c.disciplinas} disciplina{c.disciplinas === 1 ? '' : 's'} × {dinero(c.precio_disciplina)}
                    {c.descuento > 0 && (
                      <>
                        {' '}
                        − {c.descuento_pct} % por hermano en {c.disciplinas_con_descuento}
                      </>
                    )}
                  </p>
                </div>
                <span className="whitespace-nowrap font-medium">{dinero(c.total)}</span>
              </li>
            ))}
          </ul>
          <dl className="space-y-1 border-t p-3 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Subtotal</dt>
              <dd>{dinero(cobro.subtotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">IVA {cobro.alumnos[0] ? `${cobro.alumnos[0].iva_pct} %` : ''}</dt>
              <dd>{dinero(cobro.iva)}</dd>
            </div>
          </dl>
          <div className="flex items-center justify-between border-t bg-muted/40 p-3">
            <span className="font-semibold">Pago Inscripción</span>
            <span className="text-lg font-bold">{dinero(cobro.total)}</span>
          </div>
        </>
      ) : (
        <p className="p-3 text-sm text-muted-foreground">
          {cargandoCobro ? 'Calculando el total…' : 'No se pudo calcular el total. Vuelve a los pasos anteriores.'}
        </p>
      )}
    </div>

    {cuentaBancaria && (
      <div className="rounded-md border bg-muted/40 p-3">
        <p className="mb-1 text-sm font-semibold">Transfiere a esta cuenta</p>
        <p className="whitespace-pre-line break-words text-sm">{cuentaBancaria}</p>
      </div>
    )}

    <p className="text-sm">
      Sube el comprobante de la transferencia del pago, por favor
      {alumnos.length > 1 ? ` (uno solo por los ${alumnos.length} alumnos)` : ''}.
    </p>
    <label
      htmlFor="comprobante"
      className="flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed p-4 text-center hover:bg-muted/40"
    >
      {vista ? (
        <img src={vista} alt="Comprobante elegido" className="max-h-72 rounded object-contain" />
      ) : (
        <>
          <ImageUp className="h-8 w-8 text-muted-foreground" />
          <span className="text-sm font-medium">{preparando ? 'Preparando la imagen…' : 'Toca para elegir la imagen'}</span>
        </>
      )}
      {vista && (
        <span className="text-sm text-muted-foreground">{preparando ? 'Preparando la imagen…' : 'Toca para cambiarla'}</span>
      )}
    </label>
    <input
      id="comprobante"
      type="file"
      accept="image/*"
      className="sr-only"
      onChange={(e) => {
        void onArchivo(e.target.files?.[0]);
        e.target.value = '';
      }}
    />

    <p className="text-xs text-muted-foreground">
      {cuenta
        ? 'Al enviar, la inscripción queda en revisión. Tu cuenta y lo que tus hijos ya tienen siguen igual: las disciplinas nuevas (y el hijo nuevo, si inscribes a otro) se suman cuando la aprobemos.'
        : 'Al enviar, tu inscripción queda en revisión. No se crea tu cuenta hasta que la aprobemos.'}
    </p>
  </>
);

const Exito = ({ resultado, correo, cuenta }: { resultado: EnvioRecibido; correo: string; cuenta: boolean }) => (
  <div className="space-y-5 rounded-lg border bg-background p-6">
    <div className="text-center">
      <CheckCircle2 className="mx-auto h-12 w-12 text-primary" />
      <h1 className="mt-3 text-xl font-semibold">¡Inscripción enviada!</h1>
    </div>
    <div className="space-y-2 text-sm">
      <p>
        Vamos a revisar tus datos y el comprobante. Cuando la aprobemos te llegará un correo a{' '}
        <strong className="break-all">{correo}</strong> con los documentos aprobados.
      </p>
      {cuenta ? (
        <p>Entra a la plataforma con tu cuenta de siempre.</p>
      ) : (
        <p>
          Si es tu primera inscripción, tu contraseña será tu <strong>número de cédula</strong>, tal
          como lo escribiste.
        </p>
      )}
    </div>
    {resultado.paquetes.some((c) => c.url) && (
      <div className="space-y-2">
        <p className="text-sm font-medium">Puedes descargar una copia de los documentos:</p>
        {resultado.paquetes.map(
          (c) =>
            c.url && (
              <Button key={c.alumno} variant="outline" className="h-11 w-full" asChild>
                <a href={c.url} target="_blank" rel="noreferrer">
                  <Download className="mr-2 h-4 w-4" /> Documentos de {c.alumno}
                </a>
              </Button>
            ),
        )}
      </div>
    )}
  </div>
);

export default Inscripcion;
