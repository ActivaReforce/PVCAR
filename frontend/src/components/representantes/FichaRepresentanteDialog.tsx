import { useEffect, useState } from 'react';
import { Pencil } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useEditarDatosRepresentante, useFichaRepresentante } from '@/hooks/useEncuestas';
import { usePermissions } from '@/hooks/usePermissions';
import { iniciales } from '@/components/evaluaciones/metodos';
import type { DatosRepresentante, Representante } from '@/api/representantes';

const Fila = ({ etiqueta, children }: { etiqueta: string; children: React.ReactNode }) => (
  <div className="min-w-0">
    <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{etiqueta}</dt>
    <dd className="mt-0.5 break-words text-sm">{children}</dd>
  </div>
);

interface Campo {
  clave: keyof DatosRepresentante;
  etiqueta: string;
  ayuda?: string;
  tipo?: 'text' | 'email';
  modo?: 'text' | 'numeric' | 'email' | 'tel';
}

const CAMPOS_DATOS: Campo[] = [
  { clave: 'usu_nombre', etiqueta: 'Nombre' },
  {
    clave: 'usu_cedula',
    etiqueta: 'Cédula',
    modo: 'numeric',
    ayuda: 'Si su contraseña sigue siendo la cédula anterior, pasa a ser esta. Si ya la cambió, la suya se queda.',
  },
  {
    clave: 'usu_correo',
    etiqueta: 'Correo',
    tipo: 'email',
    modo: 'email',
    ayuda: 'Es su usuario para entrar: desde ahora entra con este.',
  },
  { clave: 'usu_telefono', etiqueta: 'Teléfono', modo: 'tel' },
];

const CAMPOS_FACTURA: Campo[] = [
  { clave: 'padre_factura_nombre', etiqueta: 'A nombre de' },
  { clave: 'padre_factura_identificacion', etiqueta: 'Cédula o RUC' },
  { clave: 'padre_factura_correo', etiqueta: 'Correo', tipo: 'email', modo: 'email' },
  { clave: 'padre_factura_direccion', etiqueta: 'Dirección' },
];

const desde = (r: Representante): DatosRepresentante => ({
  usu_nombre: r.usu_nombre,
  usu_cedula: r.usu_cedula ?? '',
  usu_correo: r.usu_correo,
  usu_telefono: r.usu_telefono ?? '',
  padre_factura_nombre: r.padre_factura_nombre ?? '',
  padre_factura_identificacion: r.padre_factura_identificacion ?? '',
  padre_factura_correo: r.padre_factura_correo ?? '',
  padre_factura_direccion: r.padre_factura_direccion ?? '',
});

/**
 * La ficha completa de un representante: sus datos (los de su cuenta), a
 * quién se le factura y de qué alumnos responde. Con representantes:editar
 * (de serie, solo el Propietario) se corrigen sus datos y su facturación aquí
 * mismo (2026-11-30); los representados se cambian con su propio botón.
 */
