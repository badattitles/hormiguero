// Formato de los mensajes de red.
//
// Mensajes binarios (ArrayBuffer, little endian) del host a los telefonos:
//
//   MAPA      u8 tipo=2 | u32 tick | u16 ancho | u16 alto | ancho*alto bytes de celdas
//   SNAPSHOT  u8 tipo=1 | u32 tick | u16 nEntidades | u16 nCambios
//             | nEntidades * 8 B  (u16 id, u8 tipo|nido<<4, u8 estado, u16 x, u16 y)
//             | nCambios   * 3 B  (u16 indice de celda, u8 celda)
//
// x e y van en 1/16 de celda. Cada entidad lleva su propio ID para que mas adelante
// se pueda filtrar por pantalla (gestion de interes) sin cambiar el formato.
//
// Mensajes de control: objetos con campo `t` (ver MensajeControl).

import { ANCHO, ALTO } from './mapa.ts';

export const MSG_SNAPSHOT = 1;
export const MSG_MAPA = 2;

export const BYTES_ENTIDAD = 8;
export const BYTES_CAMBIO = 3;
export const SUBCELDA = 16;

export const ENT_OBRERA = 0;
export const ENT_REINA = 1;

export const EST_OCIOSA = 0;
export const EST_YENDO = 1;
export const EST_EXCAVANDO = 2;

export interface EntidadRed {
  id: number;
  tipo: number;
  nido: number;
  estado: number;
  x: number; // en celdas (con decimales); el centro de la celda (3,4) es (3.5, 4.5)
  y: number;
}

/** Entidad tal como la dibuja un telefono: con su posicion anterior para interpolar. */
export interface EntidadVista extends EntidadRed {
  px: number;
  py: number;
}

export type MensajeControl =
  | { t: 'hola'; nombre: string }
  // jugadores[i] es el jugador del nido i; el moderador (host) va aparte y no tiene nido.
  | { t: 'lobby'; moderador: string; jugadores: string[]; enCurso: boolean }
  | { t: 'inicio'; indice: number; nidos: number; semilla: string }
  | { t: 'marcar'; celdas: number[]; poner: boolean }
  | { t: 'pausa'; pausado: boolean }
  | { t: 'expulsado' }
  | { t: 'lleno' }
  | { t: 'ping'; id: number }
  | { t: 'pong'; id: number };

export function codificarSnapshot(
  tick: number,
  entidades: readonly EntidadRed[],
  cambios: ReadonlyMap<number, number>,
): ArrayBuffer {
  const buf = new ArrayBuffer(9 + entidades.length * BYTES_ENTIDAD + cambios.size * BYTES_CAMBIO);
  const dv = new DataView(buf);
  dv.setUint8(0, MSG_SNAPSHOT);
  dv.setUint32(1, tick >>> 0, true);
  dv.setUint16(5, entidades.length, true);
  dv.setUint16(7, cambios.size, true);
  let o = 9;
  for (const e of entidades) {
    dv.setUint16(o, e.id, true);
    dv.setUint8(o + 2, (e.tipo & 0x0f) | ((e.nido & 0x0f) << 4));
    dv.setUint8(o + 3, e.estado);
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
  tick = -1;
  /** Momento (performance.now) en que llego el ultimo snapshot, para interpolar. */
  tSnapshot = 0;
  /** Intervalo medio entre snapshots en ms (unos 100). */
  intervalo = 100;
  tieneMapa = false;
  /** Indices de celdas que cambiaron desde la ultima vez que se dibujo. */
  sucias = new Set<number>();
  mapaCompletoSucio = false;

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
    if (tipo !== MSG_SNAPSHOT) return false;
    const nEnt = dv.getUint16(5, true);
    const nCam = dv.getUint16(7, true);
    if (buf.byteLength !== 9 + nEnt * BYTES_ENTIDAD + nCam * BYTES_CAMBIO) return false;
    this.tick = dv.getUint32(1, true);
    const ahora = performance.now();
    if (this.tSnapshot > 0) {
      const dt = Math.min(500, Math.max(20, ahora - this.tSnapshot));
      this.intervalo = this.intervalo * 0.8 + dt * 0.2;
    }
    this.tSnapshot = ahora;
    const vistos = new Set<number>();
    let o = 9;
    for (let i = 0; i < nEnt; i++, o += BYTES_ENTIDAD) {
      const id = dv.getUint16(o, true);
      const tn = dv.getUint8(o + 2);
      const x = dv.getUint16(o + 4, true) / SUBCELDA;
      const y = dv.getUint16(o + 6, true) / SUBCELDA;
      let e = this.entidades.get(id);
      if (!e) e = { id, tipo: 0, nido: 0, estado: 0, x, y, px: x, py: y };
      e.px = e.x; e.py = e.y;
      e.tipo = tn & 0x0f;
      e.nido = tn >> 4;
      e.estado = dv.getUint8(o + 3);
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
