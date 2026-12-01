// Definiciones del mapa compartidas por el host (simulacion) y los telefonos (dibujo).
//
// Cada celda ocupa 1 byte:
//   bits 0-3  tipo de celda (TIERRA, TUNEL, ...)
//   bits 4-7  marca de excavacion: 0 = sin marca, k = marcada por el nido k-1
// Asi el mapa completo y sus cambios viajan como bytes sueltos.

export const ANCHO = 96;
export const ALTO = 64;
export const FILAS_SUPERFICIE = 6;
export const MAX_NIDOS = 8;

export const TIERRA = 0;
export const TUNEL = 1;
export const ROCA = 2;
export const AIRE = 3;
export const NIDO = 4;
export const COMIDA = 5;

export const tipoDe = (b: number): number => b & 0x0f;
/** Devuelve el nido que marco la celda, o -1 si no tiene marca. */
export const marcaDe = (b: number): number => (b >> 4) - 1;
export const conMarca = (b: number, nido: number): number => (b & 0x0f) | ((nido + 1) << 4);
export const sinMarca = (b: number): number => b & 0x0f;

export const esCaminable = (tipo: number): boolean =>
  tipo === TUNEL || tipo === AIRE || tipo === NIDO || tipo === COMIDA;

export const indice = (x: number, y: number): number => y * ANCHO + x;
export const dentro = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < ANCHO && y < ALTO;

/** Colores de cada nido (originales, pensados para distinguirse bien en pantalla). */
export const COLORES_NIDO = [
  0xffb347, // ambar
  0x5ec8ff, // celeste
  0x9be15d, // lima
  0xff6f91, // rosa
  0xc792ff, // lila
  0xffe066, // amarillo
  0x4fe0c5, // turquesa
  0xff8a5c, // coral
];
