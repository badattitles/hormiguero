# Bitácora del Hormiguero

Registro de decisiones y de ideas para implementar más adelante.

## Decisiones tomadas

| Fecha | Decisión |
|---|---|
| 2026-11-30 | Colonias aliadas: cada jugador tiene su nido y su reina, todos contra la IA. |
| 2026-11-30 | 8 jugadores máximo, estado completo en cada snapshot, ID por entidad. |
| 2026-11-30 | Las 6 mecánicas de revivir, elegidas al azar por partida con bolsa estilo Tetris y filtro de elegibilidad. |
| 2026-11-30 | Modo exigente: si falla el rescate, el jugador queda eliminado (podrá ser opción de sala). |
| 2026-11-30 | Estilo visual: 2D con profundidad (opción A) mientras se completa el juego; 2.5D queda como opción futura. |
| 2026-11-30 | El host es el moderador (jugador 0) y no tiene nido; quien quiera jugar entra desde su teléfono. |
| 2026-11-30 | Publicación directa en `main` tras pasar las pruebas. |

## Implementaciones futuras

### Moderador automático
Un moderador que corre dentro del juego, en el PC del host, gratis y al instante:
- Pausar y reanudar, expulsar, reasignar nidos.
- Repartir la mecánica de revivir con la bolsa aleatoria (ya incluido en el Hito 4).
- Ajustar la dificultad según cómo vaya el equipo (más o menos enemigos).
- Lanzar eventos en momentos dramáticos: lluvia que inunda túneles, plaga, comida extra.

### Claude Code como desarrollador y analista entre partidas
- El juego guarda un resumen de cada partida (quién excavó más, cuántas reinas cayeron, qué mecánica salió, duración).
- Se lo pasan a Claude Code, que propone y aplica ajustes de balance.
- No se usa Claude en vivo durante la partida: no puede estar presente todo el tiempo y cada decisión gastaría uso.
- Opción descartada por ahora: narrador en vivo con la API de Claude (costo por uso y riesgo de exponer la clave).

### Estilo 2.5D tipo Worms
Cambiar solo la capa de dibujo (`src/render/vista.ts`) a Three.js con cámara lateral fija, hormigas en 3D hechas
por código, partículas y fondo con capas. La simulación y la red no cambian.

### Otras ideas
- Modo sandbox sin enemigos, para construir hormigueros y presumirlos.
- Modo amable (nadie queda eliminado) como opción de sala.
- Opción de sala "Huérfanas siempre activas".
- Gestión de interés (enviar solo lo visible) si se juega mucho con datos móviles.
- Servidor dedicado (VPS) si algún día son 12 jugadores.
- Terreno con bordes suaves (marching squares).
