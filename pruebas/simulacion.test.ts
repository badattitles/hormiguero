// Pruebas de la simulacion, del protocolo y de las reglas, sin navegador: `npm test`.
import assert from 'node:assert/strict';
import { Mundo, DUREZA_TIERRA, crearRng, type Ser } from '../src/sim/mundo.ts';
import {
  EstadoCliente, codificarMapa,
  ENT_OBRERA, ENT_REINA, ENT_SOLDADO, ENT_TERMITA, ENT_TERMITERO, ENT_CAPULLO, ENT_RESTOS, NIDO_ENEMIGO,
  NIDO_VIVO, NIDO_CAIDO, NIDO_ELIMINADO, FASE_VICTORIA, FASE_DERROTA, FASE_JUGANDO,
} from '../src/compartido/protocolo.ts';
import { ANCHO, ALTO, TIERRA, TUNEL, tipoDe, marcaDe, indice } from '../src/compartido/mapa.ts';
import { sacarMecanica, CASTAS, SEGUNDOS_RESCATE, TICKS_POR_SEGUNDO, MECANICAS } from '../src/compartido/reglas.ts';

let fallos = 0;
function prueba(nombre: string, fn: () => void): void {
  try { fn(); console.log('OK   ' + nombre); }
  catch (e) { fallos++; console.log('FALLA ' + nombre + '\n      ' + (e as Error).message); }
}
const contar = (m: Mundo, f: (s: Ser) => boolean): number => m.seres.filter(f).length;
const correr = (m: Mundo, ticks: number, hasta?: () => boolean): void => {
  for (let t = 0; t < ticks; t++) { m.avanzar(); if (hasta?.()) return; }
};
/** Mata a la reina del nido k (como si la hubieran vencido) y avanza un tick. */
const matarReina = (m: Mundo, k: number): void => {
  const r = m.nidos[k].reina!;
  r.hp = 0; r.muerto = true;
  m.avanzar();
};
/** Quita los termiteros para que las termitas no interfieran en una prueba. */
const sinEnemigos = (m: Mundo): void => {
  for (const s of m.seres) if (s.nido === NIDO_ENEMIGO) s.timer = 1e9;
};

prueba('misma semilla genera el mismo mapa', () => {
  const a = new Mundo(4, 'K7Q2'), b = new Mundo(4, 'K7Q2'), c = new Mundo(4, 'ZZZZ');
  assert.deepEqual(a.celdas, b.celdas);
  assert.notDeepEqual(a.celdas, c.celdas);
});

prueba('cada nido empieza con reina, 10 obreras y 2 soldados; hay termiteros', () => {
  for (const n of [1, 4, 8]) {
    const m = new Mundo(n, 'x');
    assert.equal(m.nidos.length, n);
    for (let k = 0; k < n; k++) {
      assert.equal(contar(m, s => s.nido === k && s.tipo === ENT_REINA), 1);
      assert.equal(contar(m, s => s.nido === k && s.tipo === ENT_OBRERA), 10);
      assert.equal(contar(m, s => s.nido === k && s.tipo === ENT_SOLDADO), 2);
    }
    assert.equal(contar(m, s => s.tipo === ENT_TERMITERO), Math.min(n + 1, 1 + Math.ceil(n / 2)));
  }
  assert.throws(() => new Mundo(9, 'x'));
  assert.throws(() => new Mundo(0, 'x'));
});

prueba('las marcas solo van en tierra y no pisan las de otro nido', () => {
  const m = new Mundo(2, 's');
  const c = m.nidos[0];
  const tierra = indice(c.x + 5, c.y);
  m.celdas[tierra] = TIERRA;
  assert.equal(m.marcar([tierra], 0, true), 1);
  assert.equal(marcaDe(m.celdas[tierra]), 0);
  assert.equal(m.marcar([tierra], 1, true), 0, 'otro nido no puede pisar la marca');
  assert.equal(m.marcar([tierra], 1, false), 0, 'otro nido no puede borrarla');
  assert.equal(m.marcar([indice(c.x, c.y)], 0, true), 0, 'la camara no es tierra');
  assert.equal(m.marcar([-1, 1e9, 'x', null], 0, true), 0, 'basura ignorada');
  assert.equal(m.marcar('no es lista', 0, true), 0);
  assert.equal(m.marcar([tierra], 5, true), 0, 'nido inexistente');
});

