// Simulacion autoritativa del hormiguero. Corre solo en el host (dentro de un Web Worker)
// y no depende del DOM, asi que tambien se puede probar con Node.

import {
  ANCHO, ALTO, FILAS_SUPERFICIE, MAX_NIDOS,
  TIERRA, TUNEL, ROCA, AIRE, NIDO, COMIDA,
  tipoDe, marcaDe, conMarca, sinMarca, esCaminable, indice, dentro,
} from '../compartido/mapa.ts';
import {
  type EntidadRed, codificarSnapshot,
  ENT_OBRERA, ENT_REINA, EST_OCIOSA, EST_YENDO, EST_EXCAVANDO,
} from '../compartido/protocolo.ts';

export const TICKS_POR_SEGUNDO = 20;
const INF = 0x7fff;
/** Golpes de una obrera para convertir una celda de tierra en tunel (30 ticks = 1.5 s). */
export const DUREZA_TIERRA = 30;
const VELOCIDAD = 0.2; // celdas por tick
const OBRERAS_INICIALES = 12;
const RADIO_NIDO = 6;
/** Cuantas obreras pueden aportar a la misma celda en un tick (si no, 12 juntas la vuelan). */
const GOLPES_POR_CELDA_TICK = 2;
const MAX_MARCAS_POR_ORDEN = 500;
const DIRS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

interface Hormiga extends EntidadRed {
  cx: number; // celda actual
  cy: number;
  dx: number; // celda destino del paso en curso
  dy: number;
  moviendo: boolean;
  espera: number;
}

