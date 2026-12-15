import { useCallback, useEffect, useMemo, useState } from 'react';
import { ESTADO_ASISTENCIA } from '@/api/asistencias';
import { horaEcAhora } from '@/lib/fecha';

/**
 * El borrador de una sesión: lo que hay en pantalla antes de guardar.
 *
 * Lo usan las dos pantallas —alumnos y entrenadores— porque la mecánica es la
 * misma y en el sistema viejo estaba escrita dos veces, en
 * `AsistenciasEntrenadores.tsx` (743 líneas) y en `AttendanceChildrenTable`,
 * ya con diferencias entre ellas.
 *
 * Qué resuelve:
 *
 * - **Campos condicionales.** Al pasar a Tarde se autorrellena la hora con la
 *   del momento (Ecuador) y se limpia el motivo; al pasar a Justificado se
 *   limpia la hora; con Presente o Ausente se limpian los dos. Es la misma
 *   regla que valida el backend y que defiende el CHECK de la migración 0010.
 * - **Qué está sucio.** Se compara contra lo que vino del servidor, no contra
 *   un `hasChanges` que hubiera que ir manteniendo a mano fila a fila.
 * - **Qué está incompleto.** Tarde sin hora o Justificado sin motivo: el botón
 *   de guardar lo dice antes de mandar nada.
 *
 * El borrador se reinicia solo cuando cambia la sesión (`firma`), no en cada
 * refresco: guardar devuelve la lista nueva y no debe borrar lo que el usuario
 * esté escribiendo en ese momento.
 */

export interface FilaOriginal {
  /** Identificador estable de la fila: `nino_id` o `tipo:id`. */
  clave: string;
  asisest_id: number | null;
  hora_tarde: string | null;
  razon: string | null;
  /**
   * Mensualidad atrasada (2026-11-16): el borrador nace en Ausente y no se
   * puede cambiar. Al guardar se manda como cualquier otro cambio.
   */
  bloqueada?: boolean;
}

export interface Borrador {
  asisest_id: number | null;
  hora: string;
  razon: string;
}

export interface EnvioFila {
  clave: string;
  marca: Borrador;
}

export interface UsoBorrador {
  marcas: Record<string, Borrador>;
  /** Claves con algo distinto de lo que vino del servidor. */
  sucias: string[];
  /** Claves con Tarde sin hora o Justificado sin motivo. */
  incompletas: string[];
  hayCambios: boolean;
  /**
   * Hay marcas que el usuario puso y no ha guardado. No cuenta los alumnos
   * bloqueados por mensualidad: nacen en Ausente sin que nadie los toque.
   */
  haySinGuardar: boolean;
  /**
   * Pregunta antes de tirar el borrador (cambiar de clase o de fecha). Devuelve
   * `true` si se puede seguir: no había nada sin guardar o el usuario aceptó.
   */
  confirmarDescarte: () => boolean;
  elegirEstado: (clave: string, asisest_id: number) => void;
  escribirHora: (clave: string, hora: string) => void;
  escribirRazon: (clave: string, razon: string) => void;
  /** Marca Presente **solo a quien no tiene estado todavía**. */
  presenteALosQueFaltan: () => void;
  deshacer: () => void;
  /** Lo que se manda al guardar: las filas con estado que cambiaron. */
  envio: () => EnvioFila[];
}

const AVISO_SIN_GUARDAR =
  'Tienes asistencia marcada que NO se ha guardado. Si sales ahora se pierde. ¿Salir sin guardar?';

const vacio = (fila: FilaOriginal): Borrador => ({
  asisest_id: fila.asisest_id,
  hora: fila.hora_tarde ?? '',
  razon: fila.razon ?? '',
});

const ausente: Borrador = { asisest_id: ESTADO_ASISTENCIA.AUSENTE, hora: '', razon: '' };

