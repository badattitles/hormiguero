// Punto de entrada: portada, sala de espera y arranque de la partida.
//
// Moderador (PC por cable): corre la simulacion en un Web Worker, ve todo el mapa y
// reenvia cada snapshot a los telefonos. No tiene nido.
// Telefono: recibe el mapa y los snapshots, los dibuja y manda sus ordenes al moderador.

import { SalaHost, SalaCliente, codigoAleatorio, type JugadorSala } from './red/sala.ts';
import { Vista, type Modo } from './render/vista.ts';
import {
  EstadoCliente, codificarMapa, type MensajeControl, type ResumenPartida,
  NIDO_VIVO, NIDO_CAIDO, NIDO_ELIMINADO, FASE_VICTORIA, FASE_DERROTA,
} from './compartido/protocolo.ts';
import { COLORES_NIDO, ANCHO, FILAS_SUPERFICIE } from './compartido/mapa.ts';
import {
  CASTAS, POBLACION_MAXIMA, mecanicaPorId, sacarMecanica, COSTO_JALEA, APORTE_RECETA, APORTE_POZO,
} from './compartido/reglas.ts';
import type { OrdenWorker, AvisoWorker } from './sim/worker.ts';
import type { GuardadoMundo } from './sim/mundo.ts';
import { sonidos, alternarSonido, sonidoActivo } from './sonido.ts';

// App instalable: guarda los archivos para abrir rapido (solo en la version publicada).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('./sw.js').catch(() => { /* sin service worker tambien funciona */ });
}

/** Mantiene la pantalla encendida durante la partida (evita que el iPhone se bloquee y corte la conexion). */
let bloqueoPantalla: WakeLockSentinel | null = null;
async function mantenerDespierto(): Promise<void> {
  if (!document.body.classList.contains('jugando') || document.visibilityState !== 'visible') return;
  if (bloqueoPantalla && !bloqueoPantalla.released) return;
  try { bloqueoPantalla = await navigator.wakeLock?.request('screen') ?? null; } catch { /* no soportado o sin permiso */ }
}
document.addEventListener('visibilitychange', () => { void mantenerDespierto(); });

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
const reloj = (s: number): string => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');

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
function cartel(texto: string, ms = 0, detalle = '', grande = false): void {
  const c = $('cartel');
  c.textContent = texto;
  if (detalle) c.append(Object.assign(document.createElement('small'), { textContent: detalle }));
  c.hidden = !texto;
  c.classList.toggle('grande', grande);
  clearTimeout(cartelReloj);
  if (ms) cartelReloj = setTimeout(() => { c.hidden = true; }, ms);
}

