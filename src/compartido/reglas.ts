// Reglas del juego compartidas por la simulacion y la interfaz.

import type { Casta } from './protocolo.ts';

export const TICKS_POR_SEGUNDO = 20;

export const CASTAS: Record<Casta, { costo: number; ticks: number; nombre: string; icono: string }> = {
  obrera: { costo: 8, ticks: 3 * TICKS_POR_SEGUNDO, nombre: 'Obrera', icono: '🐜' },
  soldado: { costo: 15, ticks: 5 * TICKS_POR_SEGUNDO, nombre: 'Soldado', icono: '⚔' },
};

export const COMIDA_INICIAL = 24;
export const POBLACION_MAXIMA = 40;
export const COLA_MAXIMA = 8;
/** Segundos que dura un rescate antes de que el jugador quede eliminado (modo exigente). */
export const SEGUNDOS_RESCATE = 180;
/** Segundos sin enemigos al empezar, para organizarse. */
export const SEGUNDOS_GRACIA = 60;

export const COSTO_JALEA = 10; // mecanica 2: cada envio de jalea
export const JALEA_NECESARIA = 30;
export const APORTE_POZO = 10; // mecanica 3
export const COSTO_BASE_RESCATE = 40; // mecanica 3: se multiplica por (rescates + 1)
export const APORTE_RECETA = 15; // mecanica 4
export const COMIDA_HUERFANAS = 20; // mecanica 5

export interface Mecanica {
  id: number;
  nombre: string;
  /** Explicacion corta para la pantalla. */
  texto: string;
  /** Jugadores minimos para que la mecanica tenga sentido. */
  minimo: number;
}

export const MECANICAS: Mecanica[] = [
  {
    id: 1, nombre: 'El capullo real', minimo: 2,
    texto: 'Si cae una reina deja un capullo. Las obreras aliadas lo cargan solas hasta su nido: ¡escóltenlas! Hay 3 minutos.',
  },
  {
    id: 2, nombre: 'Reina desfallecida', minimo: 2,
    texto: 'Una reina caída aguanta 3 minutos. Los aliados le mandan jalea con 🆘 Ayudar (10 🍯 cada envío, hacen falta 3).',
  },
  {
    id: 3, nombre: 'La reserva de la colmena', minimo: 1,
    texto: 'Todos aportan al pozo con 🏦 (10 🍯). Si cae una reina, el rescate se paga solo del pozo; cada rescate cuesta más.',
  },
  {
    id: 4, nombre: 'Receta de colonias', minimo: 3,
    texto: 'Para revivir a una reina hace falta el aporte de 2 colonias aliadas distintas con 🆘 Ayudar (15 🍯 cada una).',
  },
  {
    id: 5, nombre: 'Las huérfanas', minimo: 1,
    texto: 'Sin reina sigues jugando: tus obreras deben juntar 20 🍯 en tu nido para criar una reina nueva.',
  },
  {
    id: 6, nombre: 'Los restos de la reina', minimo: 1,
    texto: 'La reina deja sus restos donde cayó. Si cualquier hormiga los toca antes que las termitas, revive.',
  },
];

export const mecanicaPorId = (id: number): Mecanica | undefined => MECANICAS.find(m => m.id === id);

/**
 * Bolsa estilo Tetris: salen las 6 mecanicas en orden aleatorio sin repetir hasta vaciarla.
 * Las que no tienen sentido con los jugadores de la partida se saltan y se quedan en la bolsa.
 */
export function sacarMecanica(bolsa: number[], jugadores: number, azar: () => number): number {
  const elegible = (id: number): boolean => (mecanicaPorId(id)?.minimo ?? 99) <= jugadores;
  if (!bolsa.some(elegible)) {
    const nueva = MECANICAS.map(m => m.id);
    for (let i = nueva.length - 1; i > 0; i--) {
      const j = Math.floor(azar() * (i + 1));
      [nueva[i], nueva[j]] = [nueva[j], nueva[i]];
    }
    bolsa.push(...nueva);
  }
  const i = bolsa.findIndex(elegible);
  return bolsa.splice(i, 1)[0];
}
