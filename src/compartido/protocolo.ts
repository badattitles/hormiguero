// Formato de los mensajes de red.
//
// Mensajes binarios (ArrayBuffer, little endian) del host a los telefonos:
//
//   MAPA      u8 tipo=2 | u32 tick | u16 ancho | u16 alto | ancho*alto bytes de celdas
//   SNAPSHOT  u8 tipo=1 | u32 tick | u16 nEntidades | u16 nCambios | u8 nNidos
//             | GLOBAL 8 B  (u8 fase, u8 mecanica, u16 pozo, u16 costoRescate, u8 basesVivas, u8 enemigos)
//             | nNidos * 12 B (u16 comida, u8 obreras, u8 soldados, u8 estado, u8 progreso%,
//                             u16 segundosRestantes, u8 cola, u8 incursion, u16 vidaReina%)
//             | nEntidades * 8 B  (u16 id, u8 tipo|nido<<4, u8 estado|vida<<3, u16 x, u16 y)
//             | nCambios   * 3 B  (u16 indice de celda, u8 celda)
//
// x e y van en 1/16 de celda. Cada entidad lleva su propio ID para que mas adelante
// se pueda filtrar por pantalla (gestion de interes) sin cambiar el formato.
//
// Mensajes de control: objetos con campo `t` (ver MensajeControl).

import { ANCHO, ALTO } from './mapa.ts';

export const MSG_SNAPSHOT = 1;
export const MSG_MAPA = 2;

export const BYTES_CABECERA = 10;
export const BYTES_GLOBAL = 8;
export const BYTES_NIDO = 12;
export const BYTES_ENTIDAD = 8;
export const BYTES_CAMBIO = 3;
export const SUBCELDA = 16;

// Tipos de entidad (4 bits).
export const ENT_OBRERA = 0;
export const ENT_REINA = 1;
export const ENT_SOLDADO = 2;
export const ENT_TERMITA = 3;
export const ENT_TERMITERO = 4;
export const ENT_CAPULLO = 5;
export const ENT_RESTOS = 6;
/** Valor de "nido" para entidades enemigas. */
export const NIDO_ENEMIGO = 15;

// Estado de la entidad (3 bits). Los 5 bits altos llevan la vida (0..31).
export const EST_OCIOSA = 0;
export const EST_YENDO = 1;
export const EST_EXCAVANDO = 2;
export const EST_CARGANDO = 3;
export const EST_PELEANDO = 4;
export const EST_DESFALLECIDA = 5;

// Fase de la partida.
export const FASE_JUGANDO = 0;
export const FASE_VICTORIA = 1;
export const FASE_DERROTA = 2;

// Estado de cada nido.
export const NIDO_VIVO = 0;
export const NIDO_CAIDO = 1; // reina caida, rescate en curso
export const NIDO_ELIMINADO = 2;

export interface EntidadRed {
  id: number;
  tipo: number;
  nido: number;
  estado: number;
  /** Vida en 0..31 (31 = llena). */
  vida: number;
  x: number; // en celdas (con decimales); el centro de la celda (3,4) es (3.5, 4.5)
  y: number;
}

/** Entidad tal como la dibuja un telefono: con su posicion anterior para interpolar. */
export interface EntidadVista extends EntidadRed {
  px: number;
  py: number;
}

export interface ResumenNido {
  comida: number;
  obreras: number;
  soldados: number;
  estado: number;
  /** Avance del rescate, 0..100. */
  progreso: number;
  segundos: number;
  cola: number;
  incursion: boolean;
  /** Vida de la reina, 0..100. */
  vidaReina: number;
}

export interface ResumenPartida {
  fase: number;
  mecanica: number;
  pozo: number;
  costoRescate: number;
  basesVivas: number;
  enemigos: number;
  nidos: ResumenNido[];
}

export type Casta = 'obrera' | 'soldado';

export type MensajeControl =
  | { t: 'hola'; nombre: string }
  // jugadores[i] es el jugador del nido i; el moderador (host) va aparte y no tiene nido.
  | { t: 'lobby'; moderador: string; jugadores: string[]; enCurso: boolean }
  | { t: 'inicio'; indice: number; nidos: number; semilla: string; mecanica: number }
  | { t: 'marcar'; celdas: number[]; poner: boolean }
  | { t: 'criar'; casta: Casta }
  | { t: 'incursion'; activa: boolean }
  | { t: 'ayudar'; nido: number }
  | { t: 'aportar' }
  | { t: 'pausa'; pausado: boolean }
  | { t: 'expulsado' }
  | { t: 'lleno' }
  | { t: 'ping'; id: number }
  | { t: 'pong'; id: number };

