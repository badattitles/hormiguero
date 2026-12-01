// Dibujo con PixiJS (WebGL). Lo usan igual el host y los telefonos: todos dibujan
// el EstadoCliente reconstruido a partir de los snapshots, nunca la simulacion directa.
//
// Controles:
//   - Un dedo / boton izquierdo: segun el modo (mover la camara, excavar o borrar marcas).
//   - Dos dedos: zoom y desplazamiento, en cualquier modo.
//   - Rueda del raton: zoom. Boton derecho o central: mover la camara.

import { Application, Container, Graphics, Sprite, Texture, type FederatedPointerEvent } from 'pixi.js';
import {
  ANCHO, ALTO, FILAS_SUPERFICIE, TIERRA, TUNEL, ROCA, AIRE, NIDO, COMIDA,
  COLORES_NIDO, tipoDe, marcaDe, indice, dentro,
} from '../compartido/mapa.ts';
import {
  type EstadoCliente, ENT_OBRERA, ENT_REINA, ENT_SOLDADO, ENT_TERMITA, ENT_TERMITERO, ENT_CAPULLO, ENT_RESTOS,
  NIDO_ENEMIGO, EST_EXCAVANDO, EST_CARGANDO, EST_DESFALLECIDA,
} from '../compartido/protocolo.ts';

interface Apariencia { tex: Texture; escala: number; tinte: boolean; capa: number; abajo?: boolean }

export type Modo = 'mover' | 'excavar' | 'borrar';

const COLOR_TIPO: Record<number, number> = {
  [TIERRA]: 0x7a5532,
  [TUNEL]: 0x2b1d14,
  [ROCA]: 0x6c6a70,
  [AIRE]: 0x8cc4e6,
  [NIDO]: 0x4e301c,
  [COMIDA]: 0xd6e26a,
};

const ZOOM_MIN = 1;
const ZOOM_MAX = 8;

function mezclar(a: number, b: number, t: number): number {
  const ar = a >> 16, ag = (a >> 8) & 255, ab = a & 255;
  const br = b >> 16, bg = (b >> 8) & 255, bb = b & 255;
  return (Math.round(ar + (br - ar) * t) << 16) | (Math.round(ag + (bg - ag) * t) << 8) | Math.round(ab + (bb - ab) * t);
}

/** Pequena variacion fija por celda para que la tierra no se vea plana. */
function ruido(i: number): number {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  return ((h & 255) / 255 - 0.5) * 0.12;
}

export class Vista {
  /** Se llama con lotes de celdas cuando el jugador pinta o borra marcas. */
  onMarcar: ((celdas: number[], poner: boolean) => void) | null = null;
  modo: Modo = 'mover';

  private readonly app = new Application();
  private readonly mundo = new Container();
  private readonly capaHormigas = new Container();
  private readonly lienzo = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly img: ImageData;
  private texMapa!: Texture;
  private readonly apariencias = new Map<number, Apariencia>();
  private readonly sprites = new Map<number, { sp: Sprite; tipo: number }>();
  private readonly capaDetalles = new Graphics();
  private margenSuperior = 0;
  private margenInferior = 0;
  /** Escala que hace caber el mapa completo; el zoom multiplica sobre ella. */
  private escalaBase = 8;
  private zoom = 1;
  /** Punto del mapa (en celdas) que queda en el centro de la pantalla. */
  private camX = ANCHO / 2;
  private camY = ALTO / 2;

  private readonly punteros = new Map<number, { x: number; y: number }>();
  private arrastre: 'ninguno' | 'pintar' | 'mover' | 'pellizco' = 'ninguno';
  private ultimo = { x: 0, y: 0 };
  private pellizco = { dist: 0, cx: 0, cy: 0 };
  private readonly trazo = new Set<number>();
  private pendientes: number[] = [];

  constructor() {
    this.lienzo.width = ANCHO;
    this.lienzo.height = ALTO;
    this.ctx = this.lienzo.getContext('2d')!;
    this.img = this.ctx.createImageData(ANCHO, ALTO);
  }

