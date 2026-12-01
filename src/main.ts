// Punto de entrada: portada, sala de espera y arranque de la partida.
//
// Moderador (PC por cable): corre la simulacion en un Web Worker, ve todo el mapa y
// reenvia cada snapshot a los telefonos. No tiene nido.
// Telefono: recibe el mapa y los snapshots, los dibuja y manda sus ordenes al moderador.

import { SalaHost, SalaCliente, codigoAleatorio, type JugadorSala } from './red/sala.ts';
import { Vista, type Modo } from './render/vista.ts';
import { EstadoCliente, codificarMapa, type MensajeControl } from './compartido/protocolo.ts';
import { COLORES_NIDO } from './compartido/mapa.ts';
import type { OrdenWorker } from './sim/worker.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const estado = (t: string): void => { $('estado').textContent = t; $('hudEstado').textContent = t; };

const est = new EstadoCliente();
let vista: Vista | null = null;
// Con ?depurar en la URL se puede inspeccionar el estado desde la consola del navegador.
if (new URLSearchParams(location.search).has('depurar')) {
  (window as unknown as { hormiguero: unknown }).hormiguero = { est };
}

const hex = (c: number): string => '#' + c.toString(16).padStart(6, '0');
const colorNido = (i: number): string => hex(COLORES_NIDO[i % COLORES_NIDO.length]);

function punto(i: number): HTMLSpanElement {
  const p = document.createElement('span');
  p.className = 'punto';
  p.style.background = i >= 0 ? colorNido(i) : '#777';
  return p;
}

function mostrarLobby(codigo: string, esModerador: boolean): void {
  $('inicio').hidden = true;
  $('lobby').hidden = false;
  $('codSala').textContent = codigo;
  $('empezar').hidden = !esModerador;
  $('esperando').hidden = esModerador;
  $('hudSala').textContent = codigo;
}

/** Lista de la sala de espera; el orden es el de los nidos. */
function pintarLobby(moderador: string, nombres: string[]): void {
  $('nombreModerador').textContent = moderador;
  const ol = $('listaJugadores');
  ol.replaceChildren(...nombres.map((n, i) => {
    const li = document.createElement('li');
    li.append(punto(i), ' ' + n);
    return li;
  }));
  if (!nombres.length) ol.replaceChildren(Object.assign(document.createElement('li'), { textContent: 'Nadie todavía…' }));
}

let cartelReloj: ReturnType<typeof setTimeout> | undefined;
function cartel(texto: string, ms = 0): void {
  const c = $('cartel');
  c.textContent = texto;
  c.hidden = !texto;
  clearTimeout(cartelReloj);
  if (ms) cartelReloj = setTimeout(() => { c.hidden = true; }, ms);
}

async function entrarAlJuego(rol: string, color?: string): Promise<Vista> {
  $('portada').hidden = true;
  $('hud').hidden = false;
  document.body.classList.add('jugando');
  $('hudRol').textContent = rol;
  if (color) $('hudRol').style.color = color;
  if (!vista) {
    vista = new Vista();
    await vista.iniciar($('juego'));
    const v = vista;
    v.alCuadro(() => v.dibujar(est));
    const margenes = (): void =>
      v.fijarMargenes($('hud').offsetHeight, $('barraJugador').hidden ? 0 : $('barraJugador').offsetHeight);
    const ro = new ResizeObserver(margenes);
    ro.observe($('hud'));
    ro.observe($('barraJugador'));
    margenes();
  }
  return vista;
}

// ---------------------------------------------------------------------------
// Moderador (host)
// ---------------------------------------------------------------------------

