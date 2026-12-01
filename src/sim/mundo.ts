// Simulacion autoritativa del hormiguero. Corre solo en el host (dentro de un Web Worker)
// y no depende del DOM, asi que tambien se puede probar con Node.
//
// Cada tick (20 por segundo):
//   1. se recalculan los campos de flujo que cambiaron (caminos hacia trabajo, comida, enemigos...)
//   2. combate entre vecinos cercanos
//   3. muertes (reinas caidas -> mecanica de rescate; termiteros destruidos -> victoria)
//   4. cada hormiga decide y se mueve siguiendo un campo de flujo
//   5. crianza, aparicion de termitas y de comida, plazos de rescate

import {
  ANCHO, ALTO, FILAS_SUPERFICIE, MAX_NIDOS,
  TIERRA, TUNEL, ROCA, AIRE, NIDO, COMIDA,
  tipoDe, marcaDe, conMarca, sinMarca, indice, dentro,
} from '../compartido/mapa.ts';
import {
  type EntidadRed, type ResumenPartida, type Casta, codificarSnapshot,
  ENT_OBRERA, ENT_REINA, ENT_SOLDADO, ENT_TERMITA, ENT_TERMITERO, ENT_CAPULLO, ENT_RESTOS, NIDO_ENEMIGO,
  EST_OCIOSA, EST_YENDO, EST_EXCAVANDO, EST_CARGANDO, EST_PELEANDO, EST_DESFALLECIDA,
  FASE_JUGANDO, FASE_VICTORIA, FASE_DERROTA, NIDO_VIVO, NIDO_CAIDO, NIDO_ELIMINADO,
} from '../compartido/protocolo.ts';
import {
  TICKS_POR_SEGUNDO, CASTAS, COMIDA_INICIAL, POBLACION_MAXIMA, COLA_MAXIMA, SEGUNDOS_RESCATE, SEGUNDOS_GRACIA,
  COSTO_JALEA, JALEA_NECESARIA, APORTE_POZO, COSTO_BASE_RESCATE, APORTE_RECETA, COMIDA_HUERFANAS,
} from '../compartido/reglas.ts';

export { TICKS_POR_SEGUNDO };

const INF = 0x7fff;
/** Golpes de obrera para convertir una celda de tierra en tunel. */
export const DUREZA_TIERRA = 30;
/** Cuantas obreras pueden aportar a la misma celda en un tick (si no, 12 juntas la vuelan). */
const GOLPES_POR_CELDA_TICK = 2;
const RADIO_NIDO = 6;
const RADIO_SOLDADO = 9;
const OBRERAS_INICIALES = 10;
const SOLDADOS_INICIALES = 2;
const COMIDA_POR_FUENTE = 20;
const MAX_MARCAS_POR_ORDEN = 500;
const DIRS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const FILA_SUELO = FILAS_SUPERFICIE - 1;

interface Stats { vida: number; dano: number; enfr: number; vel: number }
const STATS: Record<number, Stats> = {
  [ENT_OBRERA]: { vida: 10, dano: 1, enfr: 10, vel: 0.2 },
  [ENT_SOLDADO]: { vida: 35, dano: 4, enfr: 10, vel: 0.22 },
  [ENT_REINA]: { vida: 120, dano: 3, enfr: 12, vel: 0 },
  [ENT_TERMITA]: { vida: 14, dano: 2, enfr: 12, vel: 0.17 },
  [ENT_TERMITERO]: { vida: 600, dano: 0, enfr: 0, vel: 0 },
  [ENT_CAPULLO]: { vida: 40, dano: 0, enfr: 0, vel: 0 },
  [ENT_RESTOS]: { vida: 30, dano: 0, enfr: 0, vel: 0 },
};

export interface Ser extends EntidadRed {
  cx: number; // celda actual
  cy: number;
  dx: number; // celda destino del paso en curso
  dy: number;
  moviendo: boolean;
  espera: number;
  hp: number;
  hpMax: number;
  enfr: number;
  peleando: number;
  carga: boolean; // lleva comida
  lleva: Ser | null; // capullo que va cargando
  portador: Ser | null; // (capullo) quien lo carga
  muerto: boolean;
  /** Se retira sin aplicar la logica de muerte (reemplazos y eliminaciones). */
  silencio: boolean;
  timer: number; // (termitero) ticks para la proxima termita
}

export interface Nido {
  x: number; // centro de la camara
  y: number;
  comida: number;
  cola: Casta[];
  progresoCria: number;
  estado: number;
  incursion: boolean;
  reina: Ser | null;
  plazo: number; // ticks que quedan para rescatar
  avance: number;
  aportes: Set<number>;
  capullo: Ser | null;
  restos: Ser | null;
}