async function entrarAlJuego(rol: string, color?: string): Promise<Vista> {
  $('portada').hidden = true;
  $('hud').hidden = false;
  document.body.classList.add('jugando');
  void mantenerDespierto();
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

/** Avisos que ven todos: reinas caidas, rescates, eliminaciones y final de partida. */
function vigilarEventos(nombre: (k: number) => string, alFinal: (r: ResumenPartida) => void): (r: ResumenPartida) => void {
  let anterior: number[] = [];
  let fase = 0;
  return r => {
    r.nidos.forEach((n, k) => {
      const antes = anterior[k];
      if (antes === undefined || antes === n.estado) return;
      const mec = mecanicaPorId(r.mecanica);
      if (n.estado === NIDO_CAIDO) { cartel('👑 Cayó la reina de ' + nombre(k), 7000, mec ? mec.texto : ''); sonidos.reinaCaida(); }
      else if (n.estado === NIDO_VIVO && antes === NIDO_CAIDO) { cartel('🎉 ¡Rescataron a la reina de ' + nombre(k) + '!', 5000); sonidos.rescate(); }
      else if (n.estado === NIDO_ELIMINADO) { cartel('💀 ' + nombre(k) + ' quedó eliminado', 6000); sonidos.eliminado(); }
    });
    anterior = r.nidos.map(n => n.estado);
    if (r.fase !== fase) {
      fase = r.fase;
      if (fase === FASE_VICTORIA) { cartel('🏆 ¡Victoria!', 0, 'Destruyeron todos los termiteros.', true); sonidos.victoria(); }
      else if (fase === FASE_DERROTA) { cartel('🪦 Derrota', 0, 'Cayeron todas las reinas.', true); sonidos.derrota(); }
      alFinal(r);
    }
    // Linea de alerta con los rescates en curso.
    const rescates = r.nidos
      .map((n, k) => n.estado === NIDO_CAIDO ? '🆘 ' + nombre(k) + ' ' + reloj(n.segundos) + ' · ' + n.progreso + '%' : '')
      .filter(Boolean);
    $('hudAlerta').textContent = rescates.join('   ');
  };
}

// ---------------------------------------------------------------------------
// Moderador (host)
// ---------------------------------------------------------------------------

const CLAVE_BOLSA = 'hormiguero-bolsa';
const CLAVE_PARTIDA = 'hormiguero-partida';
/** Una partida guardada vale por 12 horas. */
const VIGENCIA_GUARDADO = 12 * 3600 * 1000;

interface PartidaGuardada {
  codigo: string;
  semilla: string;
  mecanica: number;
  moderador: string;
  nombresNidos: string[];
  fecha: number;
  mundo: GuardadoMundo;
}

function leerPartida(): PartidaGuardada | null {
  try {
    const p = JSON.parse(localStorage.getItem(CLAVE_PARTIDA) ?? 'null') as PartidaGuardada | null;
    if (!p || !p.mundo || Date.now() - p.fecha > VIGENCIA_GUARDADO) return null;
    return p;
  } catch { return null; }
}
function borrarPartida(): void {
  try { localStorage.removeItem(CLAVE_PARTIDA); } catch { /* ignorar */ }
}

function elegirMecanica(jugadores: number): number {
  let bolsa: number[] = [];
  try { bolsa = JSON.parse(localStorage.getItem(CLAVE_BOLSA) ?? '[]'); } catch { bolsa = []; }
  if (!Array.isArray(bolsa) || !bolsa.every(n => Number.isInteger(n) && n >= 1 && n <= 6)) bolsa = [];
  const azar = (): number => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
  const id = sacarMecanica(bolsa, jugadores, azar);
  try { localStorage.setItem(CLAVE_BOLSA, JSON.stringify(bolsa)); } catch { /* sin almacenamiento: no pasa nada */ }
  return id;
}

async function crearSala(nombreModerador: string, reanudar: PartidaGuardada | null = null): Promise<void> {
  const worker = new Worker(new URL('./sim/worker.ts', import.meta.url), { type: 'module' });
  const ordenar = (o: OrdenWorker): void => worker.postMessage(o);
  let listaActual: JugadorSala[] = [];
  const nombresNidos: string[] = [];
  const nombre = (k: number): string => nombresNidos[k] ?? 'Nido ' + (k + 1);

  const sala = new SalaHost(nombreModerador, {
    estado,
    jugadores: lista => {
      listaActual = lista;
      for (const j of lista) if (j.indice >= 0) nombresNidos[j.indice] = j.nombre;
      if (!sala.enCurso) {
        pintarLobby(sala.moderador, lista.map(j => j.nombre));
        $<HTMLButtonElement>('empezar').disabled = lista.length === 0;
      }
      pintarPanel();
    },
    mapaActual: () => (est.tieneMapa ? codificarMapa(est.tick, est.celdas) : null),
    orden: (nido, m: MensajeControl) => {
      if (m.t === 'marcar') ordenar({ t: 'marcar', celdas: m.celdas, nido, poner: m.poner === true });
      else if (m.t === 'criar' || m.t === 'incursion' || m.t === 'ayudar' || m.t === 'aportar') ordenar({ t: 'orden', nido, orden: m });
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

  // Al terminar, la partida queda congelada y ya no se guarda.
  const eventos = vigilarEventos(nombre, () => { borrarPartida(); clearInterval(autoguardado); });
  // Guardado automatico cada 15 s, por si se cierra o se reinicia el PC del moderador.
  const autoguardado = setInterval(() => { if (sala.enCurso && !sala.pausado) ordenar({ t: 'exportar' }); }, 15000);
  let ultimoResumen = 0;
  worker.onmessage = (ev: MessageEvent) => {
    if (!(ev.data instanceof ArrayBuffer)) {
      const aviso = ev.data as AvisoWorker;
      if (aviso.t === 'error') estado('No se pudo cargar la partida: ' + aviso.texto);
      else if (aviso.t === 'guardado' && sala.enCurso) {
        const p: PartidaGuardada = {
          codigo: sala.codigo, semilla: sala.semilla, mecanica: sala.mecanica, moderador: sala.moderador,
          nombresNidos: sala.nombresNidos, fecha: Date.now(), mundo: aviso.guardado,
        };
        try { localStorage.setItem(CLAVE_PARTIDA, JSON.stringify(p)); } catch { /* sin espacio: seguimos sin guardar */ }
      }
      return;
    }
    const buf = ev.data;
    est.aplicar(buf);
    sala.difundir(buf);
    if (sala.enCurso && performance.now() - ultimoResumen > 500) {
      ultimoResumen = performance.now();
      const r = est.resumen;
      eventos(r);
      // Resumen de cada nido para el moderador.
      const cont = $('hudRecursos');
      cont.className = 'resumenNidos';
      cont.replaceChildren(...r.nidos.map((n, k) => {
        const s = document.createElement('span');
        const icono = n.estado === NIDO_VIVO ? '' : n.estado === NIDO_CAIDO ? '🆘' : '💀';
        s.append(punto(k), ' ' + nombre(k) + ' ' + icono + ' 🍯' + n.comida + ' 🐜' + n.obreras + ' ⚔' + n.soldados);
        return s;
      }), Object.assign(document.createElement('span'), {
        textContent: '🏚 ' + r.basesVivas + ' termiteros · 🪲 ' + r.enemigos + (r.mecanica === 3 ? ' · 🏦 ' + r.pozo : ''),
      }));
    }
  };
  worker.onerror = e => estado('Error en la simulacion: ' + e.message);

  if (reanudar) {
    estado('Reabriendo la sala ' + reanudar.codigo + '...');
    const codigo = await sala.crear(reanudar.codigo);
    $('hudSala').textContent = codigo;
    sala.restaurar(reanudar.semilla, reanudar.mecanica, reanudar.nombresNidos);
    reanudar.nombresNidos.forEach((n, k) => { nombresNidos[k] = n; });
    ordenar({ t: 'restaurar', guardado: reanudar.mundo, semilla: reanudar.semilla });
    const mec = mecanicaPorId(reanudar.mecanica);
    await entrarAlJuego('Moderador · semilla ' + reanudar.semilla + (mec ? ' · rescate: ' + mec.nombre : ''));
    $('controlesModerador').hidden = false;
    instalarControles();
    cartel('▶ Partida reanudada en la sala ' + codigo, 8000,
      codigo === reanudar.codigo
        ? 'Los jugadores se reconectan solos. Si alguien recargó la página, que entre con el mismo nombre.'
        : 'El código cambió: pásales el nuevo y que entren con el mismo nombre para recuperar su nido.');
    return;
  }

  estado('Creando sala...');
  const codigo = await sala.crear();
  mostrarLobby(codigo, true);
  pintarLobby(sala.moderador, []);
  estado('Comparte el codigo. Empieza cuando todos aparezcan en la lista.');

  $('empezar').onclick = async () => {
    borrarPartida();
    const semilla = codigoAleatorio();
    const mecanica = elegirMecanica(sala.jugadoresConNido());
    const nidos = sala.iniciar(semilla, mecanica);
    if (!nidos) { estado('Hace falta al menos un jugador.'); return; }
    ordenar({ t: 'iniciar', nidos, semilla, mecanica });
    const mec = mecanicaPorId(mecanica)!;
    await entrarAlJuego('Moderador · semilla ' + semilla + ' · rescate: ' + mec.nombre);
    $('controlesModerador').hidden = false;
    cartel('🎲 Rescate de esta partida: ' + mec.nombre, 9000, mec.texto);
    estado('Rueda: zoom. Arrastrar: mover la camara.');
  };

  instalarControles();
  function instalarControles(): void {
  $('btnPausa').onclick = () => {
    const p = !sala.pausado;
    sala.pausar(p);
    ordenar({ t: 'pausar', pausado: p });
    $('btnPausa').textContent = p ? '▶ Reanudar' : '⏸ Pausar';
    cartel(p ? '⏸ Partida en pausa' : '');
  };
  $('btnJugadores').onclick = () => { pintarPanel(); $('panelJugadores').hidden = false; };
  $('cerrarPanel').onclick = () => { $('panelJugadores').hidden = true; };

  window.addEventListener('beforeunload', e => { if (sala.enCurso) { ordenar({ t: 'exportar' }); e.preventDefault(); } });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && sala.enCurso) {
      ordenar({ t: 'exportar' });
      estado('Ojo: deja esta pestana visible; algunos navegadores frenan las pestanas ocultas.');
    }
  });
  }
}

// ---------------------------------------------------------------------------
// Telefono (jugador)
// ---------------------------------------------------------------------------

async function unirse(nombreJugador: string, codigo: string): Promise<void> {
  let enJuego = false;
  let miNido = -1;
  let nidos = 1;
  let mecanica = 0;
  let nombresNidos: string[] = [];
  const nombre = (k: number): string => (k === miNido ? 'tu nido' : nombresNidos[k] || 'Nido ' + (k + 1));

  const centrarMiNido = (): void => {
    if (!vista || miNido < 0) return;
    // Misma formula con la que la simulacion reparte los nidos a lo ancho del mapa.
    vista.centrarEn(Math.floor(((miNido + 0.5) * ANCHO) / nidos), FILAS_SUPERFICIE + 8, 3);
  };

  const sala = new SalaCliente(nombreJugador, {
    estado,
    jugadores: (moderador, nombres, enCurso) => {
      if (!enCurso) pintarLobby(moderador, nombres);
      else nombresNidos = nombres;
    },
    inicio: async (indice, n, _semilla, mec) => {
      const primeraVez = !enJuego;
      enJuego = true;
      miNido = indice;
      nidos = Math.max(1, n);
      mecanica = mec;
      const v = await entrarAlJuego(
        indice >= 0 ? 'Nido ' + (indice + 1) : 'Espectador',
        indice >= 0 ? colorNido(indice) : undefined,
      );
      if (indice >= 0) {
        $('barraJugador').hidden = false;
        $('btnAportar').hidden = mecanica !== 3;
        v.onMarcar = (celdas, poner) => sala.enviar({ t: 'marcar', celdas, poner });
        if (primeraVez) {
          centrarMiNido();
          const m = mecanicaPorId(mecanica);
          cartel('Toca ⛏ Excavar y arrastra sobre la tierra', 9000,
            'Tus obreras juntan 🍯 solas. Cría soldados para defender a tu reina y lanza 🚩 Incursión para destruir los termiteros.'
            + (m ? ' Rescate de esta partida: ' + m.nombre + '.' : ''));
        }
      }
    },
    binario: buf => {
      est.aplicar(buf);
      actualizarJugador();
    },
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

  const eventos = vigilarEventos(nombre, () => { $('barraJugador').hidden = true; });
  let ultimo = 0;
  function actualizarJugador(): void {
    const ahora = performance.now();
    if (ahora - ultimo < 250) return;
    ultimo = ahora;
    const r = est.resumen;
    eventos(r);
    const yo = miNido >= 0 ? r.nidos[miNido] : undefined;
    if (!yo) return;
    const pobl = yo.obreras + yo.soldados;
    $('hudRecursos').textContent = '🍯 ' + yo.comida + '  🐜 ' + yo.obreras + '  ⚔ ' + yo.soldados
      + (yo.cola ? '  ⏳' + yo.cola : '') + (yo.estado === NIDO_VIVO ? '  👑 ' + yo.vidaReina + '%' : '')
      + (r.mecanica === 3 ? '  🏦 ' + r.pozo + '/' + r.costoRescate : '');
    const vivo = yo.estado === NIDO_VIVO;
    const lleno = pobl + yo.cola >= POBLACION_MAXIMA;
    $<HTMLButtonElement>('btnObrera').disabled = !vivo || lleno || yo.comida < CASTAS.obrera.costo;
    $<HTMLButtonElement>('btnSoldado').disabled = !vivo || lleno || yo.comida < CASTAS.soldado.costo;
    $<HTMLButtonElement>('btnAportar').disabled = yo.estado === NIDO_ELIMINADO || yo.comida < APORTE_POZO;
    $('btnIncursion').classList.toggle('encendido', yo.incursion);
    $('btnIncursion').textContent = yo.incursion ? '🚩 Volver a casa' : '🚩 Incursión';
    // Ayudar: solo en las mecanicas 2 y 4, cuando hay un aliado caido.
    const caido = r.nidos.findIndex((n, k) => k !== miNido && n.estado === NIDO_CAIDO);
    const costo = r.mecanica === 2 ? COSTO_JALEA : APORTE_RECETA;
    const ayuda = vivo && caido >= 0 && (r.mecanica === 2 || r.mecanica === 4);
    $('btnAyudar').hidden = !ayuda;
    if (ayuda) {
      $('btnAyudar').textContent = '🆘 Ayudar a ' + nombre(caido) + ' (' + costo + '🍯)';
      $('btnAyudar').dataset.nido = String(caido);
      $<HTMLButtonElement>('btnAyudar').disabled = yo.comida < costo;
    }
    if (yo.estado === NIDO_ELIMINADO) {
      $('barraJugador').hidden = true;
      $('hudRol').textContent = 'Eliminado · ahora miras';
    }
  }

  // Barra del jugador.
  for (const b of document.querySelectorAll<HTMLButtonElement>('#barraJugador [data-modo]')) {
    b.onclick = () => {
      if (vista) vista.modo = b.dataset.modo as Modo;
      for (const o of document.querySelectorAll('#barraJugador [data-modo]')) o.classList.toggle('activo', o === b);
    };
  }
  $('btnMiNido').onclick = centrarMiNido;
  $('btnInfo').onclick = () => {
    const m = mecanicaPorId(mecanica);
    cartel('Cómo se juega', 12000,
      '⛏ marca túneles · 🍯 lo juntan tus obreras · +🐜 y +⚔ crían hormigas · 🚩 manda a tus soldados contra el termitero más cercano. '
      + 'Ganan si destruyen todos los termiteros. ' + (m ? 'Rescate: ' + m.texto : ''));
  };
  $('btnObrera').onclick = () => { sala.enviar({ t: 'criar', casta: 'obrera' }); sonidos.cria(); };
  $('btnSoldado').onclick = () => { sala.enviar({ t: 'criar', casta: 'soldado' }); sonidos.cria(); };
  $('btnIncursion').onclick = () => {
    const activa = !(miNido >= 0 && est.resumen.nidos[miNido]?.incursion);
    sala.enviar({ t: 'incursion', activa });
  };
  $('btnAportar').onclick = () => sala.enviar({ t: 'aportar' });
  $('btnAyudar').onclick = () => sala.enviar({ t: 'ayudar', nido: Number($('btnAyudar').dataset.nido) });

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

$('btnSonido').textContent = sonidoActivo() ? '🔊' : '🔇';
$('btnSonido').onclick = () => { $('btnSonido').textContent = alternarSonido() ? '🔊' : '🔇'; };

const guardada = leerPartida();
if (guardada) {
  $('reanudar').hidden = false;
  $('codGuardado').textContent = guardada.codigo;
  $('fechaGuardado').textContent = new Date(guardada.fecha).toLocaleString('es-DO', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });
  $('btnReanudar').onclick = () => {
    $<HTMLButtonElement>('btnReanudar').disabled = true;
    $('reanudar').hidden = true;
    $('inicio').hidden = true;
    crearSala(guardada.moderador, guardada).catch(e => estado('No se pudo reanudar: ' + (e as Error).message));
  };
  $('btnDescartar').onclick = () => { borrarPartida(); $('reanudar').hidden = true; };
}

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