  async iniciar(contenedor: HTMLElement): Promise<void> {
    await this.app.init({
      resizeTo: contenedor,
      background: 0x1b1410,
      antialias: false,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
    });
    contenedor.appendChild(this.app.canvas);
    this.app.canvas.addEventListener('contextmenu', e => e.preventDefault());

    this.texMapa = Texture.from(this.lienzo);
    this.texMapa.source.scaleMode = 'nearest';
    const mapa = new Sprite(this.texMapa);
    this.capaHormigas.sortableChildren = true;
    this.mundo.addChild(mapa, this.capaHormigas);
    this.app.stage.addChild(this.mundo);

    this.mundo.addChild(this.capaDetalles);
    this.crearTexturas();

    this.app.renderer.on('resize', () => this.ajustar());
    this.ajustar();
    this.instalarEntrada();
  }

  /** Dibujos originales hechos con formas simples. Los blancos se tinen con el color del nido. */
  private crearTexturas(): void {
    const tex = (g: Graphics): Texture => { const t = this.app.renderer.generateTexture(g); g.destroy(); return t; };
    const patas = (g: Graphics, color: number): Graphics => g
      .moveTo(14, 16).lineTo(10, 8).moveTo(16, 16).lineTo(16, 7).moveTo(18, 16).lineTo(22, 8)
      .moveTo(14, 16).lineTo(10, 24).moveTo(16, 16).lineTo(16, 25).moveTo(18, 16).lineTo(22, 24)
      .stroke({ width: 1.5, color });
    const obrera = patas(new Graphics().circle(10, 16, 5).circle(16, 16, 4).circle(23, 16, 6).fill(0xffffff), 0xffffff);
    const soldado = patas(new Graphics().circle(9, 16, 5).circle(16, 16, 4).circle(25, 16, 8).fill(0xffffff), 0xffffff)
      .moveTo(31, 12).lineTo(37, 8).moveTo(31, 20).lineTo(37, 24).stroke({ width: 2.5, color: 0xffffff });
    const termita = patas(new Graphics().ellipse(11, 16, 7, 5).ellipse(19, 16, 4, 4).fill(0xf0e0bc).circle(25, 16, 5).fill(0xb5462f), 0xd9c49a);
    const reina = new Graphics()
      .circle(16, 16, 13).fill(0xffffff)
      .circle(16, 16, 13).stroke({ width: 3, color: 0x2b1d14 })
      .poly([9, 10, 12, 3, 16, 8, 20, 3, 23, 10]).fill(0xffe9a8);
    const termitero = new Graphics()
      .poly([0, 40, 6, 18, 12, 10, 18, 2, 24, 8, 30, 14, 36, 22, 42, 40]).fill(0xc9a46b)
      .poly([0, 40, 6, 18, 12, 10, 18, 2, 24, 8, 30, 14, 36, 22, 42, 40]).stroke({ width: 2, color: 0x7a5a32 })
      .ellipse(15, 24, 3, 4).ellipse(27, 30, 3, 4).ellipse(20, 14, 2, 3).fill(0x3a2716);
    const capullo = new Graphics()
      .ellipse(16, 16, 9, 13).fill(0xffffff)
      .moveTo(8, 11).lineTo(24, 11).moveTo(7, 17).lineTo(25, 17).moveTo(9, 23).lineTo(23, 23)
      .stroke({ width: 1.5, color: 0x8a7a5a });
    const restos = new Graphics()
      .poly([4, 22, 8, 8, 14, 16, 16, 4, 18, 16, 24, 8, 28, 22]).fill(0xb8a06a)
      .rect(4, 22, 24, 5).fill(0x8c7748);
    this.apariencias.set(ENT_OBRERA, { tex: tex(obrera), escala: 1 / 32, tinte: true, capa: 1 });
    this.apariencias.set(ENT_SOLDADO, { tex: tex(soldado), escala: 1.2 / 32, tinte: true, capa: 2 });
    this.apariencias.set(ENT_TERMITA, { tex: tex(termita), escala: 1.05 / 32, tinte: false, capa: 2 });
    this.apariencias.set(ENT_REINA, { tex: tex(reina), escala: 1.7 / 32, tinte: true, capa: 3 });
    this.apariencias.set(ENT_TERMITERO, { tex: tex(termitero), escala: 3.2 / 42, tinte: false, capa: 0, abajo: true });
    this.apariencias.set(ENT_CAPULLO, { tex: tex(capullo), escala: 1.2 / 32, tinte: true, capa: 3 });
    this.apariencias.set(ENT_RESTOS, { tex: tex(restos), escala: 1.3 / 32, tinte: false, capa: 3 });
  }