export function codificarSnapshot(
  tick: number,
  resumen: ResumenPartida,
  entidades: readonly EntidadRed[],
  cambios: ReadonlyMap<number, number>,
): ArrayBuffer {
  const nN = resumen.nidos.length;
  const buf = new ArrayBuffer(
    BYTES_CABECERA + BYTES_GLOBAL + nN * BYTES_NIDO + entidades.length * BYTES_ENTIDAD + cambios.size * BYTES_CAMBIO,
  );
  const dv = new DataView(buf);
  const u16 = (v: number): number => Math.max(0, Math.min(65535, Math.round(v)));
  const u8 = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
  dv.setUint8(0, MSG_SNAPSHOT);
  dv.setUint32(1, tick >>> 0, true);
  dv.setUint16(5, entidades.length, true);
  dv.setUint16(7, cambios.size, true);
  dv.setUint8(9, nN);
  let o = BYTES_CABECERA;
  dv.setUint8(o, resumen.fase);
  dv.setUint8(o + 1, resumen.mecanica);
  dv.setUint16(o + 2, u16(resumen.pozo), true);
  dv.setUint16(o + 4, u16(resumen.costoRescate), true);
  dv.setUint8(o + 6, u8(resumen.basesVivas));
  dv.setUint8(o + 7, u8(resumen.enemigos));
  o += BYTES_GLOBAL;
  for (const n of resumen.nidos) {
    dv.setUint16(o, u16(n.comida), true);
    dv.setUint8(o + 2, u8(n.obreras));
    dv.setUint8(o + 3, u8(n.soldados));
    dv.setUint8(o + 4, n.estado);
    dv.setUint8(o + 5, u8(n.progreso));
    dv.setUint16(o + 6, u16(n.segundos), true);
    dv.setUint8(o + 8, u8(n.cola));
    dv.setUint8(o + 9, n.incursion ? 1 : 0);
    dv.setUint16(o + 10, u16(n.vidaReina), true);
    o += BYTES_NIDO;
  }
  for (const e of entidades) {
    dv.setUint16(o, e.id, true);
    dv.setUint8(o + 2, (e.tipo & 0x0f) | ((e.nido & 0x0f) << 4));
    dv.setUint8(o + 3, (e.estado & 0x07) | ((e.vida & 0x1f) << 3));
    dv.setUint16(o + 4, Math.round(e.x * SUBCELDA), true);
    dv.setUint16(o + 6, Math.round(e.y * SUBCELDA), true);
    o += BYTES_ENTIDAD;
  }
  for (const [idx, celda] of cambios) {
    dv.setUint16(o, idx, true);
    dv.setUint8(o + 2, celda);
    o += BYTES_CAMBIO;
  }
  return buf;
}

export function codificarMapa(tick: number, celdas: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(9 + celdas.length);
  const dv = new DataView(buf);
  dv.setUint8(0, MSG_MAPA);
  dv.setUint32(1, tick >>> 0, true);
  dv.setUint16(5, ANCHO, true);
  dv.setUint16(7, ALTO, true);
  new Uint8Array(buf, 9).set(celdas);
  return buf;
}

/** Estado que reconstruye cada telefono (y el propio host) a partir de los mensajes binarios. */
export class EstadoCliente {
  celdas = new Uint8Array(ANCHO * ALTO);
  entidades = new Map<number, EntidadVista>();
  resumen: ResumenPartida = { fase: 0, mecanica: 0, pozo: 0, costoRescate: 0, basesVivas: 0, enemigos: 0, nidos: [] };
  tick = -1;
  tieneMapa = false;
  /** Indices de celdas que cambiaron desde la ultima vez que se dibujo. */
  sucias = new Set<number>();
  mapaCompletoSucio = false;
  /** Momento (performance.now) en que llego el ultimo snapshot, para interpolar. */
  tSnapshot = 0;
  /** Intervalo medio entre snapshots en ms (unos 100). */
  intervalo = 100;