/** Partida guardada: solo datos simples, para guardarla en el navegador del moderador. */
export interface GuardadoMundo {
  version: 1;
  numNidos: number;
  mecanica: number;
  tick: number;
  fase: number;
  pozo: number;
  rescates: number;
  termitasCreadas: number;
  sigId: number;
  celdas: number[];
  progreso: number[];
  comidaCelda: number[];
  seres: Array<Omit<Ser, 'lleva' | 'portador'> & { lleva: number; portador: number }>;
  nidos: Array<Omit<Nido, 'reina' | 'capullo' | 'restos' | 'aportes'> & { reina: number; capullo: number; restos: number; aportes: number[] }>;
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
  readonly seres: Ser[] = [];
  readonly nidos: Nido[] = [];
  readonly numNidos: number;
  readonly mecanica: number;
  tick = 0;
  fase = FASE_JUGANDO;
  pozo = 0;
  rescates = 0;
  termitasCreadas = 0;

  private readonly progreso = new Uint8Array(ANCHO * ALTO);
  private readonly comidaCelda = new Uint8Array(ANCHO * ALTO);
  private readonly golpesTick = new Map<number, number>();
  private readonly cambios = new Map<number, number>();
  private readonly camposTrabajo: Int16Array[] = [];
  private readonly trabajoSucio: boolean[] = [];
  private readonly camposNido: Int16Array[] = [];
  private nidoSucio = true;
  private readonly campoComida = new Int16Array(ANCHO * ALTO);
  private comidaSucia = true;
  private readonly campoAmenaza = new Int16Array(ANCHO * ALTO).fill(INF);
  private readonly campoPresa = new Int16Array(ANCHO * ALTO).fill(INF);
  private readonly campoBases = new Int16Array(ANCHO * ALTO);
  private basesSucias = true;
  private readonly campoRescate = new Int16Array(ANCHO * ALTO).fill(INF);
  private rejilla = new Map<number, Ser[]>();
  private readonly rng: () => number;
  private sigId = 1;

  constructor(numNidos: number, semilla: string, mecanica = 3) {
    if (!Number.isInteger(numNidos) || numNidos < 1 || numNidos > MAX_NIDOS) {
      throw new Error('numNidos fuera de rango: ' + numNidos);
    }
    this.numNidos = numNidos;
    this.mecanica = mecanica >= 1 && mecanica <= 6 ? mecanica : 3;
    this.rng = crearRng(semilla);
    for (let k = 0; k < numNidos; k++) {
      this.camposTrabajo.push(new Int16Array(ANCHO * ALTO).fill(INF));
      this.trabajoSucio.push(true);
      this.camposNido.push(new Int16Array(ANCHO * ALTO).fill(INF));
    }
    this.generar();
  }

  // ---------- Guardado ----------

  exportar(): GuardadoMundo {
    const id = (x: Ser | null): number => (x ? x.id : 0);
    return {
      version: 1,
      numNidos: this.numNidos,
      mecanica: this.mecanica,
      tick: this.tick,
      fase: this.fase,
      pozo: this.pozo,
      rescates: this.rescates,
      termitasCreadas: this.termitasCreadas,
      sigId: this.sigId,
      celdas: Array.from(this.celdas),
      progreso: Array.from(this.progreso),
      comidaCelda: Array.from(this.comidaCelda),
      seres: this.seres.filter(x => !x.muerto).map(x => ({ ...x, lleva: id(x.lleva), portador: id(x.portador) })),
      nidos: this.nidos.map(n => ({
        ...n, cola: [...n.cola], reina: id(n.reina), capullo: id(n.capullo), restos: id(n.restos), aportes: [...n.aportes],
      })),
    };
  }

  /** Reconstruye una partida guardada. Lanza un error si los datos no son validos. */
  static importar(g: GuardadoMundo, semilla: string): Mundo {
    if (!g || g.version !== 1 || !Array.isArray(g.celdas) || g.celdas.length !== ANCHO * ALTO) throw new Error('guardado invalido');
    const m = new Mundo(g.numNidos, semilla + ':' + g.tick, g.mecanica);
    m.celdas.set(g.celdas);
    m.progreso.set(g.progreso);
    m.comidaCelda.set(g.comidaCelda);
    m.tick = g.tick;
    m.fase = g.fase;
    m.pozo = g.pozo;
    m.rescates = g.rescates;
    m.termitasCreadas = g.termitasCreadas;
    m.sigId = g.sigId;
    m.seres.length = 0;
    const porId = new Map<number, Ser>();
    for (const x of g.seres) {
      const s: Ser = { ...x, lleva: null, portador: null, muerto: false, silencio: false };
      m.seres.push(s);
      porId.set(s.id, s);
    }
    for (const x of g.seres) {
      const s = porId.get(x.id)!;
      s.lleva = porId.get(x.lleva) ?? null;
      s.portador = porId.get(x.portador) ?? null;
    }
    m.nidos.length = 0;
    for (const n of g.nidos) {
      m.nidos.push({
        ...n, cola: [...n.cola],
        reina: porId.get(n.reina) ?? null, capullo: porId.get(n.capullo) ?? null, restos: porId.get(n.restos) ?? null,
        aportes: new Set(n.aportes),
      });
    }
    m.nidoSucio = m.comidaSucia = m.basesSucias = true;
    m.trabajoSucio.fill(true);
    return m;
  }