async function crearSala(nombre: string): Promise<void> {
  const worker = new Worker(new URL('./sim/worker.ts', import.meta.url), { type: 'module' });
  const ordenar = (o: OrdenWorker): void => worker.postMessage(o);
  let listaActual: JugadorSala[] = [];

  const sala = new SalaHost(nombre, {
    estado,
    jugadores: lista => {
      listaActual = lista;
      if (!sala.enCurso) {
        pintarLobby(sala.moderador, lista.map(j => j.nombre));
        $<HTMLButtonElement>('empezar').disabled = lista.length === 0;
      }
      pintarPanel();
    },
    mapaActual: () => (est.tieneMapa ? codificarMapa(est.tick, est.celdas) : null),
    orden: (nido, m: MensajeControl) => {
      if (m.t === 'marcar') ordenar({ t: 'marcar', celdas: m.celdas, nido, poner: m.poner === true });
    },
  });

  function pintarPanel(): void {
    const ul = $('listaPanel');
    ul.replaceChildren(...listaActual.map(j => {
      const li = document.createElement('li');
      const n = document.createElement('span');
      n.className = 'nombre';
      n.textContent = j.nombre + (j.indice >= 0 ? ' · nido ' + (j.indice + 1) : ' · espectador');
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Expulsar';
      b.onclick = () => { if (confirm('¿Expulsar a ' + j.nombre + '? No podrá volver a esta sala.')) sala.expulsar(j.id); };
      li.append(punto(j.indice), n, b);
      return li;
    }));
    if (!listaActual.length) {
      ul.replaceChildren(Object.assign(document.createElement('li'), { textContent: 'No hay jugadores conectados.' }));
    }
  }

  worker.onmessage = (ev: MessageEvent) => {
    const buf = ev.data as ArrayBuffer;
    est.aplicar(buf);
    sala.difundir(buf);
  };
  worker.onerror = e => estado('Error en la simulacion: ' + e.message);

  estado('Creando sala...');
  const codigo = await sala.crear();
  mostrarLobby(codigo, true);
  pintarLobby(sala.moderador, []);
  estado('Comparte el codigo. Empieza cuando todos aparezcan en la lista.');

  $('empezar').onclick = async () => {
    const semilla = codigoAleatorio();
    const nidos = sala.iniciar(semilla);
    if (!nidos) { estado('Hace falta al menos un jugador.'); return; }
    ordenar({ t: 'iniciar', nidos, semilla });
    await entrarAlJuego('Moderador · ' + nidos + (nidos === 1 ? ' nido' : ' nidos') + ' · semilla ' + semilla);
    $('controlesModerador').hidden = false;
    estado('Rueda: zoom. Arrastrar: mover la camara.');
  };

  $('btnPausa').onclick = () => {
    const p = !sala.pausado;
    sala.pausar(p);
    ordenar({ t: 'pausar', pausado: p });
    $('btnPausa').textContent = p ? '▶ Reanudar' : '⏸ Pausar';
    cartel(p ? '⏸ Partida en pausa' : '');
  };
  $('btnJugadores').onclick = () => { pintarPanel(); $('panelJugadores').hidden = false; };
  $('cerrarPanel').onclick = () => { $('panelJugadores').hidden = true; };

  window.addEventListener('beforeunload', e => { if (sala.enCurso) e.preventDefault(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && sala.enCurso) {
      estado('Ojo: deja esta pestana visible; algunos navegadores frenan las pestanas ocultas.');
    }
  });
}

// ---------------------------------------------------------------------------
// Telefono (jugador)
// ---------------------------------------------------------------------------

async function unirse(nombre: string, codigo: string): Promise<void> {
  let enJuego = false;
  let miNido = -1;
  let nidos = 1;

  const centrarMiNido = (): void => {
    if (!vista || miNido < 0) return;
    // Misma formula con la que la simulacion reparte los nidos a lo ancho del mapa.
    vista.centrarEn(Math.floor(((miNido + 0.5) * 96) / nidos), 14, 3);
  };

  const sala = new SalaCliente(nombre, {
    estado,
    jugadores: (moderador, nombres, enCurso) => { if (!enCurso) pintarLobby(moderador, nombres); },
    inicio: async (indice, n) => {
      const primeraVez = !enJuego;
      enJuego = true;
      miNido = indice;
      nidos = Math.max(1, n);
      const v = await entrarAlJuego(
        indice >= 0 ? 'Nido ' + (indice + 1) + ' de ' + nidos : 'Espectador',
        indice >= 0 ? colorNido(indice) : undefined,
      );
      if (indice >= 0) {
        $('barraJugador').hidden = false;
        v.onMarcar = (celdas, poner) => sala.enviar({ t: 'marcar', celdas, poner });
        if (primeraVez) {
          cartel('Toca ⛏ Excavar y arrastra sobre la tierra para abrir túneles', 6000);
          centrarMiNido();
        }
      }
    },
    binario: buf => { est.aplicar(buf); },
    ping: ms => { $('hudPing').textContent = ms.toFixed(0) + ' ms'; },
    pausa: p => cartel(p ? '⏸ El moderador pausó la partida' : ''),
    expulsado: () => {
      document.body.classList.remove('jugando');
      $('hud').hidden = true;
      $('barraJugador').hidden = true;
      $('juego').hidden = true;
      $('portada').hidden = false;
      $('lobby').hidden = true;
      estado('El moderador te saco de la sala.');
    },
  });

  // Barra de modos del jugador.
  for (const b of document.querySelectorAll<HTMLButtonElement>('#barraJugador [data-modo]')) {
    b.onclick = () => {
      if (vista) vista.modo = b.dataset.modo as Modo;
      for (const o of document.querySelectorAll('#barraJugador [data-modo]')) o.classList.toggle('activo', o === b);
    };
  }
  $('btnMiNido').onclick = centrarMiNido;

  estado('Buscando la sala...');
  mostrarLobby(codigo, false);
  await sala.unirse(codigo);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sala.reintentar();
  });
  setInterval(() => {
    if (enJuego && !sala.estaConectado()) estado('Reconectando con el moderador...');
  }, 3000);
}

// ---------------------------------------------------------------------------

$('crear').onclick = () => {
  $<HTMLButtonElement>('crear').disabled = true;
  crearSala($<HTMLInputElement>('nombre').value).catch(e => {
    estado('No se pudo crear la sala: ' + (e as Error).message);
    $<HTMLButtonElement>('crear').disabled = false;
  });
};

$('unirse').onclick = () => {
  const codigo = $<HTMLInputElement>('codigo').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(codigo)) { estado('Escribe el codigo de 4 caracteres que te paso el moderador.'); return; }
  $<HTMLButtonElement>('unirse').disabled = true;
  unirse($<HTMLInputElement>('nombre').value, codigo).catch(e => {
    estado('No se pudo unir: ' + (e as Error).message);
    $<HTMLButtonElement>('unirse').disabled = false;
  });
};
