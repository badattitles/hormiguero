// Pruebas de la simulacion y del protocolo, sin navegador: `npm test`.
import assert from 'node:assert/strict';
import { Mundo, DUREZA_TIERRA } from '../src/sim/mundo.ts';
import { EstadoCliente, codificarMapa } from '../src/compartido/protocolo.ts';
import { ANCHO, ALTO, TIERRA, TUNEL, ROCA, tipoDe, marcaDe, indice } from '../src/compartido/mapa.ts';

let fallos = 0;
function prueba(nombre: string, fn: () => void): void {
  try { fn(); console.log('OK   ' + nombre); }
  catch (e) { fallos++; console.log('FALLA ' + nombre + '\n      ' + (e as Error).message); }
}

prueba('misma semilla genera el mismo mapa', () => {
  const a = new Mundo(4, 'K7Q2'), b = new Mundo(4, 'K7Q2'), c = new Mundo(4, 'ZZZZ');
  assert.deepEqual(a.celdas, b.celdas);
  assert.notDeepEqual(a.celdas, c.celdas);
});

prueba('un nido por jugador, con reina y 12 obreras cada uno', () => {
  for (const n of [1, 4, 8]) {
    const m = new Mundo(n, 'x');
    assert.equal(m.centrosNido.length, n);
    assert.equal(m.hormigas.length, n * 13);
  }
  assert.throws(() => new Mundo(9, 'x'));
  assert.throws(() => new Mundo(0, 'x'));
});

prueba('las marcas solo van en tierra y no pisan las de otro nido', () => {
  const m = new Mundo(2, 's');
  const c = m.centrosNido[0];
  const tierra = indice(c.x + 5, c.y);
  assert.equal(tipoDe(m.celdas[tierra]), TIERRA);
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
  const c = m.centrosNido[0];
  // Pasillo horizontal de 6 celdas que sale del borde derecho de la camara.
  const pasillo: number[] = [];
  for (let x = c.x + 4; x <= c.x + 9; x++) pasillo.push(indice(x, c.y));
  for (const i of pasillo) m.celdas[i] = TIERRA; // por si cae una roca
  assert.equal(m.marcar(pasillo, 0, true), pasillo.length);
  const maxTicks = pasillo.length * DUREZA_TIERRA * 3;
  for (let t = 0; t < maxTicks && pasillo.some(i => tipoDe(m.celdas[i]) !== TUNEL); t++) m.avanzar();
  for (const i of pasillo) assert.equal(tipoDe(m.celdas[i]), TUNEL, 'celda ' + i + ' sin excavar');
  console.log('      pasillo de ' + pasillo.length + ' celdas excavado en ' + m.tick + ' ticks (' + (m.tick / 20).toFixed(1) + ' s)');
});

prueba('nadie atraviesa roca ni tierra sin excavar', () => {
  const m = new Mundo(3, 'paredes');
  const c = m.centrosNido[1];
  const marcas: number[] = [];
  for (let y = c.y; y < c.y + 15; y++) for (let x = c.x - 6; x <= c.x + 6; x++) marcas.push(indice(x, y));
  m.marcar(marcas, 1, true);
  for (let t = 0; t < 1500; t++) {
    m.avanzar();
    for (const h of m.hormigas) {
      const tipo = tipoDe(m.celdas[indice(h.cx, h.cy)]);
      assert.notEqual(tipo, ROCA, 'hormiga ' + h.id + ' en roca');
      assert.notEqual(tipo, TIERRA, 'hormiga ' + h.id + ' en tierra');
      assert.ok(h.x >= 0 && h.y >= 0 && h.x <= ANCHO && h.y <= ALTO);
    }
  }
});

prueba('el telefono reconstruye el mismo estado que el host', () => {
  const m = new Mundo(2, 'espejo');
  const cli = new EstadoCliente();
  assert.ok(cli.aplicar(codificarMapa(m.tick, m.celdas)));
  const c = m.centrosNido[0];
  const marcas: number[] = [];
  for (let x = c.x + 4; x <= c.x + 8; x++) marcas.push(indice(x, c.y));
  m.marcar(marcas, 0, true);
  for (let t = 0; t < 600; t++) {
    m.avanzar();
    if (m.tick % 2 === 0) assert.ok(cli.aplicar(m.snapshot()));
  }
  assert.deepEqual(cli.celdas, m.celdas, 'mapa distinto');
  assert.equal(cli.entidades.size, m.hormigas.length);
  for (const h of m.hormigas) {
    const e = cli.entidades.get(h.id)!;
    assert.ok(Math.abs(e.x - h.x) <= 1 / 16 && Math.abs(e.y - h.y) <= 1 / 16, 'posicion distinta');
    assert.equal(e.nido, h.nido);
  }
});

prueba('mensajes truncados o raros se rechazan', () => {
  const cli = new EstadoCliente();
  assert.equal(cli.aplicar(new ArrayBuffer(3)), false);
  const buf = new Mundo(1, 'r').snapshot();
  assert.equal(cli.aplicar(buf.slice(0, buf.byteLength - 1)), false);
  const raro = new Uint8Array(20); raro[0] = 99;
  assert.equal(cli.aplicar(raro.buffer), false);
});

prueba('tamano del snapshot con 8 jugadores', () => {
  const m = new Mundo(8, 'tam');
  const bytes = m.snapshot().byteLength;
  console.log('      ' + m.hormigas.length + ' entidades -> ' + bytes + ' B por snapshot, ~' + (bytes * 10 / 1024).toFixed(1) + ' KB/s por telefono');
  assert.ok(bytes < 2000);
});

if (fallos) { console.log('\n' + fallos + ' prueba(s) fallaron'); process.exit(1); }
console.log('\nTodas las pruebas pasaron.');