prueba('las obreras excavan un tunel marcado desde la camara', () => {
  const m = new Mundo(1, 'tunel');
  const c = m.nidos[0];
  const pasillo: number[] = [];
  for (let x = c.x + 4; x <= c.x + 9; x++) pasillo.push(indice(x, c.y));
  for (const i of pasillo) m.celdas[i] = TIERRA;
  assert.equal(m.marcar(pasillo, 0, true), pasillo.length);
  correr(m, pasillo.length * DUREZA_TIERRA * 4, () => pasillo.every(i => tipoDe(m.celdas[i]) === TUNEL));
  for (const i of pasillo) assert.equal(tipoDe(m.celdas[i]), TUNEL, 'celda ' + i + ' sin excavar');
  console.log('      pasillo de 6 celdas en ' + (m.tick / 20).toFixed(1) + ' s');
});

prueba('nadie camina por roca, tierra ni el cielo', () => {
  const m = new Mundo(3, 'paredes');
  const c = m.nidos[1];
  const marcas: number[] = [];
  for (let y = c.y; y < c.y + 15; y++) for (let x = c.x - 6; x <= c.x + 6; x++) marcas.push(indice(x, y));
  m.marcar(marcas, 1, true);
  for (let t = 0; t < 2500; t++) {
    m.avanzar();
    for (const h of m.seres) {
      if (h.tipo === ENT_TERMITERO || h.portador) continue;
      assert.ok(m.caminable(indice(h.cx, h.cy)), 'entidad ' + h.id + ' tipo ' + h.tipo + ' en celda no caminable');
      assert.ok(h.x >= 0 && h.y >= 0 && h.x <= ANCHO && h.y <= ALTO);
    }
  }
});

prueba('el telefono reconstruye el mismo estado que el host', () => {
  const m = new Mundo(2, 'espejo');
  const cli = new EstadoCliente();
  assert.ok(cli.aplicar(codificarMapa(m.tick, m.celdas)));
  const c = m.nidos[0];
  const marcas: number[] = [];
  for (let x = c.x + 4; x <= c.x + 8; x++) marcas.push(indice(x, c.y));
  m.marcar(marcas, 0, true);
  m.criar(0, 'soldado');
  for (let t = 0; t < 1600; t++) {
    m.avanzar();
    if (m.tick % 2 === 0) assert.ok(cli.aplicar(m.snapshot()));
  }
  assert.deepEqual(cli.celdas, m.celdas, 'mapa distinto');
  assert.equal(cli.entidades.size, m.seres.length);
  for (const h of m.seres) {
    const e = cli.entidades.get(h.id)!;
    assert.ok(Math.abs(e.x - h.x) <= 1 / 16 && Math.abs(e.y - h.y) <= 1 / 16, 'posicion distinta');
    assert.equal(e.nido, h.nido);
    assert.equal(e.tipo, h.tipo);
  }
  assert.equal(cli.resumen.nidos.length, 2);
  assert.equal(cli.resumen.nidos[0].comida, m.nidos[0].comida);
  assert.equal(cli.resumen.basesVivas, contar(m, s => s.tipo === ENT_TERMITERO));
});

prueba('mensajes truncados o raros se rechazan', () => {
  const cli = new EstadoCliente();
  assert.equal(cli.aplicar(new ArrayBuffer(3)), false);
  const buf = new Mundo(1, 'r').snapshot();
  assert.equal(cli.aplicar(buf.slice(0, buf.byteLength - 1)), false);
  const raro = new Uint8Array(30); raro[0] = 99;
  assert.equal(cli.aplicar(raro.buffer), false);
});

prueba('tamano del snapshot con 8 jugadores', () => {
  const m = new Mundo(8, 'tam');
  const bytes = m.snapshot().byteLength;
  console.log('      ' + m.seres.length + ' entidades -> ' + bytes + ' B, ~' + (bytes * 10 / 1024).toFixed(1) + ' KB/s por telefono al empezar');
  assert.ok(bytes < 2000);
});

prueba('las obreras juntan comida y la reina cria con lo juntado', () => {
  const m = new Mundo(1, 'comida');
  sinEnemigos(m);
  const n = m.nidos[0];
  const inicial = n.comida;
  assert.ok(m.criar(0, 'obrera'));
  assert.equal(n.comida, inicial - CASTAS.obrera.costo);
  assert.equal(m.criar(0, 'reina' as never), false, 'casta invalida');
  correr(m, CASTAS.obrera.ticks + 2);
  assert.equal(contar(m, s => s.nido === 0 && s.tipo === ENT_OBRERA), 11);
  const antes = n.comida;
  correr(m, 90 * TICKS_POR_SEGUNDO);
  console.log('      comida en 90 s: ' + antes + ' -> ' + n.comida);
  assert.ok(n.comida > antes, 'no junto comida');
  n.comida = 0;
  assert.equal(m.criar(0, 'soldado'), false, 'sin comida no se cria');
});