  // ---------- Consultas ----------

  /** Hormigas y demas entidades con vida (para pruebas y estadisticas). */
  get hormigas(): Ser[] {
    return this.seres;
  }

  caminable(i: number): boolean {
    const t = tipoDe(this.celdas[i]);
    if (t === TUNEL || t === NIDO) return true;
    // En la superficie solo se camina por el suelo, no por el cielo.
    if (t === AIRE || t === COMIDA) return Math.floor(i / ANCHO) === FILA_SUELO;
    return false;
  }

  resumen(): ResumenPartida {
    const cuenta = this.nidos.map(() => ({ obreras: 0, soldados: 0 }));
    let enemigos = 0, bases = 0;
    for (const s of this.seres) {
      if (s.nido === NIDO_ENEMIGO) {
        if (s.tipo === ENT_TERMITA) enemigos++;
        else if (s.tipo === ENT_TERMITERO) bases++;
      } else if (s.tipo === ENT_OBRERA) cuenta[s.nido].obreras++;
      else if (s.tipo === ENT_SOLDADO) cuenta[s.nido].soldados++;
    }
    return {
      fase: this.fase,
      mecanica: this.mecanica,
      pozo: this.pozo,
      costoRescate: this.costoRescate(),
      basesVivas: bases,
      enemigos,
      nidos: this.nidos.map((n, k) => ({
        comida: n.comida,
        obreras: cuenta[k].obreras,
        soldados: cuenta[k].soldados,
        estado: n.estado,
        progreso: this.progresoRescate(k),
        segundos: n.estado === NIDO_CAIDO ? Math.ceil(n.plazo / TICKS_POR_SEGUNDO) : 0,
        cola: n.cola.length,
        incursion: n.incursion,
        vidaReina: n.reina ? Math.round((n.reina.hp / n.reina.hpMax) * 100) : 0,
      })),
    };
  }

  costoRescate(): number {
    return COSTO_BASE_RESCATE * (this.rescates + 1);
  }

