// Dibujo con PixiJS (WebGL). Lo usan igual el host y los telefonos: todos dibujan
// el EstadoCliente reconstruido a partir de los snapshots, nunca la simulacion directa.

import { Application, Container, Graphics, Sprite, Texture, type FederatedPointerEvent } from 'pixi.js';
import {
  ANCHO, ALTO, FILAS_SUPERFICIE, TIERRA, TUNEL, ROCA, AIRE, NIDO, COMIDA,
  COLORES_NIDO, tipoDe, marcaDe, indice, dentro,
} from '../compartido/mapa.ts';
import { type EstadoCliente, ENT_REINA, EST_EXCAVANDO } from '../compartido/protocolo.ts';

const COLOR_TIPO: Record<number, number> = {
  [TIERRA]: 0x7a5532,
  [TUNEL]: 0x2b1d14,
  [ROCA]: 0x6c6a70,
  [AIRE]: 0x8cc4e6,
  [NIDO]: 0x4e301c,
  [COMIDA]: 0xd6e26a,
};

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
  /** Se llama con lotes de celdas cuando el host pinta o borra marcas. */
  onMarcar: ((celdas: number[], poner: boolean) => void) | null = null;
  puedeMarcar = false;
  modoPoner = true;

  private readonly app = new Application();
  private readonly mundo = new Container();
  private readonly capaHormigas = new Container();
  private readonly lienzo = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly img: ImageData;
  private texMapa!: Texture;
  private texObrera!: Texture;
  private texReina!: Texture;
  private readonly sprites = new Map<number, Sprite>();
  private tam = 8;
  private margenSuperior = 0;
  private pintando = false;
  private readonly trazo = new Set<number>();
  private pendientes: number[] = [];

  constructor() {
    this.lienzo.width = ANCHO;
    this.lienzo.height = ALTO;
    this.ctx = this.lienzo.getContext('2d')!;
    this.img = this.ctx.createImageData(ANCHO, ALTO);
  }

  async iniciar(contenedor: HTMLElement, margenSuperior: number): Promise<void> {
    this.margenSuperior = margenSuperior;
    await this.app.init({
      resizeTo: contenedor,
      background: 0x1b1410,
      antialias: false,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
    });
    contenedor.appendChild(this.app.canvas);

    this.texMapa = Texture.from(this.lienzo);
    this.texMapa.source.scaleMode = 'nearest';
    const mapa = new Sprite(this.texMapa);
    this.capaHormigas.sortableChildren = true;
    this.mundo.addChild(mapa, this.capaHormigas);
    this.app.stage.addChild(this.mundo);

    // Texturas originales: obrera = cuerpo de tres segmentos; reina = cuerpo grande con corona.
    const g = new Graphics()
      .circle(10, 16, 5).circle(16, 16, 4).circle(23, 16, 6).fill(0xffffff)
      .moveTo(14, 16).lineTo(10, 8).moveTo(16, 16).lineTo(16, 7).moveTo(18, 16).lineTo(22, 8)
      .moveTo(14, 16).lineTo(10, 24).moveTo(16, 16).lineTo(16, 25).moveTo(18, 16).lineTo(22, 24)
      .stroke({ width: 1.5, color: 0xffffff });
    this.texObrera = this.app.renderer.generateTexture(g);
    const r = new Graphics()
      .circle(16, 16, 13).fill(0xffffff)
      .circle(16, 16, 13).stroke({ width: 3, color: 0x2b1d14 })
      .poly([9, 10, 12, 3, 16, 8, 20, 3, 23, 10]).fill(0xffe9a8);
    this.texReina = this.app.renderer.generateTexture(r);
    g.destroy(); r.destroy();

    this.app.renderer.on('resize', () => this.ajustar());
    this.ajustar();
    this.instalarEntrada();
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

    const t = performance.now() / 90;
    for (const [id, sp] of this.sprites) {
      if (!estado.entidades.has(id)) { sp.destroy(); this.sprites.delete(id); }
    }
    for (const e of estado.entidades.values()) {
      let sp = this.sprites.get(e.id);
      if (!sp) {
        const reina = e.tipo === ENT_REINA;
        sp = new Sprite(reina ? this.texReina : this.texObrera);
        sp.anchor.set(0.5);
        sp.tint = COLORES_NIDO[e.nido % COLORES_NIDO.length];
        sp.scale.set((reina ? 1.7 : 1.0) / 32);
        sp.zIndex = reina ? 1 : 0;
        this.capaHormigas.addChild(sp);
        this.sprites.set(e.id, sp);
      }
      sp.position.set(e.x, e.y);
      // Excavando: se mueve un poco, para que se note quien trabaja.
      sp.rotation = e.estado === EST_EXCAVANDO ? Math.sin(t + e.id) * 0.4 : 0;
    }
    if (this.pendientes.length && this.onMarcar) {
      this.onMarcar(this.pendientes, this.modoPoner);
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

  /** Espacio reservado arriba para la barra de estado; se llama si la barra cambia de alto. */
  fijarMargen(px: number): void {
    if (px === this.margenSuperior) return;
    this.margenSuperior = px;
    this.ajustar();
  }

  /** Ajusta el mapa a la pantalla (el zoom y el arrastre llegan en el Hito 3). */
  private ajustar(): void {
    const w = this.app.screen.width;
    const h = this.app.screen.height - this.margenSuperior;
    this.tam = Math.max(1, Math.min(w / ANCHO, h / ALTO));
    this.mundo.scale.set(this.tam);
    this.mundo.position.set(
      Math.round((w - ANCHO * this.tam) / 2),
      Math.round(this.margenSuperior + (h - ALTO * this.tam) / 2),
    );
    this.app.stage.hitArea = this.app.screen;
  }

  private instalarEntrada(): void {
    const st = this.app.stage;
    st.eventMode = 'static';
    const celdaDe = (e: FederatedPointerEvent): number => {
      const p = this.mundo.toLocal(e.global);
      const x = Math.floor(p.x), y = Math.floor(p.y);
      return dentro(x, y) ? indice(x, y) : -1;
    };
    const tocar = (e: FederatedPointerEvent): void => {
      if (!this.pintando) return;
      const i = celdaDe(e);
      if (i < 0 || this.trazo.has(i)) return;
      this.trazo.add(i);
      this.pendientes.push(i);
    };
    st.on('pointerdown', e => {
      if (!this.puedeMarcar) return;
      this.pintando = true;
      this.trazo.clear();
      tocar(e);
    });
    st.on('pointermove', tocar);
    const fin = (): void => { this.pintando = false; };
    st.on('pointerup', fin);
    st.on('pointerupoutside', fin);
  }
}