/** Lo que se pinta al abrir: lo guardado, salvo la fila bloqueada, que va en Ausente. */
const inicial = (fila: FilaOriginal): Borrador => (fila.bloqueada ? ausente : vacio(fila));

function desdeFilas(filas: FilaOriginal[]): Record<string, Borrador> {
  return Object.fromEntries(filas.map((fila) => [fila.clave, inicial(fila)]));
}

const comoPresente: Borrador = {
  asisest_id: ESTADO_ASISTENCIA.PRESENTE,
  hora: '',
  razon: '',
};

export function useBorradorAsistencia(filas: FilaOriginal[], firma: string): UsoBorrador {
  const [marcas, setMarcas] = useState<Record<string, Borrador>>(() => desdeFilas(filas));
  const bloqueadas = useMemo(() => new Set(filas.filter((f) => f.bloqueada).map((f) => f.clave)), [filas]);

  /**
   * Una fila que se bloquea o se desbloquea después (pagaron, o se recargó
   * la lista) vuelve a su estado inicial: Ausente si está bloqueada.
   */
  useEffect(() => {
    setMarcas((previas) => {
      let tocado = false;
      const siguientes = { ...previas };
      for (const fila of filas) {
        const actual = previas[fila.clave];
        if (fila.bloqueada && actual && actual.asisest_id !== ESTADO_ASISTENCIA.AUSENTE) {
          siguientes[fila.clave] = ausente;
          tocado = true;
        }
      }
      return tocado ? siguientes : previas;
    });
  }, [filas]);

  /**
   * `firma` es la sesión: disciplina + fecha, o colegio + fecha. Al cambiar,
   * el borrador se rehace desde cero. Las filas por sí solas no sirven de
   * disparador: llegan nuevas en cada refresco.
   */
  useEffect(() => {
    setMarcas(desdeFilas(filas));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firma]);

  /** Filas que aparecen después (un alumno recién inscrito) entran vacías. */
  useEffect(() => {
    setMarcas((previas) => {
      const faltan = filas.filter((fila) => previas[fila.clave] === undefined);
      if (faltan.length === 0) return previas;
      return { ...previas, ...desdeFilas(faltan) };
    });
  }, [filas]);

  const elegirEstado = useCallback((clave: string, asisest_id: number) => {
    if (bloqueadas.has(clave)) return;
    setMarcas((previas) => {
      const actual = previas[clave];
      if (!actual) return previas;

      /**
       * Al pasar a Tarde se pone la hora de este momento en Ecuador. El caso
       * real: el alumno estaba Ausente, llega, el entrenador lo busca y le
       * da a Tarde — la hora útil es ahora, no la que había antes. Puede
       * editarla si hace falta.
       */
      return {
        ...previas,
        [clave]: {
          asisest_id,
          hora: asisest_id === ESTADO_ASISTENCIA.TARDE ? horaEcAhora() : '',
          razon: asisest_id === ESTADO_ASISTENCIA.JUSTIFICADO ? actual.razon : '',
        },
      };
    });
  }, [bloqueadas]);

  const escribirHora = useCallback((clave: string, hora: string) => {
    setMarcas((previas) =>
      previas[clave] ? { ...previas, [clave]: { ...previas[clave], hora } } : previas,
    );
  }, []);

  const escribirRazon = useCallback((clave: string, razon: string) => {
    setMarcas((previas) =>
      previas[clave] ? { ...previas, [clave]: { ...previas[clave], razon } } : previas,
    );
  }, []);

  /**
   * "Presente a los que faltan" no pisa lo ya marcado.
   *
   * Es el patrón más usado —el 90 % viene— y en el sistema viejo borraba las
   * correcciones ya hechas, hora de llegada incluida.
   */
  const presenteALosQueFaltan = useCallback(() => {
    setMarcas((previas) => {
      const siguientes = { ...previas };
      let tocado = false;
      for (const [clave, marca] of Object.entries(previas)) {
        if (marca.asisest_id === null) {
          siguientes[clave] = comoPresente;
          tocado = true;
        }
      }
      return tocado ? siguientes : previas;
    });
  }, []);

  const deshacer = useCallback(() => setMarcas(desdeFilas(filas)), [filas]);

  const { sucias, incompletas } = useMemo(() => {
    const sucias: string[] = [];
    const incompletas: string[] = [];

    for (const fila of filas) {
      const marca = marcas[fila.clave];
      if (!marca) continue;

      const original = vacio(fila);
      if (
        marca.asisest_id !== original.asisest_id ||
        marca.hora !== original.hora ||
        marca.razon.trim() !== original.razon.trim()
      ) {
        sucias.push(fila.clave);
      }

      if (marca.asisest_id === ESTADO_ASISTENCIA.TARDE && marca.hora === '') {
        incompletas.push(fila.clave);
      }
      if (
        marca.asisest_id === ESTADO_ASISTENCIA.JUSTIFICADO &&
        marca.razon.trim().length < 3
      ) {
        incompletas.push(fila.clave);
      }
    }

    return { sucias, incompletas };
  }, [filas, marcas]);

  const haySinGuardar = useMemo(
    () => sucias.some((clave) => !bloqueadas.has(clave)),
    [sucias, bloqueadas],
  );

  const confirmarDescarte = useCallback(
    () => !haySinGuardar || window.confirm(AVISO_SIN_GUARDAR),
    [haySinGuardar],
  );

  /**
   * Con marcas sin guardar, cerrar la pestaña, recargar o pulsar un enlace del
   * menú las perdía sin decir nada (caso real: Pérez Pallares, 2026-12-09, dos
   * clases sin una sola fila en la base). La app usa `BrowserRouter`, que no
   * tiene `useBlocker`, así que los enlaces internos se interceptan aquí.
   */
  useEffect(() => {
    if (!haySinGuardar) return;

    const alCerrar = (evento: BeforeUnloadEvent) => {
      evento.preventDefault();
      evento.returnValue = '';
    };

    const alPulsarEnlace = (evento: MouseEvent) => {
      if (evento.defaultPrevented || evento.button !== 0) return;
      if (evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return;
      const enlace = (evento.target as Element | null)?.closest?.('a[href]');
      if (!(enlace instanceof HTMLAnchorElement)) return;
      if (enlace.target === '_blank' || enlace.hasAttribute('download')) return;
      const destino = new URL(enlace.href, window.location.href);
      if (destino.origin !== window.location.origin) return;
      if (destino.pathname === window.location.pathname) return;
      if (!window.confirm(AVISO_SIN_GUARDAR)) {
        evento.preventDefault();
        evento.stopPropagation();
      }
    };

    window.addEventListener('beforeunload', alCerrar);
    // En captura: corre antes que el onClick de <Link>, que es quien navega.
    document.addEventListener('click', alPulsarEnlace, true);
    return () => {
      window.removeEventListener('beforeunload', alCerrar);
      document.removeEventListener('click', alPulsarEnlace, true);
    };
  }, [haySinGuardar]);

  const envio = useCallback(
    (): EnvioFila[] => {
      const resultado: EnvioFila[] = [];
      for (const fila of filas) {
        const efectivo = marcas[fila.clave];
        if (!efectivo || efectivo.asisest_id === null) continue;

        const original = vacio(fila);
        const diferente =
          efectivo.asisest_id !== original.asisest_id ||
          efectivo.hora !== original.hora ||
          efectivo.razon.trim() !== original.razon.trim();
        if (!diferente) continue;

        resultado.push({ clave: fila.clave, marca: efectivo });
      }
      return resultado;
    },
    [filas, marcas],
  );

  return {
    marcas,
    sucias,
    incompletas,
    hayCambios: sucias.length > 0,
    haySinGuardar,
    confirmarDescarte,
    elegirEstado,
    escribirHora,
    escribirRazon,
    presenteALosQueFaltan,
    deshacer,
    envio,
  };
}