  /** Espacio que tapan las barras de arriba y abajo; se llama si cambian de alto. */
  fijarMargenes(arriba: number, abajo: number): void {
    if (arriba === this.margenSuperior && abajo === this.margenInferior) return;
    this.margenSuperior = arriba;
    this.margenInferior = abajo;
    this.ajustar();
  }

  /** Centra la camara en una celda con un zoom dado (1 = mapa completo). */
  centrarEn(x: number, y: number, zoom: number): void {
    this.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
    this.camX = x;
    this.camY = y;
    this.aplicarCamara();
  }

  /** Dibuja el estado; llamar en cada cuadro. */
  dibujar(estado: EstadoCliente): void {
    if (estado.mapaCompletoSucio) {
      for (let i = 0; i < estado.celdas.length; i++) this.pintarCelda(i, estado.celdas[i]);
      estado.mapaCompletoSucio = false;
      estado.sucias.clear();
      this.subirMapa();
    } else if (estado.sucias.size) {
      for (const i of estado.sucias) this.pintarCelda(i, estado.celdas[i]);
      estado.sucias.clear();
      this.subirMapa();
    }

    const ahora = performance.now();
    const a = estado.alfa(ahora);
    const t = ahora / 90;
    for (const [id, v] of this.sprites) {
      const e = estado.entidades.get(id);
      if (!e || e.tipo !== v.tipo) { v.sp.destroy(); this.sprites.delete(id); }
    }
    const det = this.capaDetalles;
    det.clear();
    for (const e of estado.entidades.values()) {
      const ap = this.apariencias.get(e.tipo);
      if (!ap) continue;
      let v = this.sprites.get(e.id);
      if (!v) {
        const sp = new Sprite(ap.tex);
        sp.anchor.set(0.5, ap.abajo ? 1 : 0.5);
        if (ap.tinte && e.nido !== NIDO_ENEMIGO) sp.tint = COLORES_NIDO[e.nido % COLORES_NIDO.length];
        sp.scale.set(ap.escala);
        sp.zIndex = ap.capa;
        this.capaHormigas.addChild(sp);
        v = { sp, tipo: e.tipo };
        this.sprites.set(e.id, v);
      }
      const sp = v.sp;
      // Interpolacion: entre el snapshot anterior y el ultimo, para que se vea fluido a 10 Hz.
      const x = e.px + (e.x - e.px) * a;
      const y = e.py + (e.y - e.py) * a;
      sp.position.set(x, ap.abajo ? y + 0.5 : y);
      const dx = e.x - e.px;
      if (Math.abs(dx) > 0.01 && !ap.abajo) sp.scale.x = Math.abs(sp.scale.x) * (dx < 0 ? -1 : 1);
      // Excavando se mueve un poco; la reina desfallecida queda de lado y palida.
      const desf = e.estado === EST_DESFALLECIDA;
      sp.rotation = desf ? Math.PI / 2 : e.estado === EST_EXCAVANDO ? Math.sin(t + e.id) * 0.4 : 0;
      sp.alpha = desf ? 0.55 : 1;
      if (e.estado === EST_CARGANDO && e.tipo === ENT_OBRERA) det.circle(x + 0.25, y - 0.3, 0.2).fill(0xf5d547);
      // Barra de vida para lo importante, o para quien esta herido.
      const importante = e.tipo === ENT_REINA || e.tipo === ENT_TERMITERO || e.tipo === ENT_CAPULLO || e.tipo === ENT_RESTOS;
      if (importante || e.vida < 31) {
        const w = e.tipo === ENT_TERMITERO ? 2.6 : importante ? 1.6 : 0.9;
        const by = e.tipo === ENT_TERMITERO ? y - 3 : y - (importante ? 1.15 : 0.7);
        det.rect(x - w / 2, by, w, 0.18).fill(0x2b1d14);
        det.rect(x - w / 2, by, (w * e.vida) / 31, 0.18).fill(e.nido === NIDO_ENEMIGO ? 0xd9534f : e.vida > 10 ? 0x7bd36b : 0xf0ad4e);
      }
    }
    if (this.pendientes.length && this.onMarcar) {
      this.onMarcar(this.pendientes, this.modo !== 'borrar');
      this.pendientes = [];
    }
  }

