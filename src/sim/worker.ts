// Web Worker del host: corre la simulacion a 20 ticks/s sin trabar la pantalla
// y entrega un snapshot binario cada 2 ticks (10 por segundo).

import { Mundo, TICKS_POR_SEGUNDO } from './mundo.ts';
import { codificarMapa } from '../compartido/protocolo.ts';
import { MAX_NIDOS } from '../compartido/mapa.ts';

const TICK_MS = 1000 / TICKS_POR_SEGUNDO;
const TICKS_POR_SNAPSHOT = 2;

export type OrdenWorker =
  | { t: 'iniciar'; nidos: number; semilla: string }
  | { t: 'marcar'; celdas: number[]; nido: number; poner: boolean }
  | { t: 'pausar'; pausado: boolean };

const ctx = self as unknown as Worker;
let mundo: Mundo | null = null;
let pausado = false;
let siguiente = 0;
let reloj: ReturnType<typeof setInterval> | undefined;

function enviar(buf: ArrayBuffer): void {
  ctx.postMessage(buf, [buf]);
}

function bucle(): void {
  if (!mundo) return;
  const ahora = performance.now();
  if (pausado) { siguiente = ahora; return; }
  let n = 0;
  while (siguiente <= ahora && n < 5) {
    mundo.avanzar();
    if (mundo.tick % TICKS_POR_SNAPSHOT === 0) enviar(mundo.snapshot());
    siguiente += TICK_MS;
    n++;
  }
  // Si el equipo se atraso mucho (suspension, pestana congelada), no recuperar a la carrera.
  if (ahora - siguiente > 1000) siguiente = ahora;
}

ctx.addEventListener('message', (ev: MessageEvent) => {
  const m = ev.data as OrdenWorker;
  if (!m || typeof m !== 'object') return;
  if (m.t === 'iniciar') {
    const nidos = Math.min(MAX_NIDOS, Math.max(1, Math.floor(Number(m.nidos) || 1)));
    mundo = new Mundo(nidos, String(m.semilla));
    enviar(codificarMapa(mundo.tick, mundo.celdas));
    enviar(mundo.snapshot());
    siguiente = performance.now() + TICK_MS;
    clearInterval(reloj);
    reloj = setInterval(bucle, TICK_MS / 2);
  } else if (m.t === 'marcar' && mundo) {
    mundo.marcar(m.celdas, m.nido, m.poner === true);
  } else if (m.t === 'pausar') {
    pausado = m.pausado === true;
  }
});
