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
| 2026-12-01 | Enemigos: termiteros en la superficie (1 + nidos/2), 1 min de gracia, grupos que crecen cada 1.5 min. |
| 2026-12-01 | Balance inicial: obrera 8 🍯, soldado 15 🍯, termitero 600 de vida, 40 hormigas por nido, rescate de 3 min. |

## Balance medido (simulación sin jugadores reales)

| Prueba | Resultado |
|---|---|
| 2 nidos sin hacer nada | Derrota a los ~6 min |
| 2, 4 y 8 nidos con un bot sencillo (cría soldados e incursiona con 12) | Victoria entre ~4 y ~10 min |
| Costo de simulación con 8 nidos | ~0.13 ms por tick (sobra margen) |

Ajustar con lo que digan las partidas reales.

## Pendientes que dependen de Oliver

- **Servidor TURN** (relay para quien no logre conectarse, típico con datos móviles por CGNAT).
  Solo hace falta si alguien no puede entrar. Requiere crear una cuenta gratuita en un servicio de TURN
  y pasar las credenciales; no se agrega hasta que haga falta.

## Decisiones de robustez (Hito 5)

- **Sin migración de host:** con el moderador fijo en el PC por cable no hace falta. Si el PC se cae, la partida
  guardada (cada 15 s) se reanuda con el mismo código de sala.
- **Pantalla encendida** con Wake Lock durante la partida, para evitar los cortes de iOS al bloquearse.
- **Recuperar nido por nombre** si un jugador recarga la página o entra desde otra sesión.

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