  alCuadro(fn: () => void): void {
    this.app.ticker.add(fn);
  }

  private pintarCelda(i: number, b: number): void {
    const tipo = tipoDe(b);
    let c = COLOR_TIPO[tipo] ?? 0xff00ff;
    const y = Math.floor(i / ANCHO);
    if (tipo === AIRE && y === FILAS_SUPERFICIE - 1) c = 0x6fae4a; // pasto
    if (tipo === TIERRA || tipo === ROCA) c = mezclar(c, ruido(i) > 0 ? 0xffffff : 0x000000, Math.abs(ruido(i)));
    const m = marcaDe(b);
    if (m >= 0) c = mezclar(c, COLORES_NIDO[m % COLORES_NIDO.length], (i + y) % 2 ? 0.55 : 0.35);
    const o = i * 4;
    this.img.data[o] = c >> 16;
    this.img.data[o + 1] = (c >> 8) & 255;
    this.img.data[o + 2] = c & 255;
    this.img.data[o + 3] = 255;
  }

  private subirMapa(): void {
    this.ctx.putImageData(this.img, 0, 0);
    this.texMapa.source.update();
  }

  // ---------- Camara ----------

  private ajustar(): void {
    const w = this.app.screen.width;
    const h = this.app.screen.height - this.margenSuperior - this.margenInferior;
    this.escalaBase = Math.max(1, Math.min(w / ANCHO, h / ALTO));
    this.app.stage.hitArea = this.app.screen;
    this.aplicarCamara();
  }

  private aplicarCamara(): void {
    const w = this.app.screen.width;
    const h = this.app.screen.height - this.margenSuperior - this.margenInferior;
    const esc = this.escalaBase * this.zoom;
    // No dejar que el mapa se salga de la pantalla.
    const medioW = w / 2 / esc, medioH = h / 2 / esc;
    this.camX = ANCHO <= 2 * medioW ? ANCHO / 2 : Math.min(ANCHO - medioW, Math.max(medioW, this.camX));
    this.camY = ALTO <= 2 * medioH ? ALTO / 2 : Math.min(ALTO - medioH, Math.max(medioH, this.camY));
    this.mundo.scale.set(esc);
    this.mundo.position.set(
      Math.round(w / 2 - this.camX * esc),
      Math.round(this.margenSuperior + h / 2 - this.camY * esc),
    );
  }