/** Generador pseudoaleatorio con semilla (mulberry32), para poder repetir una partida. */
export function crearRng(semilla: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < semilla.length; i++) h = Math.imul(h ^ semilla.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Mundo {
  readonly celdas = new Uint8Array(ANCHO * ALTO);
  readonly hormigas: Hormiga[] = [];
  readonly centrosNido: { x: number; y: number }[] = [];
  tick = 0;

  private readonly progreso = new Uint8Array(ANCHO * ALTO);
  private readonly golpesTick = new Map<number, number>();
  private readonly cambios = new Map<number, number>();
  private readonly camposTrabajo: Int16Array[] = [];
  private readonly trabajoSucio: boolean[] = [];
  private readonly camposNido: Int16Array[] = [];
  private nidoSucio = true;
  private readonly rng: () => number;
  private sigId = 1;

  readonly numNidos: number;

  constructor(numNidos: number, semilla: string) {
    this.numNidos = numNidos;
    if (!Number.isInteger(numNidos) || numNidos < 1 || numNidos > MAX_NIDOS) {
      throw new Error('numNidos fuera de rango: ' + numNidos);
    }
    this.rng = crearRng(semilla);
    for (let k = 0; k < numNidos; k++) {
      this.camposTrabajo.push(new Int16Array(ANCHO * ALTO).fill(INF));
      this.trabajoSucio.push(true);
      this.camposNido.push(new Int16Array(ANCHO * ALTO).fill(INF));
    }
    this.generar();
  }

  // ---------- Generacion del mapa ----------

  private generar(): void {
    const r = this.rng;
    for (let y = 0; y < ALTO; y++) {
      for (let x = 0; x < ANCHO; x++) this.celdas[indice(x, y)] = y < FILAS_SUPERFICIE ? AIRE : TIERRA;
    }
    // Rocas: manchas que obligan a rodear al excavar.
    for (let n = 0; n < 28; n++) {
      const cx = r() * ANCHO;
      const cy = FILAS_SUPERFICIE + 3 + r() * (ALTO - FILAS_SUPERFICIE - 4);
      const rad = 1 + r() * 2.5;
      for (let y = Math.floor(cy - rad); y <= cy + rad; y++) {
        for (let x = Math.floor(cx - rad); x <= cx + rad; x++) {
          if (dentro(x, y) && y > FILAS_SUPERFICIE && (x - cx) ** 2 + (y - cy) ** 2 <= rad * rad) {
            this.celdas[indice(x, y)] = ROCA;
          }
        }
      }
    }
    // Comida decorativa en la superficie (se usara en el Hito 4).
    for (let n = 0; n < 10; n++) {
      this.celdas[indice(Math.floor(r() * ANCHO), FILAS_SUPERFICIE - 1)] = COMIDA;
    }
    // Un nido por jugador, repartidos a lo ancho.
    for (let k = 0; k < this.numNidos; k++) {
      const nx = Math.floor(((k + 0.5) * ANCHO) / this.numNidos);
      const top = FILAS_SUPERFICIE;
      for (let y = top; y <= top + 12; y++) {
        for (let x = nx - 5; x <= nx + 5; x++) {
          if (dentro(x, y) && this.celdas[indice(x, y)] === ROCA) this.celdas[indice(x, y)] = TIERRA;
        }
      }
      for (let y = top; y < top + 7; y++) this.celdas[indice(nx, y)] = TUNEL;
      for (let y = top + 7; y <= top + 9; y++) {
        for (let x = nx - 3; x <= nx + 3; x++) this.celdas[indice(x, y)] = NIDO;
      }
      const cy = top + 8;
      this.centrosNido.push({ x: nx, y: cy });
      this.crearHormiga(ENT_REINA, k, nx, cy);
      for (let i = 0; i < OBRERAS_INICIALES; i++) {
        this.crearHormiga(ENT_OBRERA, k, nx - 3 + Math.floor(r() * 7), top + 7 + Math.floor(r() * 3));
      }
    }
  }

  private crearHormiga(tipo: number, nido: number, cx: number, cy: number): void {
    this.hormigas.push({
      id: this.sigId++, tipo, nido, estado: EST_OCIOSA,
      x: cx + 0.5, y: cy + 0.5, cx, cy, dx: cx, dy: cy, moviendo: false, espera: 0,
    });
  }

  // ---------- Ordenes ----------

  /**
   * Pone o quita marcas de excavacion de un nido. Solo se marca tierra, y no se
   * pisan las marcas de otro nido. Devuelve cuantas celdas cambiaron.
   */
  marcar(celdas: unknown, nido: number, poner: boolean): number {
    if (!Array.isArray(celdas) || !Number.isInteger(nido) || nido < 0 || nido >= this.numNidos) return 0;
    let n = 0;
    for (const idx of celdas.slice(0, MAX_MARCAS_POR_ORDEN)) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= this.celdas.length) continue;
      const b = this.celdas[idx];
      if (tipoDe(b) !== TIERRA) continue;
      const dueno = marcaDe(b);
      let nuevo = b;
      if (poner && dueno === -1) nuevo = conMarca(b, nido);
      else if (!poner && dueno === nido) nuevo = sinMarca(b);
      if (nuevo === b) continue;
      this.celdas[idx] = nuevo;
      this.cambios.set(idx, nuevo);
      this.trabajoSucio[nido] = true;
      n++;
    }
    return n;
  }

  // ---------- Simulacion ----------

  avanzar(): void {
    this.tick++;
    this.golpesTick.clear();
    for (let k = 0; k < this.numNidos; k++) {
      if (this.trabajoSucio[k]) {
        this.bfs(this.origenesTrabajo(k), this.camposTrabajo[k]);
        this.trabajoSucio[k] = false;
      }
    }
    if (this.nidoSucio) {
      for (let k = 0; k < this.numNidos; k++) {
        const c = this.centrosNido[k];
        this.bfs([indice(c.x, c.y)], this.camposNido[k]);
      }
      this.nidoSucio = false;
    }
    for (const h of this.hormigas) {
      if (h.tipo === ENT_REINA) continue;
      if (h.moviendo) this.paso(h);
      else this.decidir(h);
    }
  }

  /** Snapshot binario con todas las entidades y los cambios de mapa desde el anterior. */
  snapshot(): ArrayBuffer {
    const buf = codificarSnapshot(this.tick, this.hormigas, this.cambios);
    this.cambios.clear();
    return buf;
  }

  private paso(h: Hormiga): void {
    const tx = h.dx + 0.5, ty = h.dy + 0.5;
    const ddx = tx - h.x, ddy = ty - h.y;
    const dist = Math.hypot(ddx, ddy);
    if (dist <= VELOCIDAD) {
      h.x = tx; h.y = ty; h.cx = h.dx; h.cy = h.dy; h.moviendo = false;
    } else {
      h.x += (ddx / dist) * VELOCIDAD;
      h.y += (ddy / dist) * VELOCIDAD;
    }
  }

  private decidir(h: Hormiga): void {
    const idx = indice(h.cx, h.cy);
    const campo = this.camposTrabajo[h.nido];
    const d = campo[idx];
    if (d === 0) {
      const obj = this.objetivoAdyacente(h.cx, h.cy, h.nido);
      if (obj >= 0) { h.estado = EST_EXCAVANDO; this.golpear(obj); return; }
    }
    if (d > 0 && d < INF && this.bajarPor(h, campo, d)) { h.estado = EST_YENDO; return; }

    // Sin trabajo alcanzable: quedarse cerca de la camara del nido.
    h.estado = EST_OCIOSA;
    if (h.espera > 0) { h.espera--; return; }
    const cn = this.camposNido[h.nido];
    const dn = cn[idx];
    if (dn > RADIO_NIDO && dn < INF && this.bajarPor(h, cn, dn)) return;
    const opciones: number[] = [];
    for (const [ox, oy] of DIRS) {
      const nx = h.cx + ox, ny = h.cy + oy;
      if (!dentro(nx, ny)) continue;
      const ni = indice(nx, ny);
      if (esCaminable(tipoDe(this.celdas[ni])) && cn[ni] <= RADIO_NIDO) opciones.push(ni);
    }
    if (opciones.length) this.irA(h, opciones[Math.floor(this.rng() * opciones.length)]);
    h.espera = 5 + Math.floor(this.rng() * 20);
  }

  /** Mueve la hormiga a un vecino cuyo valor en el campo sea d-1. */
  private bajarPor(h: Hormiga, campo: Int16Array, d: number): boolean {
    const opciones: number[] = [];
    for (const [ox, oy] of DIRS) {
      const nx = h.cx + ox, ny = h.cy + oy;
      if (dentro(nx, ny) && campo[indice(nx, ny)] === d - 1) opciones.push(indice(nx, ny));
    }
    if (!opciones.length) return false;
    this.irA(h, opciones[Math.floor(this.rng() * opciones.length)]);
    return true;
  }

  private irA(h: Hormiga, idx: number): void {
    h.dx = idx % ANCHO;
    h.dy = Math.floor(idx / ANCHO);
    h.moviendo = true;
  }

  private golpear(idx: number): void {
    const g = this.golpesTick.get(idx) ?? 0;
    if (g >= GOLPES_POR_CELDA_TICK) return; // hay cola en esa pared: esta obrera espera
    this.golpesTick.set(idx, g + 1);
    this.progreso[idx]++;
    if (this.progreso[idx] < DUREZA_TIERRA) return;
    this.progreso[idx] = 0;
    const antes = marcaDe(this.celdas[idx]);
    this.celdas[idx] = TUNEL;
    this.cambios.set(idx, TUNEL);
    // Se abrio un tunel: cambian los caminos de todos.
    for (let k = 0; k < this.numNidos; k++) this.trabajoSucio[k] = true;
    if (antes >= 0) this.trabajoSucio[antes] = true;
    this.nidoSucio = true;
  }

  /** Celda de tierra marcada por el nido, junto a (x,y), lista para excavar; -1 si no hay. */
  private objetivoAdyacente(x: number, y: number, nido: number): number {
    for (const [ox, oy] of DIRS) {
      const nx = x + ox, ny = y + oy;
      if (!dentro(nx, ny)) continue;
      const b = this.celdas[indice(nx, ny)];
      if (tipoDe(b) === TIERRA && marcaDe(b) === nido) return indice(nx, ny);
    }
    return -1;
  }

  /** Celdas caminables pegadas a tierra marcada por el nido: ahi se para la obrera a excavar. */
  private origenesTrabajo(nido: number): number[] {
    const res: number[] = [];
    for (let i = 0; i < this.celdas.length; i++) {
      const b = this.celdas[i];
      if (tipoDe(b) !== TIERRA || marcaDe(b) !== nido) continue;
      const x = i % ANCHO, y = Math.floor(i / ANCHO);
      for (const [ox, oy] of DIRS) {
        const nx = x + ox, ny = y + oy;
        if (dentro(nx, ny) && esCaminable(tipoDe(this.celdas[indice(nx, ny)]))) res.push(indice(nx, ny));
      }
    }
    return res;
  }

  /** Distancia en pasos por celdas caminables desde los origenes (campo de flujo). */
  private bfs(origenes: number[], d: Int16Array): void {
    d.fill(INF);
    const cola = new Int32Array(this.celdas.length);
    let ini = 0, fin = 0;
    for (const o of origenes) if (d[o] === INF) { d[o] = 0; cola[fin++] = o; }
    while (ini < fin) {
      const i = cola[ini++];
      const x = i % ANCHO, y = Math.floor(i / ANCHO);
      for (const [ox, oy] of DIRS) {
        const nx = x + ox, ny = y + oy;
        if (!dentro(nx, ny)) continue;
        const ni = indice(nx, ny);
        if (d[ni] === INF && esCaminable(tipoDe(this.celdas[ni]))) { d[ni] = d[i] + 1; cola[fin++] = ni; }
      }
    }
  }
}
