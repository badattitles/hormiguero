// Sala de juego sobre WebRTC (PeerJS), en estrella: todos se conectan al host.
// El servidor publico de PeerJS solo presenta a los jugadores; el trafico va directo.
//
// El host es el MODERADOR: corre la simulacion pero no tiene nido. Cada telefono
// que esta en la sala al empezar recibe un nido (0, 1, 2...).

import Peer, { type DataConnection, type PeerOptions } from 'peerjs';
import type { MensajeControl } from '../compartido/protocolo.ts';

// Cambia con cada version incompatible, para que no se mezclen telefonos con versiones distintas.
export const PREFIJO = 'hormiguero-v3-';
/** Jugadores con nido, sin contar al moderador. */
export const MAX_JUGADORES = 8;
/** Ordenes por segundo que se aceptan de cada telefono. */
const ORDENES_POR_SEGUNDO = 30;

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

export const limpiarNombre = (n: unknown, def: string): string =>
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

function reconectarSenal(peer: Peer): void {
  // Se perdio el servidor de presentacion; las conexiones ya hechas siguen vivas.
  if (!peer.destroyed) setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 2000);
}

// ---------------------------------------------------------------------------
// Host (moderador)
// ---------------------------------------------------------------------------

interface Remoto {
  conn: DataConnection;
  nombre: string;
  indice: number; // nido asignado; -1 = espectador
  fichas: number; // limite de ordenes por segundo
  ultimaRecarga: number;
}

export interface JugadorSala {
  id: string;
  nombre: string;
  indice: number;
}

export interface EventosHost {
  estado(texto: string): void;
  jugadores(lista: JugadorSala[]): void;
  /** Mapa completo actual, para quien entra con la partida ya empezada o se reconecta. */
  mapaActual(): ArrayBuffer | null;
  /** Orden de juego de un telefono con nido. */
  orden(nido: number, m: MensajeControl): void;
}

export class SalaHost {
  codigo = '';
  enCurso = false;
  pausado = false;
  semilla = '';
  mecanica = 0;
  nidos = 0;
  readonly moderador: string;
  private readonly remotos = new Map<string, Remoto>();
  /** Nido de cada jugador por su ID de PeerJS, para devolverselo si se reconecta. */
  private readonly nidoPorPeer = new Map<string, number>();
  /** Nombre del jugador de cada nido, para devolverle su nido si vuelve con otra sesion. */
  nombresNidos: string[] = [];
  private readonly expulsados = new Set<string>();
  private readonly ev: EventosHost;

  constructor(nombre: string, eventos: EventosHost) {
    this.moderador = limpiarNombre(nombre, 'Moderador');
    this.ev = eventos;
  }

  /**
   * Abre la sala. Con `codigoFijo` intenta recuperar el mismo codigo (al reanudar una partida
   * guardada, para que los telefonos se reconecten solos); si sigue ocupado, usa uno nuevo.
   */
  crear(codigoFijo?: string): Promise<string> {
    return new Promise((resolver, rechazar) => {
      const intentar = (quedan: number, fijos: number): void => {
        this.codigo = codigoFijo && fijos > 0 ? codigoFijo : codigoAleatorio();
        const peer = new Peer(PREFIJO + this.codigo, opcionesPeer());
        peer.on('open', () => resolver(this.codigo));
        peer.on('connection', conn => this.recibir(conn));
        peer.on('disconnected', () => reconectarSenal(peer));
        peer.on('error', e => {
          if (e.type === 'unavailable-id' && quedan > 0) {
            peer.destroy();
            // El codigo anterior puede tardar unos segundos en liberarse.
            if (codigoFijo && fijos > 1) { this.ev.estado('Recuperando el codigo de sala ' + codigoFijo + '...'); setTimeout(() => intentar(quedan, fijos - 1), 3000); }
            else intentar(quedan - 1, 0);
          } else if (!peer.open) rechazar(new Error(e.type));
          else this.ev.estado('Aviso de red: ' + e.type);
        });
      };
      intentar(5, codigoFijo ? 6 : 0);
    });
  }

