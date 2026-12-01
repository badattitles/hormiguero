// Sala de juego sobre WebRTC (PeerJS), en estrella: todos se conectan al host.
// El servidor publico de PeerJS solo presenta a los jugadores; el trafico va directo.

import Peer, { type DataConnection, type PeerOptions } from 'peerjs';
import type { MensajeControl } from '../compartido/protocolo.ts';

export const PREFIJO = 'hormiguero-v2-';
export const MAX_JUGADORES = 8;

/**
 * Servidor de presentacion. Por defecto el publico de PeerJS; para pruebas locales o un
 * servidor propio se puede indicar en la URL: ?senal=localhost:9000 (sin TLS si es localhost).
 */
function opcionesPeer(): PeerOptions {
  const senal = new URLSearchParams(location.search).get('senal');
  const m = senal?.match(/^([a-z0-9.-]+):(\d{2,5})$/i);
  if (!m) return {};
  const local = m[1] === 'localhost' || m[1] === '127.0.0.1';
  return { host: m[1], port: Number(m[2]), path: '/', secure: !local };
}

const limpiarNombre = (n: unknown, def: string): string =>
  (String(n ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 16)) || def;

/** Convierte lo que entrega PeerJS (ArrayBuffer o vista) en ArrayBuffer, o null si no es binario. */
function comoBuffer(d: unknown): ArrayBuffer | null {
  if (d instanceof ArrayBuffer) return d;
  if (ArrayBuffer.isView(d)) {
    return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer;
  }
  return null;
}

export function codigoAleatorio(largo = 4): string {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = new Uint32Array(largo);
  crypto.getRandomValues(r);
  let s = '';
  for (const v of r) s += a[v % a.length];
  return s;
}

// ---------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------

interface Remoto {
  conn: DataConnection;
  nombre: string;
  indice: number; // nido asignado; -1 = espectador
}

export interface EventosHost {
  estado(texto: string): void;
  jugadores(nombres: string[]): void;
  /** Mapa completo actual, para quien entra con la partida ya empezada. */
  mapaActual(): ArrayBuffer | null;
}

export class SalaHost {
  codigo = '';
  enCurso = false;
  semilla = '';
  nidos = 0;
  private readonly remotos = new Map<string, Remoto>();
  /** Nido de cada jugador por su ID de PeerJS, para devolverselo si se reconecta. */
  private readonly nidoPorPeer = new Map<string, number>();
  private readonly ev: EventosHost;
  private readonly miNombre: string;

  constructor(nombre: string, eventos: EventosHost) {
    this.miNombre = limpiarNombre(nombre, 'Host');
    this.ev = eventos;
  }

  crear(): Promise<string> {
    return new Promise((resolver, rechazar) => {
      const intentar = (quedan: number): void => {
        this.codigo = codigoAleatorio();
        const peer = new Peer(PREFIJO + this.codigo, opcionesPeer());
        peer.on('open', () => resolver(this.codigo));
        peer.on('connection', conn => this.recibir(conn));
        peer.on('disconnected', () => {
          // Se perdio el servidor de presentacion; las conexiones ya hechas siguen vivas.
          if (!peer.destroyed) setTimeout(() => peer.reconnect(), 2000);
        });
        peer.on('error', e => {
          if (e.type === 'unavailable-id' && quedan > 0) { peer.destroy(); intentar(quedan - 1); }
          else if (!this.codigo || !peer.open) rechazar(new Error(e.type));
          else this.ev.estado('Aviso de red: ' + e.type);
        });
      };
      intentar(5);
    });
  }

  nombres(): string[] {
    return [this.miNombre, ...[...this.remotos.values()].map(r => r.nombre)];
  }

  /** Reparte un nido a cada jugador conectado. Devuelve el numero de nidos. */
  iniciar(semilla: string): number {
    this.enCurso = true;
    this.semilla = semilla;
    let i = 1;
    for (const [id, r] of this.remotos) { r.indice = i++; this.nidoPorPeer.set(id, r.indice); }
    this.nidos = i;
    for (const r of this.remotos.values()) this.enviar(r, { t: 'inicio', indice: r.indice, nidos: this.nidos, semilla });
    this.avisarLobby();
    return this.nidos;
  }

  difundir(buf: ArrayBuffer): void {
    for (const r of this.remotos.values()) {
      try { r.conn.send(buf); } catch { /* la conexion se esta cerrando */ }
    }
  }

  private enviar(r: Remoto, m: MensajeControl | ArrayBuffer): void {
    try { r.conn.send(m); } catch { /* ignorar */ }
  }