prueba('los soldados defienden el nido de las termitas', () => {
  const m = new Mundo(1, 'defensa');
  sinEnemigos(m);
  const n = m.nidos[0];
  n.comida = 200;
  for (let i = 0; i < 4; i++) m.criar(0, 'soldado');
  correr(m, 400);
  const t = m.seres.find(s => s.tipo === ENT_TERMITERO)!;
  // Cuatro termitas aparecen junto a la entrada del nido.
  for (let i = 0; i < 4; i++) {
    m.seres.push({ ...t, id: 60000 + i, tipo: ENT_TERMITA, cx: n.x, cy: 5, dx: n.x, dy: 5, x: n.x + 0.5, y: 5.5, hp: 14, hpMax: 14, timer: 0 });
  }
  correr(m, 60 * TICKS_POR_SEGUNDO, () => contar(m, s => s.tipo === ENT_TERMITA) === 0);
  assert.equal(contar(m, s => s.tipo === ENT_TERMITA), 0, 'quedaron termitas');
  assert.equal(n.estado, NIDO_VIVO);
});

prueba('las termitas salen de los termiteros despues de la gracia y van por la reina', () => {
  const m = new Mundo(2, 'ataque');
  correr(m, 59 * TICKS_POR_SEGUNDO);
  assert.equal(m.termitasCreadas, 0, 'aparecieron antes de la gracia');
  let cercaDeUnaReina = false;
  for (let t = 0; t < 60 * TICKS_POR_SEGUNDO; t++) {
    m.avanzar();
    cercaDeUnaReina ||= m.seres.some(s => s.tipo === ENT_TERMITA && m.nidos.some(n => Math.abs(s.cx - n.x) <= 5));
  }
  assert.ok(m.termitasCreadas > 0, 'no aparecieron');
  assert.ok(cercaDeUnaReina, 'ninguna llego hasta la entrada de un nido');
  console.log('      ' + m.termitasCreadas + ' termitas en el primer minuto de ataque');
});

prueba('incursion: los soldados destruyen el termitero y se gana la partida', () => {
  const m = new Mundo(1, 'victoria');
  sinEnemigos(m);
  for (const b of m.seres.filter(s => s.tipo === ENT_TERMITERO)) b.hp = 20; // termiteros debiles para la prueba
  m.nidos[0].comida = 500;
  for (let i = 0; i < 6; i++) m.criar(0, 'soldado');
  correr(m, 700);
  m.incursion(0, true);
  correr(m, 240 * TICKS_POR_SEGUNDO, () => m.fase !== FASE_JUGANDO);
  assert.equal(m.fase, FASE_VICTORIA);
  console.log('      victoria en ' + (m.tick / 20).toFixed(0) + ' s');
});

prueba('modo exigente: sin rescate a tiempo, el jugador queda eliminado', () => {
  const m = new Mundo(2, 'exigente', 3);
  sinEnemigos(m);
  matarReina(m, 0);
  assert.equal(m.nidos[0].estado, NIDO_CAIDO);
  assert.equal(m.fase, FASE_JUGANDO, 'queda otra reina viva');
  correr(m, SEGUNDOS_RESCATE * TICKS_POR_SEGUNDO + 5);
  assert.equal(m.nidos[0].estado, NIDO_ELIMINADO);
  assert.equal(contar(m, s => s.nido === 0), 0, 'sus hormigas siguen ahi');
  matarReina(m, 1);
  assert.equal(m.fase, FASE_DERROTA, 'cayeron todas las reinas');
});

prueba('mecanica 1: las obreras aliadas llevan el capullo a su nido', () => {
  const m = new Mundo(2, 'capullo', 1);
  sinEnemigos(m);
  matarReina(m, 0);
  assert.equal(contar(m, s => s.tipo === ENT_CAPULLO), 1);
  correr(m, SEGUNDOS_RESCATE * TICKS_POR_SEGUNDO, () => m.nidos[0].estado === NIDO_VIVO);
  assert.equal(m.nidos[0].estado, NIDO_VIVO, 'nadie llevo el capullo');
  assert.equal(contar(m, s => s.tipo === ENT_CAPULLO), 0);
  console.log('      rescatada en ' + (m.tick / 20).toFixed(0) + ' s');
});

prueba('mecanica 2: la reina desfallecida revive con jalea de los aliados', () => {
  const m = new Mundo(2, 'jalea', 2);
  sinEnemigos(m);
  matarReina(m, 0);
  assert.equal(m.nidos[0].estado, NIDO_CAIDO);
  assert.ok(m.nidos[0].reina, 'la reina desfallecida sigue en el mapa');
  m.nidos[1].comida = 100;
  assert.equal(m.ayudar(0, 0), false, 'no se ayuda a si mismo');
  for (let i = 0; i < 3; i++) assert.ok(m.ayudar(1, 0));
  assert.equal(m.nidos[0].estado, NIDO_VIVO);
  m.avanzar();
  assert.equal(contar(m, s => s.nido === 0 && s.tipo === ENT_REINA), 1, 'debe quedar una sola reina');
});