  /** Retoma una partida guardada: los jugadores recuperan su nido al volver con el mismo nombre. */
  restaurar(semilla: string, mecanica: number, nombresNidos: string[]): void {
    this.enCurso = true;
    this.semilla = semilla;
    this.mecanica = mecanica;
    this.nidos = nombresNidos.length;
    this.nombresNidos = [...nombresNidos];
  }

  lista(): JugadorSala[] {
    return [...this.remotos].map(([id, r]) => ({ id, nombre: r.nombre, indice: r.indice }));
  }

  /** Cuantos jugadores tendrian nido si se empezara ahora. */
  jugadoresConNido(): number {
    return Math.min(MAX_JUGADORES, this.remotos.size);
  }

  /** Reparte un nido a cada telefono conectado (hasta 8). Devuelve el numero de nidos (0 si no hay nadie). */
  iniciar(semilla: string, mecanica: number): number {
    if (this.remotos.size === 0) return 0;
    this.enCurso = true;
    this.semilla = semilla;
    this.mecanica = mecanica;
    let i = 0;
    for (const [id, r] of this.remotos) {
      r.indice = i < MAX_JUGADORES ? i++ : -1;
      if (r.indice >= 0) { this.nidoPorPeer.set(id, r.indice); this.nombresNidos[r.indice] = r.nombre; }
    }
    this.nidos = i;
    for (const r of this.remotos.values()) this.enviar(r, { t: 'inicio', indice: r.indice, nidos: this.nidos, semilla, mecanica });
    this.avisarLobby();
    return this.nidos;
  }

  pausar(pausado: boolean): void {
    this.pausado = pausado;
    this.difundir({ t: 'pausa', pausado });
  }

  /** Saca a un jugador de la sala; no podra volver a entrar con la misma sesion. */
  expulsar(id: string): void {
    const r = this.remotos.get(id);
    if (!r) return;
    this.expulsados.add(id);
    this.enviar(r, { t: 'expulsado' });
    setTimeout(() => { try { r.conn.close(); } catch { /* ignorar */ } }, 300);
    this.remotos.delete(id);
    this.ev.estado(r.nombre + ' fue expulsado.');
    this.avisarLobby();
  }

  difundir(m: ArrayBuffer | MensajeControl): void {
    for (const r of this.remotos.values()) this.enviar(r, m);
  }

  private enviar(r: Remoto, m: MensajeControl | ArrayBuffer): void {
    try { r.conn.send(m); } catch { /* la conexion se esta cerrando */ }
  }