  /** Aplica un mensaje binario. Devuelve false si el mensaje no es valido. */
  aplicar(buf: ArrayBuffer): boolean {
    if (buf.byteLength < 9) return false;
    const dv = new DataView(buf);
    const tipo = dv.getUint8(0);
    if (tipo === MSG_MAPA) {
      if (dv.getUint16(5, true) !== ANCHO || dv.getUint16(7, true) !== ALTO) return false;
      if (buf.byteLength !== 9 + ANCHO * ALTO) return false;
      this.celdas.set(new Uint8Array(buf, 9, ANCHO * ALTO));
      this.tick = dv.getUint32(1, true);
      this.tieneMapa = true;
      this.mapaCompletoSucio = true;
      return true;
    }
    if (tipo !== MSG_SNAPSHOT || buf.byteLength < BYTES_CABECERA + BYTES_GLOBAL) return false;
    const nEnt = dv.getUint16(5, true);
    const nCam = dv.getUint16(7, true);
    const nN = dv.getUint8(9);
    if (nN > 16) return false;
    const esperado = BYTES_CABECERA + BYTES_GLOBAL + nN * BYTES_NIDO + nEnt * BYTES_ENTIDAD + nCam * BYTES_CAMBIO;
    if (buf.byteLength !== esperado) return false;

    this.tick = dv.getUint32(1, true);
    const ahora = performance.now();
    if (this.tSnapshot > 0) {
      const dt = Math.min(500, Math.max(20, ahora - this.tSnapshot));
      this.intervalo = this.intervalo * 0.8 + dt * 0.2;
    }
    this.tSnapshot = ahora;

    let o = BYTES_CABECERA;
    const r: ResumenPartida = {
      fase: dv.getUint8(o),
      mecanica: dv.getUint8(o + 1),
      pozo: dv.getUint16(o + 2, true),
      costoRescate: dv.getUint16(o + 4, true),
      basesVivas: dv.getUint8(o + 6),
      enemigos: dv.getUint8(o + 7),
      nidos: [],
    };
    o += BYTES_GLOBAL;
    for (let i = 0; i < nN; i++, o += BYTES_NIDO) {
      r.nidos.push({
        comida: dv.getUint16(o, true),
        obreras: dv.getUint8(o + 2),
        soldados: dv.getUint8(o + 3),
        estado: dv.getUint8(o + 4),
        progreso: dv.getUint8(o + 5),
        segundos: dv.getUint16(o + 6, true),
        cola: dv.getUint8(o + 8),
        incursion: dv.getUint8(o + 9) === 1,
        vidaReina: dv.getUint16(o + 10, true),
      });
    }
    this.resumen = r;

    const vistos = new Set<number>();
    for (let i = 0; i < nEnt; i++, o += BYTES_ENTIDAD) {
      const id = dv.getUint16(o, true);
      const tn = dv.getUint8(o + 2);
      const ev = dv.getUint8(o + 3);
      const x = dv.getUint16(o + 4, true) / SUBCELDA;
      const y = dv.getUint16(o + 6, true) / SUBCELDA;
      let e = this.entidades.get(id);
      if (!e) e = { id, tipo: 0, nido: 0, estado: 0, vida: 31, x, y, px: x, py: y };
      e.px = e.x; e.py = e.y;
      e.tipo = tn & 0x0f;
      e.nido = tn >> 4;
      e.estado = ev & 0x07;
      e.vida = ev >> 3;
      e.x = x; e.y = y;
      this.entidades.set(id, e);
      vistos.add(id);
    }
    // Se envia el estado completo: lo que no vino, ya no existe.
    for (const id of this.entidades.keys()) if (!vistos.has(id)) this.entidades.delete(id);
    for (let i = 0; i < nCam; i++, o += BYTES_CAMBIO) {
      const idx = dv.getUint16(o, true);
      if (idx >= this.celdas.length) continue;
      this.celdas[idx] = dv.getUint8(o + 2);
      this.sucias.add(idx);
    }
    return true;
  }

  /** Fraccion (0..1) entre el snapshot anterior y el ultimo, para dibujar movimiento suave. */
  alfa(ahora = performance.now()): number {
    return Math.min(1, Math.max(0, (ahora - this.tSnapshot) / this.intervalo));
  }
}
