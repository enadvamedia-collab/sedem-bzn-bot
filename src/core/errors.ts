/** Napaka, katere sporočilo je namenjeno uporabniku. */
export class AppError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export const notFound = (what = 'Zapis') => new AppError(404, `${what} ne obstaja več.`);