  private recibir(conn: DataConnection): void {
    conn.on('open', () => {
      if (this.expulsados.has(conn.peer)) {
        try { conn.send({ t: 'expulsado' } satisfies MensajeControl); } catch { /* ignorar */ }
        setTimeout(() => conn.close(), 300);
        return;
      }
      const anterior = this.remotos.get(conn.peer);
      if (anterior) { try { anterior.conn.close(); } catch { /* ignorar */ } }
      else if (this.remotos.size >= MAX_JUGADORES + 4) {
        // Hasta 8 jugadores con nido y unos pocos espectadores.
        try { conn.send({ t: 'lleno' } satisfies MensajeControl); } catch { /* ignorar */ }
        setTimeout(() => conn.close(), 500);
        return;
      }
      const meta = conn.metadata as { nombre?: unknown } | undefined;
      const r: Remoto = {
        conn,
        nombre: limpiarNombre(meta?.nombre, 'Jugador'),
        indice: this.nidoPorPeer.get(conn.peer) ?? -1,
        fichas: ORDENES_POR_SEGUNDO,
        ultimaRecarga: performance.now(),
      };
      // Si recargo la pagina (otra sesion) pero vuelve con el mismo nombre, recupera su nido libre.
      if (this.enCurso && r.indice < 0) {
        const ocupados = new Set([...this.remotos.values()].map(x => x.indice));
        const k = this.nombresNidos.findIndex((n, i) => n === r.nombre && !ocupados.has(i));
        if (k >= 0) { r.indice = k; this.nidoPorPeer.set(conn.peer, k); }
      }
      this.remotos.set(conn.peer, r);
      this.ev.estado(r.nombre + (anterior ? ' volvio.' : ' se unio.'));
      this.avisarLobby();
      if (this.enCurso) {
        // Si vuelve tras una desconexion recupera su nido; si es nuevo, mira como espectador.
        this.enviar(r, { t: 'inicio', indice: r.indice, nidos: this.nidos, semilla: this.semilla, mecanica: this.mecanica });
        const mapa = this.ev.mapaActual();
        if (mapa) this.enviar(r, mapa);
        if (this.pausado) this.enviar(r, { t: 'pausa', pausado: true });
      }
    });
    conn.on('data', d => {
      const r = this.remotos.get(conn.peer);
      if (!r || r.conn !== conn || !d || typeof d !== 'object' || comoBuffer(d)) return;
      const m = d as MensajeControl;
      if (m.t === 'ping' && Number.isFinite(m.id)) {
        this.enviar(r, { t: 'pong', id: m.id });
        return;
      }
      if (m.t === 'hola') {
        r.nombre = limpiarNombre(m.nombre, r.nombre);
        this.avisarLobby();
        return;
      }
      // Ordenes de juego: solo con partida en curso, sin pausa, con nido y sin pasarse del limite.
      if (!this.enCurso || this.pausado || r.indice < 0) return;
      const ahora = performance.now();
      r.fichas = Math.min(ORDENES_POR_SEGUNDO, r.fichas + ((ahora - r.ultimaRecarga) / 1000) * ORDENES_POR_SEGUNDO);
      r.ultimaRecarga = ahora;
      if (r.fichas < 1) return;
      r.fichas--;
      this.ev.orden(r.indice, m);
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
    const lista = this.lista();
    this.ev.jugadores(lista);
    // Antes de empezar, el orden de la lista es el orden en que se repartiran los nidos.
    const jugadores = this.enCurso
      ? Array.from({ length: this.nidos }, (_, i) => lista.find(j => j.indice === i)?.nombre ?? '(ausente)')
      : lista.map(j => j.nombre);
    this.difundir({ t: 'lobby', moderador: this.moderador, jugadores, enCurso: this.enCurso });
  }
}

// ---------------------------------------------------------------------------
// Cliente (telefono)
// ---------------------------------------------------------------------------

export interface EventosCliente {
  estado(texto: string): void;
  jugadores(moderador: string, nombres: string[], enCurso: boolean): void;
  inicio(indice: number, nidos: number, semilla: string, mecanica: number): void;
  binario(buf: ArrayBuffer): void;
  ping(ms: number): void;
  pausa(pausado: boolean): void;
  expulsado(): void;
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
      peer.on('disconnected', () => reconectarSenal(peer));
      peer.on('error', e => {
        if (e.type === 'peer-unavailable') this.ev.estado('No existe una sala con ese codigo (o el host se fue).');
        else this.ev.estado('Error de red: ' + e.type);
        if (!peer.open) rechazar(new Error(e.type));
      });
    });
  }

  enviar(m: MensajeControl): void {
    if (!this.conn?.open) return;
    try { this.conn.send(m); } catch { /* ignorar */ }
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
      this.enviar({ t: 'hola', nombre: this.nombre });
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
          this.ev.jugadores(
            limpiarNombre(m.moderador, 'Moderador'),
            Array.isArray(m.jugadores) ? m.jugadores.map(n => limpiarNombre(n, '?')) : [],
            m.enCurso === true,
          );
          break;
        case 'inicio':
          this.ev.inicio(Number(m.indice), Number(m.nidos), String(m.semilla).slice(0, 8), Number(m.mecanica) || 0);
          break;
        case 'pausa':
          this.ev.pausa(m.pausado === true);
          break;
        case 'pong': {
          const t0 = this.pendientes.get(m.id);
          if (t0 !== undefined) { this.pendientes.delete(m.id); this.ev.ping(performance.now() - t0); }
          break;
        }
        case 'lleno':
          this.sinSala = true;
          this.ev.estado('La sala esta llena.');
          break;
        case 'expulsado':
          this.sinSala = true;
          this.ev.expulsado();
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
    this.enviar({ t: 'ping', id });
  }
}
