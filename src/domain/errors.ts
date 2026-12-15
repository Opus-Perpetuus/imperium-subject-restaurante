import { KirletHttpError } from "@opus-perpetuus/imperium-core-kit";

/** Error de regla de negocio con código estable; el router lo contesta con su estado HTTP. */
export function rule_error(code: string, message: string, status = 409): KirletHttpError {
  return new KirletHttpError(status, code, message);
}
