// Punto de entrada: portada, sala de espera y arranque de la partida.
//
// Host (PC por cable): corre la simulacion en un Web Worker, dibuja lo mismo que
// los telefonos y reenvia cada snapshot a todos.
// Telefono: solo recibe el mapa y los snapshots y los dibuja (en el Hito 3 manda ordenes).

import { SalaHost, SalaCliente, codigoAleatorio } from './red/sala.ts';
import { Vista } from './render/vista.ts';
import { EstadoCliente, codificarMapa } from './compartido/protocolo.ts';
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

function hex(c: number): string { return '#' + c.toString(16).padStart(6, '0'); }

function mostrarLobby(codigo: string, esHost: boolean): void {
  $('inicio').hidden = true;
  $('lobby').hidden = false;
  $('codSala').textContent = codigo;
  $('empezar').hidden = !esHost;
  $('esperando').hidden = esHost;
  $('hudSala').textContent = codigo;
}

function pintarJugadores(nombres: string[]): void {
  const ol = $('listaJugadores');
  ol.replaceChildren(...nombres.map((n, i) => {
    const li = document.createElement('li');
    const p = document.createElement('span');
    p.className = 'punto';
    p.style.background = hex(COLORES_NIDO[i % COLORES_NIDO.length]);
    li.append(p, ' ' + n + (i === 0 ? ' (host)' : ''));
    return li;
  }));
}

async function entrarAlJuego(semilla: string, rol: string): Promise<Vista> {
  $('portada').hidden = true;
  $('hud').hidden = false;
  document.body.classList.add('jugando');
  $('hudSemilla').textContent = semilla;
  $('hudRol').textContent = rol;
  if (!vista) {
    vista = new Vista();
    await vista.iniciar($('juego'), $('hud').offsetHeight);
    const v = vista;
    v.alCuadro(() => v.dibujar(est));
    new ResizeObserver(() => v.fijarMargen($('hud').offsetHeight)).observe($('hud'));
  }
  return vista;
}

// ---------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------

async function crearSala(nombre: string): Promise<void> {
  const worker = new Worker(new URL('./sim/worker.ts', import.meta.url), { type: 'module' });
  const sala = new SalaHost(nombre, {
    estado,
    jugadores: pintarJugadores,
    mapaActual: () => (est.tieneMapa ? codificarMapa(est.tick, est.celdas) : null),
  });
  worker.onmessage = (ev: MessageEvent) => {
    const buf = ev.data as ArrayBuffer;
    est.aplicar(buf);
    sala.difundir(buf);
  };
  worker.onerror = e => estado('Error en la simulacion: ' + e.message);

  estado('Creando sala...');
  const codigo = await sala.crear();
  mostrarLobby(codigo, true);
  pintarJugadores(sala.nombres());
  estado('Comparte el codigo con tus amigos. Puedes empezar solo para probar.');

  $('empezar').onclick = async () => {
    const semilla = codigoAleatorio();
    const nidos = sala.iniciar(semilla);
    worker.postMessage({ t: 'iniciar', nidos, semilla } satisfies OrdenWorker);
    const v = await entrarAlJuego(semilla, 'Host · ' + nidos + (nidos === 1 ? ' nido' : ' nidos'));
    v.puedeMarcar = true;
    $('controles').hidden = false;
    const sel = $<HTMLSelectElement>('selNido');
    sel.replaceChildren(...Array.from({ length: nidos }, (_, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = 'Nido ' + (i + 1) + ' · ' + (sala.nombres()[i] ?? '');
      return o;
    }));
    v.onMarcar = (celdas, poner) =>
      worker.postMessage({ t: 'marcar', celdas, nido: Number(sel.value), poner } satisfies OrdenWorker);
    $('btnModo').onclick = () => {
      v.modoPoner = !v.modoPoner;
      $('btnModo').textContent = v.modoPoner ? 'Modo: excavar' : 'Modo: borrar marca';
    };
    estado('Arrastra sobre la tierra para marcar tuneles.');
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && sala.enCurso) {
      estado('Ojo: deja esta pestana visible; algunos navegadores frenan las pestanas ocultas.');
    }
  });
}

// ---------------------------------------------------------------------------
// Telefono
// ---------------------------------------------------------------------------

async function unirse(nombre: string, codigo: string): Promise<void> {
  let enJuego = false;
  const sala = new SalaCliente(nombre, {
    estado,
    jugadores: nombres => pintarJugadores(nombres),
    inicio: (indice, nidos, semilla) => {
      const rol = indice >= 0 ? 'Eres el nido ' + (indice + 1) + ' de ' + nidos : 'Espectador';
      if (indice >= 0) $('hudRol').style.color = hex(COLORES_NIDO[indice % COLORES_NIDO.length]);
      enJuego = true;
      void entrarAlJuego(semilla, rol);
    },
    binario: buf => { est.aplicar(buf); },
    ping: ms => { $('hudPing').textContent = 'Ping ' + ms.toFixed(0) + ' ms'; },
  });
  estado('Buscando la sala...');
  mostrarLobby(codigo, false);
  await sala.unirse(codigo);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sala.reintentar();
  });
  // Si al volver no llega nada en un rato, avisar.
  setInterval(() => {
    if (enJuego && !sala.estaConectado()) estado('Reconectando con el host...');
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
  if (!/^[A-Z0-9]{4}$/.test(codigo)) { estado('El codigo tiene 4 caracteres.'); return; }
  $<HTMLButtonElement>('unirse').disabled = true;
  unirse($<HTMLInputElement>('nombre').value, codigo).catch(e => {
    estado('No se pudo unir: ' + (e as Error).message);
    $<HTMLButtonElement>('unirse').disabled = false;
  });
};