  private progresoRescate(k: number): number {
    const n = this.nidos[k];
    if (n.estado !== NIDO_CAIDO) return 0;
    switch (this.mecanica) {
      case 1: return n.capullo?.portador ? 50 : 0;
      case 2: return (n.avance / JALEA_NECESARIA) * 100;
      case 3: return Math.min(100, (this.pozo / this.costoRescate()) * 100);
      case 4: return (n.aportes.size / this.aportesNecesarios(k)) * 100;
      case 5: return (n.avance / COMIDA_HUERFANAS) * 100;
      default: return 0;
    }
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
      const nido: Nido = {
        x: nx, y: cy, comida: COMIDA_INICIAL, cola: [], progresoCria: 0, estado: NIDO_VIVO, incursion: false,
        reina: null, plazo: 0, avance: 0, aportes: new Set(), capullo: null, restos: null,
      };
      this.nidos.push(nido);
      nido.reina = this.crearSer(ENT_REINA, k, nx, cy);
      for (let i = 0; i < OBRERAS_INICIALES; i++) this.crearSer(ENT_OBRERA, k, nx - 3 + Math.floor(r() * 7), top + 7 + Math.floor(r() * 3));
      for (let i = 0; i < SOLDADOS_INICIALES; i++) this.crearSer(ENT_SOLDADO, k, nx - 3 + Math.floor(r() * 7), top + 7 + Math.floor(r() * 3));
    }
    // Termiteros enemigos en la superficie, entre los nidos.
    const huecos: number[] = [];
    for (let k = 0; k <= this.numNidos; k++) huecos.push(Math.min(ANCHO - 4, Math.max(3, Math.round((k * ANCHO) / this.numNidos))));
    const nBases = Math.min(huecos.length, 1 + Math.ceil(this.numNidos / 2));
    for (let b = 0; b < nBases; b++) {
      const x = huecos[nBases === 1 ? 0 : Math.round((b * (huecos.length - 1)) / (nBases - 1))];
      const t = this.crearSer(ENT_TERMITERO, NIDO_ENEMIGO, x, FILA_SUELO);
      t.timer = SEGUNDOS_GRACIA * TICKS_POR_SEGUNDO;
    }
    // Comida inicial.
    for (let n = 0; n < 4 + 2 * this.numNidos; n++) this.ponerComida();
  }

  private crearSer(tipo: number, nido: number, cx: number, cy: number): Ser {
    const st = STATS[tipo];
    const s: Ser = {
      id: this.sigId, tipo, nido, estado: EST_OCIOSA, vida: 31,
      x: cx + 0.5, y: cy + 0.5, cx, cy, dx: cx, dy: cy, moviendo: false, espera: 0,
      hp: st.vida, hpMax: st.vida, enfr: 0, peleando: 0, carga: false, lleva: null, portador: null, muerto: false, silencio: false, timer: 0,
    };
    this.sigId = this.sigId >= 65000 ? 1 : this.sigId + 1;
    this.seres.push(s);
    return s;
  }

  private ponerComida(): void {
    for (let intento = 0; intento < 20; intento++) {
      const x = 1 + Math.floor(this.rng() * (ANCHO - 2));
      const i = indice(x, FILA_SUELO);
      if (tipoDe(this.celdas[i]) !== AIRE) continue;
      // Ni encima de la entrada de un nido ni pegada a un termitero.
      if (this.nidos.some(n => Math.abs(n.x - x) <= 1)) continue;
      if (this.seres.some(s => s.tipo === ENT_TERMITERO && Math.abs(s.cx - x) <= 2)) continue;
      this.celdas[i] = COMIDA;
      this.comidaCelda[i] = COMIDA_POR_FUENTE;
      this.cambios.set(i, COMIDA);
      this.comidaSucia = true;
      return;
    }
  }

  // ---------- Ordenes ----------

  /**
   * Pone o quita marcas de excavacion de un nido. Solo se marca tierra, y no se
   * pisan las marcas de otro nido. Devuelve cuantas celdas cambiaron.
   */
  marcar(celdas: unknown, nido: number, poner: boolean): number {
    if (!Array.isArray(celdas) || !this.nidoValido(nido)) return 0;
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

  /** Encola una hormiga nueva. Se paga al encolar. */
  criar(nido: number, casta: unknown): boolean {
    if (!this.nidoValido(nido) || (casta !== 'obrera' && casta !== 'soldado')) return false;
    const n = this.nidos[nido];
    if (n.estado !== NIDO_VIVO || this.fase !== FASE_JUGANDO) return false;
    const c = CASTAS[casta];
    const poblacion = this.seres.filter(s => s.nido === nido && (s.tipo === ENT_OBRERA || s.tipo === ENT_SOLDADO)).length;
    if (n.comida < c.costo || n.cola.length >= COLA_MAXIMA || poblacion + n.cola.length >= POBLACION_MAXIMA) return false;
    n.comida -= c.costo;
    n.cola.push(casta);
    return true;
  }

  incursion(nido: number, activa: boolean): void {
    if (this.nidoValido(nido)) this.nidos[nido].incursion = activa === true;
  }

  /** Ayuda a un nido caido (mecanicas 2 y 4). */
  ayudar(desde: number, objetivo: number): boolean {
    if (!this.nidoValido(desde) || !this.nidoValido(objetivo) || desde === objetivo) return false;
    const d = this.nidos[desde], o = this.nidos[objetivo];
    if (d.estado !== NIDO_VIVO || o.estado !== NIDO_CAIDO) return false;
    if (this.mecanica === 2) {
      if (d.comida < COSTO_JALEA) return false;
      d.comida -= COSTO_JALEA;
      o.avance += COSTO_JALEA;
      if (o.avance >= JALEA_NECESARIA) this.revivir(objetivo);
      return true;
    }
    if (this.mecanica === 4) {
      if (o.aportes.has(desde) || d.comida < APORTE_RECETA) return false;
      d.comida -= APORTE_RECETA;
      o.aportes.add(desde);
      if (o.aportes.size >= this.aportesNecesarios(objetivo)) this.revivir(objetivo);
      return true;
    }
    return false;
  }

  /** Aporta comida al pozo compartido (mecanica 3). */
  aportar(desde: number): boolean {
    if (this.mecanica !== 3 || !this.nidoValido(desde)) return false;
    const d = this.nidos[desde];
    if (d.estado === NIDO_ELIMINADO || d.comida < APORTE_POZO) return false;
    d.comida -= APORTE_POZO;
    this.pozo += APORTE_POZO;
    return true;
  }

  private aportesNecesarios(objetivo: number): number {
    const aliadosVivos = this.nidos.filter((n, k) => k !== objetivo && n.estado === NIDO_VIVO).length;
    return Math.max(1, Math.min(2, aliadosVivos));
  }

  private nidoValido(n: unknown): n is number {
    return Number.isInteger(n) && (n as number) >= 0 && (n as number) < this.numNidos;
  }

  // ---------- Simulacion ----------

  avanzar(): void {
    this.tick++;
    if (this.fase !== FASE_JUGANDO) return;
    this.golpesTick.clear();
    this.recalcularCampos();
    this.armarRejilla();
    this.combate();
    this.retirarMuertos();
    for (const s of this.seres) {
      if (s.muerto || STATS[s.tipo].vel === 0) continue;
      if (s.peleando > 0) { s.peleando--; s.estado = EST_PELEANDO; continue; }
      if (s.moviendo) this.paso(s);
      else this.decidir(s);
      if (s.lleva) { s.lleva.x = s.x; s.lleva.y = s.y; s.lleva.cx = s.cx; s.lleva.cy = s.cy; }
    }
    this.tocarRestos();
    this.crianza();
    this.enemigos();
    if (this.tick % (12 * TICKS_POR_SEGUNDO) === 0) {
      const fuentes = this.contarComida();
      if (fuentes < 4 + 2 * this.numNidos) this.ponerComida();
    }
    this.rescatesEnCurso();
    this.revisarFase();
  }

  /** Snapshot binario con todo el estado y los cambios de mapa desde el anterior. */
  snapshot(): ArrayBuffer {
    for (const s of this.seres) s.vida = Math.max(0, Math.min(31, Math.round((s.hp / s.hpMax) * 31)));
    const buf = codificarSnapshot(this.tick, this.resumen(), this.seres, this.cambios);
    this.cambios.clear();
    return buf;
  }

  private recalcularCampos(): void {
    if (this.nidoSucio) {
      for (let k = 0; k < this.numNidos; k++) this.bfs([indice(this.nidos[k].x, this.nidos[k].y)], this.camposNido[k]);
    }
    for (let k = 0; k < this.numNidos; k++) {
      if (this.trabajoSucio[k] || this.nidoSucio) {
        this.bfs(this.origenesTrabajo(k), this.camposTrabajo[k]);
        this.trabajoSucio[k] = false;
      }
    }
    if (this.comidaSucia || this.nidoSucio) {
      const o: number[] = [];
      for (let x = 0; x < ANCHO; x++) if (tipoDe(this.celdas[indice(x, FILA_SUELO)]) === COMIDA) o.push(indice(x, FILA_SUELO));
      this.bfs(o, this.campoComida);
      this.comidaSucia = false;
    }
    if (this.basesSucias || this.nidoSucio) {
      this.bfs(this.seres.filter(s => s.tipo === ENT_TERMITERO && !s.muerto).map(s => indice(s.cx, s.cy)), this.campoBases);
      this.basesSucias = false;
    }
    this.nidoSucio = false;
    // Los que dependen de entidades que se mueven: cada medio segundo.
    if (this.tick % 10 === 1) {
      const amenaza: number[] = [], presa: number[] = [], rescate: number[] = [];
      for (const s of this.seres) {
        if (s.muerto) continue;
        const i = indice(s.cx, s.cy);
        if (s.tipo === ENT_TERMITA) amenaza.push(i);
        else if (s.tipo === ENT_REINA || s.tipo === ENT_CAPULLO || s.tipo === ENT_RESTOS) presa.push(i);
        if ((s.tipo === ENT_CAPULLO && !s.portador) || s.tipo === ENT_RESTOS) rescate.push(i);
      }
      this.bfs(amenaza, this.campoAmenaza);
      this.bfs(presa, this.campoPresa);
      this.bfs(rescate, this.campoRescate);
    }
  }

  private armarRejilla(): void {
    this.rejilla = new Map();
    for (const s of this.seres) {
      if (s.muerto) continue;
      const i = indice(s.cx, s.cy);
      const l = this.rejilla.get(i);
      if (l) l.push(s); else this.rejilla.set(i, [s]);
    }
  }

  /** Enemigo cercano (a menos de `alcance` celdas) para el ser `s`, o null. */
  private enemigoCerca(s: Ser, alcance: number): Ser | null {
    const enemigoDeS = s.nido === NIDO_ENEMIGO;
    let mejor: Ser | null = null;
    let mejorD = alcance;
    const r = Math.ceil(alcance);
    for (let oy = -r; oy <= r; oy++) {
      for (let ox = -r; ox <= r; ox++) {
        const x = s.cx + ox, y = s.cy + oy;
        if (!dentro(x, y)) continue;
        const l = this.rejilla.get(indice(x, y));
        if (!l) continue;
        for (const o of l) {
          if (o.muerto || o === s || (o.nido === NIDO_ENEMIGO) === enemigoDeS) continue;
          if (o.portador) continue; // el capullo cargado se ataca a traves de quien lo lleva
          // Solo los soldados atacan termiteros; las termitas no atacan su propio nido (ya filtrado).
          if (o.tipo === ENT_TERMITERO && s.tipo !== ENT_SOLDADO) continue;
          const d = Math.hypot(o.x - s.x, o.y - s.y);
          if (d <= mejorD) { mejor = o; mejorD = d; }
        }
      }
    }
    return mejor;
  }

  private combate(): void {
    for (const s of this.seres) {
      if (s.muerto) continue;
      const st = STATS[s.tipo];
      if (st.dano <= 0 || s.estado === EST_DESFALLECIDA) continue;
      if (s.enfr > 0) { s.enfr--; continue; }
      const alcance = s.tipo === ENT_SOLDADO ? 1.6 : 1.1;
      const o = this.enemigoCerca(s, alcance);
      if (!o) continue;
      o.hp -= st.dano;
      s.enfr = st.enfr;
      s.peleando = 4;
      if (o.hp <= 0) o.muerto = true;
    }
  }

  private retirarMuertos(): void {
    let hubo = false;
    for (const s of this.seres) {
      if (!s.muerto) continue;
      hubo = true;
      if (s.silencio) continue;
      if (s.tipo === ENT_REINA) {
        const k = s.nido;
        if (this.mecanica === 2 && s.estado !== EST_DESFALLECIDA && this.nidos[k].estado === NIDO_VIVO) {
          // Mecanica 2: no muere de golpe, queda desfallecida con algo de aguante.
          s.muerto = false;
          s.estado = EST_DESFALLECIDA;
          s.hp = s.hpMax = 30;
          this.caerReina(k, s);
          continue;
        }
        if (s.estado === EST_DESFALLECIDA) { this.nidos[k].reina = null; this.eliminar(k); continue; }
        this.nidos[k].reina = null;
        this.caerReina(k, s);
      } else if (s.tipo === ENT_TERMITERO) {
        this.basesSucias = true;
      } else if (s.tipo === ENT_CAPULLO || s.tipo === ENT_RESTOS) {
        if (s.portador) s.portador.lleva = null;
        if (this.nidos[s.nido]?.estado === NIDO_CAIDO) this.eliminar(s.nido);
      }
      if (s.lleva) { s.lleva.portador = null; s.lleva.cx = s.cx; s.lleva.cy = s.cy; s.lleva = null; }
    }
    if (hubo) {
      for (let i = this.seres.length - 1; i >= 0; i--) if (this.seres[i].muerto) this.seres.splice(i, 1);
    }
  }

  // ---------- Rescates ----------

  private caerReina(k: number, reina: Ser): void {
    const n = this.nidos[k];
    if (n.estado !== NIDO_VIVO) return;
    n.estado = NIDO_CAIDO;
    n.plazo = SEGUNDOS_RESCATE * TICKS_POR_SEGUNDO;
    n.avance = 0;
    n.aportes.clear();
    n.cola = [];
    n.progresoCria = 0;
    if (this.mecanica === 1) n.capullo = this.crearSer(ENT_CAPULLO, k, n.x, n.y);
    if (this.mecanica === 6) n.restos = this.crearSer(ENT_RESTOS, k, reina.cx, reina.cy);
  }

  private revivir(k: number): void {
    const n = this.nidos[k];
    if (n.estado !== NIDO_CAIDO) return;
    for (const extra of [n.capullo, n.restos]) {
      if (!extra) continue;
      if (extra.portador) extra.portador.lleva = null;
      extra.muerto = extra.silencio = true;
    }
    n.capullo = n.restos = null;
    if (n.reina) n.reina.muerto = n.reina.silencio = true; // la desfallecida se reemplaza por una sana
    n.reina = this.crearSer(ENT_REINA, k, n.x, n.y);
    n.estado = NIDO_VIVO;
    n.avance = 0;
    n.aportes.clear();
    this.rescates++;
  }

  private eliminar(k: number): void {
    const n = this.nidos[k];
    if (n.estado === NIDO_ELIMINADO) return;
    n.estado = NIDO_ELIMINADO;
    n.cola = [];
    n.incursion = false;
    for (const s of this.seres) {
      if (s.nido !== k) continue;
      s.muerto = s.silencio = true;
      if (s.portador) s.portador.lleva = null;
    }
    // Si alguien cargaba su capullo, lo suelta.
    for (const s of this.seres) if (s.lleva?.muerto) s.lleva = null;
    n.reina = n.capullo = n.restos = null;
  }

  private rescatesEnCurso(): void {
    for (let k = 0; k < this.numNidos; k++) {
      const n = this.nidos[k];
      if (n.estado !== NIDO_CAIDO) continue;
      if (this.mecanica === 3 && this.pozo >= this.costoRescate()) {
        this.pozo -= this.costoRescate();
        this.revivir(k);
        continue;
      }
      if (this.mecanica === 5 && !this.seres.some(s => s.nido === k && !s.muerto && s.tipo === ENT_OBRERA)) {
        this.eliminar(k);
        continue;
      }
      if (--n.plazo <= 0) this.eliminar(k);
    }
    for (let i = this.seres.length - 1; i >= 0; i--) if (this.seres[i].muerto) this.seres.splice(i, 1);
  }

  /** Mecanica 6: cualquier hormiga que toque los restos revive a la reina. */
  private tocarRestos(): void {
    for (const n of this.nidos) {
      const r = n.restos;
      if (!r) continue;
      // Hay que recuperarlos: tocarlos sin termitas alrededor.
      const toca = this.seres.some(s => !s.muerto && s.nido !== NIDO_ENEMIGO && (s.tipo === ENT_OBRERA || s.tipo === ENT_SOLDADO)
        && Math.hypot(s.x - r.x, s.y - r.y) < 0.8);
      const acechan = this.seres.some(s => !s.muerto && s.tipo === ENT_TERMITA && Math.hypot(s.x - r.x, s.y - r.y) < 3);
      if (toca && !acechan) this.revivir(r.nido);
    }
  }

  private revisarFase(): void {
    if (!this.seres.some(s => s.tipo === ENT_TERMITERO)) { this.fase = FASE_VICTORIA; return; }
    if (!this.nidos.some(n => n.estado === NIDO_VIVO)) this.fase = FASE_DERROTA;
  }

  // ---------- Crianza, enemigos, comida ----------

  private crianza(): void {
    for (let k = 0; k < this.numNidos; k++) {
      const n = this.nidos[k];
      if (n.estado !== NIDO_VIVO || !n.cola.length) continue;
      if (++n.progresoCria < CASTAS[n.cola[0]].ticks) continue;
      n.progresoCria = 0;
      const casta = n.cola.shift()!;
      this.crearSer(casta === 'soldado' ? ENT_SOLDADO : ENT_OBRERA, k,
        n.x - 3 + Math.floor(this.rng() * 7), n.y - 1 + Math.floor(this.rng() * 3));
    }
  }

  private enemigos(): void {
    const termitas = this.seres.filter(s => s.tipo === ENT_TERMITA).length;
    const maximo = 15 + 6 * this.numNidos;
    const minutos = this.tick / (60 * TICKS_POR_SEGUNDO);
    const minutosAtaque = Math.max(0, minutos - SEGUNDOS_GRACIA / 60);
    // Las termitas salen en grupos cada vez mas grandes. Mas jugadores, mas presion;
    // y el ritmo sube con el tiempo.
    const grupo = 1 + Math.floor(minutosAtaque / 1.5);
    const intervalo = Math.round(
      ((14 * TICKS_POR_SEGUNDO) / (0.7 + 0.3 * this.numNidos)) * Math.max(0.45, 1 - minutos * 0.04) * grupo,
    );
    let vivas = termitas;
    for (const b of this.seres) {
      if (b.tipo !== ENT_TERMITERO || b.muerto) continue;
      if (--b.timer > 0) continue;
      b.timer = intervalo;
      for (let i = 0; i < grupo && vivas < maximo; i++, vivas++) {
        this.crearSer(ENT_TERMITA, NIDO_ENEMIGO, b.cx, b.cy);
        this.termitasCreadas++;
      }
    }
  }

  private contarComida(): number {
    let n = 0;
    for (let x = 0; x < ANCHO; x++) if (tipoDe(this.celdas[indice(x, FILA_SUELO)]) === COMIDA) n++;
    return n;
  }

  // ---------- Movimiento y decisiones ----------

  private paso(h: Ser): void {
    const vel = STATS[h.tipo].vel * (h.lleva ? 0.6 : 1);
    const tx = h.dx + 0.5, ty = h.dy + 0.5;
    const ddx = tx - h.x, ddy = ty - h.y;
    const dist = Math.hypot(ddx, ddy);
    if (dist <= vel) {
      h.x = tx; h.y = ty; h.cx = h.dx; h.cy = h.dy; h.moviendo = false;
    } else {
      h.x += (ddx / dist) * vel;
      h.y += (ddy / dist) * vel;
    }
  }

  private decidir(h: Ser): void {
    if (h.tipo === ENT_OBRERA) this.decidirObrera(h);
    else if (h.tipo === ENT_SOLDADO) this.decidirSoldado(h);
    else if (h.tipo === ENT_TERMITA) this.decidirTermita(h);
  }

  private decidirObrera(h: Ser): void {
    const idx = indice(h.cx, h.cy);
    const n = this.nidos[h.nido];
    const casa = this.camposNido[h.nido];

    // Llevando un capullo aliado a casa (mecanica 1).
    if (h.lleva) {
      h.estado = EST_CARGANDO;
      if (casa[idx] <= 1) { this.revivir(h.lleva.nido); return; }
      if (!this.bajarPor(h, casa, casa[idx])) this.vagar(h, casa, RADIO_NIDO);
      return;
    }
    // Llevando comida a casa.
    if (h.carga) {
      h.estado = EST_CARGANDO;
      if (casa[idx] <= 1) {
        h.carga = false;
        n.comida++;
        if (this.mecanica === 5 && n.estado === NIDO_CAIDO && ++n.avance >= COMIDA_HUERFANAS) this.revivir(h.nido);
        return;
      }
      if (!this.bajarPor(h, casa, casa[idx])) h.carga = false;
      return;
    }
    // Rescatista: algunas obreras de nidos vivos acuden a capullos y restos.
    if (h.id % 4 === 1 && n.estado === NIDO_VIVO) {
      const d = this.campoRescate[idx];
      if (d === 0) {
        const cap = this.seres.find(s => s.tipo === ENT_CAPULLO && !s.portador && !s.muerto && s.cx === h.cx && s.cy === h.cy);
        if (cap && cap.nido !== h.nido) { h.lleva = cap; cap.portador = h; return; }
      } else if (d < 60 && this.bajarPor(h, this.campoRescate, d)) { h.estado = EST_YENDO; return; }
    }
    // Trabajo: excavar o buscar comida, cada obrera con su preferencia.
    const primero = h.id % 2 === 0 ? 'comida' : 'excavar';
    for (const tarea of primero === 'comida' ? ['comida', 'excavar'] : ['excavar', 'comida']) {
      if (tarea === 'excavar') {
        const campo = this.camposTrabajo[h.nido];
        const d = campo[idx];
        if (d === 0) {
          const obj = this.objetivoAdyacente(h.cx, h.cy, h.nido);
          if (obj >= 0) { h.estado = EST_EXCAVANDO; this.golpear(obj); return; }
        }
        if (d > 0 && d < INF && this.bajarPor(h, campo, d)) { h.estado = EST_YENDO; return; }
      } else {
        const d = this.campoComida[idx];
        if (d === 0 && this.comidaCelda[idx] > 0) { this.tomarComida(h, idx); return; }
        if (d > 0 && d < 90 && this.bajarPor(h, this.campoComida, d)) { h.estado = EST_YENDO; return; }
      }
    }
    h.estado = EST_OCIOSA;
    this.vagar(h, casa, RADIO_NIDO);
  }

  private decidirSoldado(h: Ser): void {
    const idx = indice(h.cx, h.cy);
    const n = this.nidos[h.nido];
    const casa = this.camposNido[h.nido];
    if (n.incursion) {
      const d = this.campoBases[idx];
      if (d > 1 && d < INF && this.bajarPor(h, this.campoBases, d)) { h.estado = EST_YENDO; return; }
      if (d <= 1) { h.estado = EST_PELEANDO; return; }
    }
    const da = this.campoAmenaza[idx];
    if (da > 0 && da <= 14 && casa[idx] <= 35 && this.bajarPor(h, this.campoAmenaza, da)) { h.estado = EST_YENDO; return; }
    // Defender capullos y restos en peligro.
    const dr = this.campoRescate[idx];
    if (dr > 2 && dr < 30 && this.campoAmenaza[idx] < 20 && this.bajarPor(h, this.campoRescate, dr)) { h.estado = EST_YENDO; return; }
    h.estado = EST_OCIOSA;
    this.vagar(h, casa, RADIO_SOLDADO);
  }

  private decidirTermita(h: Ser): void {
    const idx = indice(h.cx, h.cy);
    const d = this.campoPresa[idx];
    if (d > 0 && d < INF && this.bajarPor(h, this.campoPresa, d)) { h.estado = EST_YENDO; return; }
    h.estado = EST_OCIOSA;
    if (d !== 0) this.pasoAlAzar(h);
  }

  private tomarComida(h: Ser, idx: number): void {
    this.comidaCelda[idx]--;
    h.carga = true;
    h.estado = EST_CARGANDO;
    if (this.comidaCelda[idx] === 0) {
      this.celdas[idx] = AIRE;
      this.cambios.set(idx, AIRE);
      this.comidaSucia = true;
    }
  }

  /** Quedarse cerca de un lugar: si esta lejos vuelve, si esta cerca pasea. */
  private vagar(h: Ser, campo: Int16Array, radio: number): void {
    if (h.espera > 0) { h.espera--; return; }
    const idx = indice(h.cx, h.cy);
    const d = campo[idx];
    if (d > radio && d < INF && this.bajarPor(h, campo, d)) return;
    const opciones: number[] = [];
    for (const [ox, oy] of DIRS) {
      const nx = h.cx + ox, ny = h.cy + oy;
      if (!dentro(nx, ny)) continue;
      const ni = indice(nx, ny);
      if (this.caminable(ni) && campo[ni] <= radio) opciones.push(ni);
    }
    if (opciones.length) this.irA(h, opciones[Math.floor(this.rng() * opciones.length)]);
    h.espera = 5 + Math.floor(this.rng() * 20);
  }

  private pasoAlAzar(h: Ser): void {
    if (h.espera > 0) { h.espera--; return; }
    const opciones: number[] = [];
    for (const [ox, oy] of DIRS) {
      const nx = h.cx + ox, ny = h.cy + oy;
      if (dentro(nx, ny) && this.caminable(indice(nx, ny))) opciones.push(indice(nx, ny));
    }
    if (opciones.length) this.irA(h, opciones[Math.floor(this.rng() * opciones.length)]);
    h.espera = 3 + Math.floor(this.rng() * 10);
  }

  /** Mueve a un vecino cuyo valor en el campo sea d-1. */
  private bajarPor(h: Ser, campo: Int16Array, d: number): boolean {
    const opciones: number[] = [];
    for (const [ox, oy] of DIRS) {
      const nx = h.cx + ox, ny = h.cy + oy;
      if (dentro(nx, ny) && campo[indice(nx, ny)] === d - 1) opciones.push(indice(nx, ny));
    }
    if (!opciones.length) return false;
    this.irA(h, opciones[Math.floor(this.rng() * opciones.length)]);
    return true;
  }

  private irA(h: Ser, idx: number): void {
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
    this.celdas[idx] = TUNEL;
    this.cambios.set(idx, TUNEL);
    // Se abrio un tunel: cambian los caminos de todos.
    for (let k = 0; k < this.numNidos; k++) this.trabajoSucio[k] = true;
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
        if (dentro(nx, ny) && this.caminable(indice(nx, ny))) res.push(indice(nx, ny));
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
        if (d[ni] === INF && this.caminable(ni)) { d[ni] = d[i] + 1; cola[fin++] = ni; }
      }
    }
  }
}

export { ENT_OBRERA, ENT_REINA, ENT_SOLDADO, ENT_TERMITA, ENT_TERMITERO, ENT_CAPULLO, ENT_RESTOS };