  /** Zoom manteniendo fijo el punto de pantalla (sx, sy). */
  private zoomEn(factor: number, sx: number, sy: number): void {
    const antes = this.mundo.toLocal({ x: sx, y: sy });
    this.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, this.zoom * factor));
    this.aplicarCamara();
    const despues = this.mundo.toLocal({ x: sx, y: sy });
    this.camX += antes.x - despues.x;
    this.camY += antes.y - despues.y;
    this.aplicarCamara();
  }

  private moverPantalla(dx: number, dy: number): void {
    const esc = this.escalaBase * this.zoom;
    this.camX -= dx / esc;
    this.camY -= dy / esc;
    this.aplicarCamara();
  }

  // ---------- Entrada ----------

  private instalarEntrada(): void {
    const st = this.app.stage;
    st.eventMode = 'static';
    const celdaDe = (gx: number, gy: number): number => {
      const p = this.mundo.toLocal({ x: gx, y: gy });
      const x = Math.floor(p.x), y = Math.floor(p.y);
      return dentro(x, y) ? indice(x, y) : -1;
    };
    const pintar = (gx: number, gy: number): void => {
      const i = celdaDe(gx, gy);
      if (i < 0 || this.trazo.has(i)) return;
      this.trazo.add(i);
      this.pendientes.push(i);
    };
    const datosPellizco = (): { dist: number; cx: number; cy: number } => {
      const [a, b] = [...this.punteros.values()];
      return { dist: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    };

    st.on('pointerdown', (e: FederatedPointerEvent) => {
      this.punteros.set(e.pointerId, { x: e.global.x, y: e.global.y });
      if (this.punteros.size >= 2) {
        // Segundo dedo: deja lo que hacia el primero y pasa a zoom.
        this.arrastre = 'pellizco';
        this.pellizco = datosPellizco();
        return;
      }
      this.ultimo = { x: e.global.x, y: e.global.y };
      const botonMover = e.pointerType === 'mouse' && e.button !== 0;
      if (this.modo === 'mover' || botonMover || !this.onMarcar) {
        this.arrastre = 'mover';
      } else {
        this.arrastre = 'pintar';
        this.trazo.clear();
        pintar(e.global.x, e.global.y);
      }
    });
    st.on('pointermove', (e: FederatedPointerEvent) => {
      if (!this.punteros.has(e.pointerId)) return;
      this.punteros.set(e.pointerId, { x: e.global.x, y: e.global.y });
      if (this.arrastre === 'pellizco' && this.punteros.size >= 2) {
        const p = datosPellizco();
        if (this.pellizco.dist > 0) this.zoomEn(p.dist / this.pellizco.dist, p.cx, p.cy);
        this.moverPantalla(p.cx - this.pellizco.cx, p.cy - this.pellizco.cy);
        this.pellizco = p;
      } else if (this.arrastre === 'mover') {
        this.moverPantalla(e.global.x - this.ultimo.x, e.global.y - this.ultimo.y);
        this.ultimo = { x: e.global.x, y: e.global.y };
      } else if (this.arrastre === 'pintar') {
        // Rellenar entre el punto anterior y este, para no dejar huecos al arrastrar rapido.
        const pasos = Math.ceil(Math.hypot(e.global.x - this.ultimo.x, e.global.y - this.ultimo.y) / 3) || 1;
        for (let k = 1; k <= pasos; k++) {
          pintar(
            this.ultimo.x + ((e.global.x - this.ultimo.x) * k) / pasos,
            this.ultimo.y + ((e.global.y - this.ultimo.y) * k) / pasos,
          );
        }
        this.ultimo = { x: e.global.x, y: e.global.y };
      }
    });
    const fin = (e: FederatedPointerEvent): void => {
      this.punteros.delete(e.pointerId);
      if (this.punteros.size === 0) this.arrastre = 'ninguno';
      else if (this.punteros.size === 1) {
        // Queda un dedo tras el pellizco: sigue moviendo la camara, sin pintar.
        const [p] = [...this.punteros.values()];
        this.ultimo = { ...p };
        this.arrastre = 'mover';
      }
    };
    st.on('pointerup', fin);
    st.on('pointerupoutside', fin);
    st.on('pointercancel', fin);
    st.on('wheel', e => {
      this.zoomEn(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.global.x, e.global.y);
    });
  }
}
