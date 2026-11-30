/**
 * El mismo patrón que `z.string().email()` del backend (zod 3). Con uno más
 * suelto, un correo con una coma al final ("ana@x.com,") pasaba el primer
 * paso y el servidor lo rechazaba al enviar, en el último (2026-11-30).
 */
export const CORREO = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9-]*\.)+[A-Z]{2,}$/i;