  private recibir(conn: DataConnection): void {
    conn.on('open', () => {
      const anterior = this.remotos.get(conn.peer);
      if (anterior) { try { anterior.conn.close(); } catch { /* ignorar */ } }
      else if (this.remotos.size >= MAX_JUGADORES - 1) {
        try { conn.send({ t: 'lleno' } satisfies MensajeControl); } catch { /* ignorar */ }
        setTimeout(() => conn.close(), 500);
        return;
      }
      const meta = conn.metadata as { nombre?: unknown } | undefined;
      const r: Remoto = {
        conn, nombre: limpiarNombre(meta?.nombre, 'Jugador'), indice: this.nidoPorPeer.get(conn.peer) ?? -1,
      };
      this.remotos.set(conn.peer, r);
      this.ev.estado(r.nombre + ' se unio.');
      this.avisarLobby();
      if (this.enCurso) {
        // Si vuelve tras una desconexion recupera su nido; si es nuevo, mira como
        // espectador (unirse a mitad de partida con nido propio llega en el Hito 5).
        this.enviar(r, { t: 'inicio', indice: r.indice, nidos: this.nidos, semilla: this.semilla });
        const mapa = this.ev.mapaActual();
        if (mapa) this.enviar(r, mapa);
      }
    });
    conn.on('data', d => {
      const r = this.remotos.get(conn.peer);
      if (!r || r.conn !== conn || !d || typeof d !== 'object' || comoBuffer(d)) return;
      const m = d as Partial<MensajeControl>;
      if (m.t === 'ping' && Number.isFinite((m as { id: number }).id)) {
        this.enviar(r, { t: 'pong', id: (m as { id: number }).id });
      } else if (m.t === 'hola') {
        r.nombre = limpiarNombre((m as { nombre: unknown }).nombre, r.nombre);
        this.avisarLobby();
      }
      // Las ordenes de juego desde los telefonos llegan en el Hito 3.
    });
    conn.on('close', () => {
      const r = this.remotos.get(conn.peer);
      if (!r || r.conn !== conn) return; // ya se reconecto con otra conexion
      this.remotos.delete(conn.peer);
      this.ev.estado(r.nombre + ' salio.');
      this.avisarLobby();
    });
    conn.on('error', e => this.ev.estado('Error con un jugador: ' + (e.type ?? e)));
  }

  private avisarLobby(): void {
    const jugadores = this.nombres();
    this.ev.jugadores(jugadores);
    for (const r of this.remotos.values()) this.enviar(r, { t: 'lobby', jugadores, enCurso: this.enCurso });
  }
}

// ---------------------------------------------------------------------------
// Cliente (telefono)
// ---------------------------------------------------------------------------

export interface EventosCliente {
  estado(texto: string): void;
  jugadores(nombres: string[], enCurso: boolean): void;
  inicio(indice: number, nidos: number, semilla: string): void;
  binario(buf: ArrayBuffer): void;
  ping(ms: number): void;
}

export class SalaCliente {
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private readonly ev: EventosCliente;
  private readonly nombre: string;
  private codigo = '';
  private sinSala = false;
  private seq = 0;
  private readonly pendientes = new Map<number, number>();
  private reloj: ReturnType<typeof setInterval> | undefined;

  constructor(nombre: string, eventos: EventosCliente) {
    this.nombre = limpiarNombre(nombre, 'Jugador');
    this.ev = eventos;
  }

  unirse(codigo: string): Promise<void> {
    this.codigo = codigo.trim().toUpperCase();
    return new Promise((resolver, rechazar) => {
      const peer = new Peer(opcionesPeer());
      this.peer = peer;
      peer.on('open', () => { this.conectar(); resolver(); });
      peer.on('disconnected', () => { if (!peer.destroyed) setTimeout(() => peer.reconnect(), 2000); });
      peer.on('error', e => {
        if (e.type === 'peer-unavailable') { this.ev.estado('No existe una sala con ese codigo (o el host se fue).'); }
        else this.ev.estado('Error de red: ' + e.type);
        if (!peer.open) rechazar(new Error(e.type));
      });
    });
  }

  private conectar(): void {
    if (!this.peer || this.peer.destroyed || this.sinSala) return;
    this.ev.estado('Conectando con el host...');
    const conn = this.peer.connect(PREFIJO + this.codigo, {
      metadata: { nombre: this.nombre },
      serialization: 'binary',
      reliable: true,
    });
    this.conn = conn;
    conn.on('open', () => {
      this.ev.estado('Conectado.');
      try { conn.send({ t: 'hola', nombre: this.nombre } satisfies MensajeControl); } catch { /* ignorar */ }
      clearInterval(this.reloj);
      this.reloj = setInterval(() => this.medirPing(), 2000);
    });
    conn.on('data', d => {
      const buf = comoBuffer(d);
      if (buf) { this.ev.binario(buf); return; }
      if (!d || typeof d !== 'object') return;
      const m = d as MensajeControl;
      switch (m.t) {
        case 'lobby':
          this.ev.jugadores(Array.isArray(m.jugadores) ? m.jugadores.map(n => limpiarNombre(n, '?')) : [], m.enCurso === true);
          break;
        case 'inicio':
          this.ev.inicio(Number(m.indice), Number(m.nidos), String(m.semilla).slice(0, 8));
          break;
        case 'pong': {
          const t0 = this.pendientes.get(m.id);
          if (t0 !== undefined) { this.pendientes.delete(m.id); this.ev.ping(performance.now() - t0); }
          break;
        }
        case 'lleno':
          this.sinSala = true;
          this.ev.estado('La sala esta llena (maximo ' + MAX_JUGADORES + ').');
          break;
      }
    });
    conn.on('close', () => {
      clearInterval(this.reloj);
      if (this.sinSala) return;
      this.ev.estado('Se perdio la conexion. Reconectando...');
      this.reintentar();
    });
    conn.on('error', () => { /* el cierre dispara el reintento */ });
  }

  /** En iPhone la conexion se corta al bloquear la pantalla: al volver, se reconecta y pide el mapa. */
  reintentar(): void {
    if (this.sinSala || this.conn?.open || document.visibilityState !== 'visible') return;
    if (this.peer?.disconnected && !this.peer.destroyed) this.peer.reconnect();
    setTimeout(() => { if (!this.conn?.open) this.conectar(); }, 1000);
  }

  estaConectado(): boolean {
    return this.conn?.open === true;
  }

  private medirPing(): void {
    if (!this.conn?.open) return;
    const id = ++this.seq;
    this.pendientes.set(id, performance.now());
    if (this.pendientes.size > 20) this.pendientes.delete(this.pendientes.keys().next().value!);
    try { this.conn.send({ t: 'ping', id } satisfies MensajeControl); } catch { /* ignorar */ }
  }
}