const FichaRepresentanteDialog = ({ usuId, onClose }: { usuId: number | null; onClose: () => void }) => {
  const ficha = useFichaRepresentante(usuId);
  const r = ficha.data?.representante;
  const hijos = ficha.data?.hijos ?? [];
  const { hasPermission } = usePermissions();
  const puedeEditar = hasPermission('representantes', 'editar');
  const guardar = useEditarDatosRepresentante();
  /** null = viendo; con datos = editando. */
  const [form, setForm] = useState<DatosRepresentante | null>(null);

  // Al abrir otra ficha o cerrarla, se sale de editar.
  useEffect(() => setForm(null), [usuId]);

  const campo = (c: Campo) =>
    form && (
      <div key={c.clave} className="min-w-0 space-y-1">
        <Label
          htmlFor={`rep-${c.clave}`}
          className="text-xs font-medium uppercase tracking-wide text-muted-foreground"
        >
          {c.etiqueta}
        </Label>
        <Input
          id={`rep-${c.clave}`}
          type={c.tipo ?? 'text'}
          inputMode={c.modo ?? 'text'}
          value={form[c.clave]}
          onChange={(e) => setForm({ ...form, [c.clave]: e.target.value })}
          className="h-11 sm:h-10"
        />
        {c.ayuda && <p className="text-xs text-muted-foreground">{c.ayuda}</p>}
      </div>
    );

  const guardarCambios = async () => {
    if (!form || usuId === null) return;
    try {
      await guardar.mutateAsync({ usuId, datos: form });
      setForm(null);
    } catch {
      // El hook ya enseña el motivo.
    }
  };

  return (
    <Dialog open={usuId !== null} onOpenChange={(abierto) => !abierto && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="break-words text-lg sm:text-xl">{r?.usu_nombre ?? 'Representante'}</DialogTitle>
          <DialogDescription>{form ? 'Editar representante' : 'Ficha del representante'}</DialogDescription>
        </DialogHeader>

        {ficha.isLoading && <p className="text-sm text-muted-foreground">Cargando…</p>}
        {ficha.isError && (
          <p className="text-sm text-destructive">No se pudo cargar: {(ficha.error as Error).message}</p>
        )}

        {r && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-3">
              <Avatar className="h-14 w-14">
                <AvatarImage src={r.usu_foto_url ?? undefined} alt="" />
                <AvatarFallback>{iniciales(r.usu_nombre)}</AvatarFallback>
              </Avatar>
              <Badge variant={r.est_id === 1 ? 'default' : 'secondary'}>
                {r.est_id === 1 ? 'Activo' : 'Inactivo'}
              </Badge>
              {puedeEditar && !form && (
                <Button variant="outline" className="ml-auto h-11 sm:h-9" onClick={() => setForm(desde(r))}>
                  <Pencil className="mr-2 h-4 w-4" /> Editar
                </Button>
              )}
            </div>

            {form ? (
              <>
                <section className="space-y-3">
                  <h3 className="font-semibold">Datos</h3>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{CAMPOS_DATOS.map(campo)}</div>
                </section>

                <section className="space-y-3 border-t pt-5">
                  <h3 className="font-semibold">Facturación</h3>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{CAMPOS_FACTURA.map(campo)}</div>
                </section>

                <p className="text-xs text-muted-foreground">
                  Se corrige también en sus inscripciones y en los reportes. Los documentos ya firmados no cambian.
                </p>

                <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:gap-0">
                  <Button
                    variant="outline"
                    className="h-11 sm:h-10"
                    onClick={() => setForm(null)}
                    disabled={guardar.isPending}
                  >
                    Cancelar
                  </Button>
                  <Button
                    variant="brand"
                    className="h-11 sm:h-10"
                    onClick={guardarCambios}
                    disabled={guardar.isPending}
                  >
                    {guardar.isPending ? 'Guardando…' : 'Guardar'}
                  </Button>
                </DialogFooter>
              </>
            ) : (
              <>
                <section className="space-y-3">
                  <h3 className="font-semibold">Datos</h3>
                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Fila etiqueta="Nombre">{r.usu_nombre}</Fila>
                    <Fila etiqueta="Cédula">{r.usu_cedula || '—'}</Fila>
                    <Fila etiqueta="Correo">{r.usu_correo}</Fila>
                    <Fila etiqueta="Teléfono">{r.usu_telefono || '—'}</Fila>
                  </dl>
                </section>

                <section className="space-y-3 border-t pt-5">
                  <h3 className="font-semibold">Facturación</h3>
                  {r.padre_factura_nombre || r.padre_factura_identificacion ? (
                    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Fila etiqueta="A nombre de">{r.padre_factura_nombre || '—'}</Fila>
                      <Fila etiqueta="Cédula o RUC">{r.padre_factura_identificacion || '—'}</Fila>
                      <Fila etiqueta="Correo">{r.padre_factura_correo || '—'}</Fila>
                      <Fila etiqueta="Dirección">{r.padre_factura_direccion || '—'}</Fila>
                    </dl>
                  ) : (
                    <p className="text-sm text-muted-foreground">Sin datos de facturación.</p>
                  )}
                </section>

                <section className="space-y-3 border-t pt-5">
                  <h3 className="font-semibold">
                    Representados{' '}
                    <span className="font-normal text-muted-foreground">({hijos.length})</span>
                  </h3>
                  {hijos.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No tiene representados.</p>
                  ) : (
                    <ul className="divide-y rounded-md border">
                      {hijos.map((h) => (
                        <li key={h.nino_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium">{h.nino_nombre}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              {h.col_nombre}
                              {h.catninograd_nombre && ` · ${h.catninograd_nombre}`} · {h.disciplinas}{' '}
                              {h.disciplinas === 1 ? 'disciplina' : 'disciplinas'}
                            </p>
                          </div>
                          {h.est_id !== 1 && <Badge variant="secondary">Inactivo</Badge>}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {r.encuestasRespondidas > 0 && (
                  <p className="text-sm text-muted-foreground">
                    Respondió {r.encuestasRespondidas} encuesta{r.encuestasRespondidas === 1 ? '' : 's'}.
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default FichaRepresentanteDialog;
