import { Router, type NextFunction, type Request, type Response } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { ApiError } from '../../middleware/error.js';
import * as service from './representantes.service.js';

/**
 * Rutas de Representantes.
 *
 * Módulo propio en Permisos desde el 2026-11-30 (`representantes`, 0049):
 * "ver" abre la pantalla y la ficha; "editar" ata o suelta representados y
 * corrige sus datos y su facturación. De serie, solo el Propietario.
 */

export const representantesRouter = Router();

representantesRouter.use(requireAuth);

function actor(req: Request) {
  if (!req.user) throw new ApiError(401, 'No autenticado');
  return req.user;
}

representantesRouter.get(
  '/',
  requirePermission('representantes', 'ver'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const query = service.listarSchema.parse(req.query);
      res.json({ data: await service.listar(actor(req), query), error: null });
    } catch (err) {
      next(err);
    }
  },
);

representantesRouter.get(
  '/:id',
  requirePermission('representantes', 'ver'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = service.idParamSchema.parse(req.params);
      res.json({ data: await service.ficha(actor(req), id), error: null });
    } catch (err) {
      next(err);
    }
  },
);

/** Alumnos del alcance a los que todavia no representa. */
representantesRouter.get(
  '/:id/disponibles',
  requirePermission('representantes', 'editar'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = service.idParamSchema.parse(req.params);
      const { buscar } = service.disponiblesSchema.parse(req.query);
      res.json({ data: await service.disponibles(actor(req), id, buscar), error: null });
    } catch (err) {
      next(err);
    }
  },
);

/** La lista completa de hijos que debe tener: ata lo que falta y suelta lo que sobra. */
representantesRouter.put(
  '/:id/hijos',
  requirePermission('representantes', 'editar'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = service.idParamSchema.parse(req.params);
      const { nino_ids } = service.hijosSchema.parse(req.body);
      res.json({ data: await service.sincronizarHijos(actor(req), id, nino_ids), error: null });
    } catch (err) {
      next(err);
    }
  },
);

/** Corrige sus datos (también correo y cédula de acceso) y su facturación. */
representantesRouter.put(
  '/:id/datos',
  requirePermission('representantes', 'editar'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = service.idParamSchema.parse(req.params);
      const input = service.datosSchema.parse(req.body);
      res.json({ data: await service.editarDatos(actor(req), id, input), error: null });
    } catch (err) {
      next(err);
    }
  },
);
