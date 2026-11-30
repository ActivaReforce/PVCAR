
export const MODULES = [
  'dashboard',
  'usuarios',
  'representantes',
  'colegios',
  'actividades',
  'disciplinas',
  'entrenadores',
  'estudiantes',
  'evaluaciones',
  'calificaciones',
  'asistencias_estudiantes',
  'asistencias_entrenadores',
  'encuestas',
  'reportes',
  'perfil',
  'permisos',
  'inscripciones',
  'novedades',
] as const;

export type Module = typeof MODULES[number];

export const MODULE_LABELS: Record<Module, string> = {
  dashboard: 'Tablero',
  usuarios: 'Usuarios',
  representantes: 'Representantes',
  colegios: 'Colegios',
  actividades: 'Actividades',
  disciplinas: 'Disciplinas',
  entrenadores: 'Entrenadores',
  estudiantes: 'Alumnos',
  evaluaciones: 'Evaluaciones (plantillas)',
  calificaciones: 'Calificar evaluaciones',
  asistencias_estudiantes: 'Asistencias Alumnos',
  asistencias_entrenadores: 'Asistencias Entrenadores',
  encuestas: 'Encuestas',
  reportes: 'Reportes',
  perfil: 'Perfil',
  permisos: 'Permisos',
  inscripciones: 'Inscripciones',
  novedades: 'Novedades',
};

// Helper to map a pathname to a module key
export const pathToModule = (pathname: string): Module | null => {
  // Normalize and handle dynamic segments
  if (pathname.startsWith('/dashboard')) return 'dashboard';
  if (pathname.startsWith('/usuarios')) return 'usuarios';
  if (pathname.startsWith('/representantes')) return 'representantes';
  if (pathname.startsWith('/colegios')) return 'colegios';
  if (pathname.startsWith('/actividades')) return 'actividades';
  if (pathname.startsWith('/disciplinas')) return 'disciplinas';
  if (pathname.startsWith('/entrenadores')) return 'entrenadores';
  if (pathname.startsWith('/estudiantes')) return 'estudiantes';
  if (pathname.startsWith('/evaluaciones')) return 'evaluaciones';
  if (pathname.startsWith('/asistencias')) return 'asistencias_estudiantes';
  if (pathname.startsWith('/attendance/coaches')) return 'asistencias_entrenadores';
  if (pathname.startsWith('/encuestas')) return 'encuestas';
  if (pathname.startsWith('/reportes')) return 'reportes';
  if (pathname.startsWith('/perfil')) return 'perfil';
  if (pathname.startsWith('/permisos')) return 'permisos';
  if (pathname.startsWith('/inscripciones')) return 'inscripciones';
  if (pathname.startsWith('/novedades')) return 'novedades';
  return null;
};
