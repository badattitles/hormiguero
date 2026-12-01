// Sonidos sintetizados (sin archivos de audio). En iPhone el audio solo arranca
// despues de un toque, asi que el contexto se crea con el primer toque en la pantalla.

let ctx: AudioContext | null = null;
let activo = true;
try { activo = localStorage.getItem('hormiguero-sonido') !== 'no'; } catch { /* sin almacenamiento */ }

function desbloquear(): void {
  if (ctx) { if (ctx.state === 'suspended') void ctx.resume(); return; }
  try { ctx = new AudioContext(); } catch { ctx = null; }
}
window.addEventListener('pointerdown', desbloquear, { capture: true });

export function sonidoActivo(): boolean { return activo; }

export function alternarSonido(): boolean {
  activo = !activo;
  try { localStorage.setItem('hormiguero-sonido', activo ? 'si' : 'no'); } catch { /* ignorar */ }
  return activo;
}

/** Toca una secuencia de notas: [frecuencia Hz, duracion s]. */
function melodia(notas: Array<[number, number]>, tipo: OscillatorType = 'triangle', volumen = 0.15): void {
  if (!activo || !ctx || ctx.state !== 'running') return;
  let t = ctx.currentTime;
  for (const [f, d] of notas) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = tipo;
    o.frequency.value = f;
    g.gain.setValueAtTime(volumen, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + d);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + d);
    t += d * 0.9;
  }
}

export const sonidos = {
  reinaCaida: () => melodia([[392, 0.18], [311, 0.18], [233, 0.4]], 'sawtooth', 0.08),
  rescate: () => melodia([[392, 0.12], [494, 0.12], [587, 0.12], [784, 0.3]]),
  eliminado: () => melodia([[220, 0.3], [165, 0.6]], 'sine', 0.2),
  victoria: () => melodia([[523, 0.15], [659, 0.15], [784, 0.15], [1047, 0.5]], 'square', 0.07),
  derrota: () => melodia([[330, 0.3], [294, 0.3], [262, 0.3], [196, 0.8]], 'sine', 0.2),
  cria: () => melodia([[880, 0.06]], 'sine', 0.05),
};