prueba('mecanica 3: el pozo paga el rescate y cada vez cuesta mas', () => {
  const m = new Mundo(2, 'pozo', 3);
  sinEnemigos(m);
  m.nidos[1].comida = 200;
  for (let i = 0; i < 4; i++) assert.ok(m.aportar(1));
  assert.equal(m.pozo, 40);
  matarReina(m, 0);
  assert.equal(m.nidos[0].estado, NIDO_VIVO, 'el pozo alcanzaba');
  assert.equal(m.pozo, 0);
  assert.equal(m.costoRescate(), 80);
});

prueba('mecanica 4: hacen falta dos colonias aliadas distintas', () => {
  const m = new Mundo(3, 'receta', 4);
  sinEnemigos(m);
  matarReina(m, 0);
  m.nidos[1].comida = m.nidos[2].comida = 100;
  assert.ok(m.ayudar(1, 0));
  assert.equal(m.ayudar(1, 0), false, 'la misma colonia no cuenta dos veces');
  assert.equal(m.nidos[0].estado, NIDO_CAIDO);
  assert.ok(m.ayudar(2, 0));
  assert.equal(m.nidos[0].estado, NIDO_VIVO);
});

prueba('mecanica 5: las huerfanas juntan comida y crian una reina nueva', () => {
  const m = new Mundo(1, 'huerfanas', 5);
  sinEnemigos(m);
  const otro = new Mundo(2, 'huerfanas', 5); // con 1 jugador perderia en el acto: usamos 2
  sinEnemigos(otro);
  matarReina(otro, 0);
  assert.equal(otro.nidos[0].estado, NIDO_CAIDO);
  correr(otro, SEGUNDOS_RESCATE * TICKS_POR_SEGUNDO, () => otro.nidos[0].estado !== NIDO_CAIDO);
  assert.equal(otro.nidos[0].estado, NIDO_VIVO, 'no juntaron 20 de comida a tiempo');
  console.log('      rescatada en ' + (otro.tick / 20).toFixed(0) + ' s');
  void m;
});

prueba('mecanica 6: tocar los restos sin termitas cerca revive a la reina', () => {
  const m = new Mundo(2, 'restos', 6);
  sinEnemigos(m);
  matarReina(m, 0);
  assert.equal(contar(m, s => s.tipo === ENT_RESTOS), 1);
  correr(m, 30 * TICKS_POR_SEGUNDO, () => m.nidos[0].estado === NIDO_VIVO);
  assert.equal(m.nidos[0].estado, NIDO_VIVO);
});

prueba('bolsa de mecanicas: no repite hasta vaciarse y respeta el minimo de jugadores', () => {
  const azar = crearRng('bolsa');
  const bolsa: number[] = [];
  const seis = Array.from({ length: 6 }, () => sacarMecanica(bolsa, 4, azar));
  assert.deepEqual([...seis].sort(), [1, 2, 3, 4, 5, 6]);
  const solo: number[] = [];
  const bolsa1: number[] = [];
  for (let i = 0; i < 12; i++) solo.push(sacarMecanica(bolsa1, 1, azar));
  const permitidas = MECANICAS.filter(x => x.minimo <= 1).map(x => x.id);
  assert.ok(solo.every(id => permitidas.includes(id)), 'salio una mecanica imposible para 1 jugador: ' + solo);
});

prueba('guardar y reanudar una partida (con capullo cargado)', () => {
  const m = new Mundo(2, 'guardar', 1);
  sinEnemigos(m);
  m.marcar([indice(m.nidos[0].x + 4, m.nidos[0].y)], 0, true);
  correr(m, 1500);
  matarReina(m, 0);
  correr(m, 600);
  const g = JSON.parse(JSON.stringify(m.exportar()));
  const r = Mundo.importar(g, 'guardar');
  assert.deepEqual(r.celdas, m.celdas);
  assert.equal(r.seres.length, m.seres.length);
  assert.equal(r.tick, m.tick);
  assert.deepEqual(r.nidos.map(n => [n.estado, n.comida, n.plazo]), m.nidos.map(n => [n.estado, n.comida, n.plazo]));
  const cargado = m.seres.find(s => s.lleva);
  if (cargado) assert.equal(r.seres.find(s => s.id === cargado.id)!.lleva?.id, cargado.lleva!.id, 'se perdio quien carga el capullo');
  correr(r, 2000);
  assert.throws(() => Mundo.importar({ version: 1 } as never, 'x'));
});

if (fallos) { console.log('\n' + fallos + ' prueba(s) fallaron'); process.exit(1); }
console.log('\nTodas las pruebas pasaron.');
