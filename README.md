# Hormiguero

Juego cooperativo de hormigas para jugar entre amigos desde el navegador (PC, iPhone y Android).
Proyecto privado y sin fines de lucro: recrea la *mecánica* de los juegos de colonias de hormigas
con arte, nombre y textos propios.

**Jugar:** https://badattitles.github.io/hormiguero/
**Prueba de red (Hito 1):** https://badattitles.github.io/hormiguero/prueba-red/

## Cómo se juega

1. El **moderador** abre la página en el **PC por cable**, escribe su nombre y pulsa
   **Crear sala como moderador**. El moderador no tiene nido: corre la partida y la ve completa.
2. Los jugadores abren la página en el teléfono (mejor girado), ponen el código de 4 letras y pulsan **Unirse**.
3. Cuando todos aparezcan en la lista, el moderador pulsa **Empezar partida**. Cada jugador recibe un nido
   con su color, su reina y 12 obreras.
4. En el teléfono:
   - **✋ Mover**: arrastra para mover la cámara. Con dos dedos, zoom.
   - **⛏ Excavar**: arrastra sobre la tierra para marcar túneles; tus obreras van y los excavan.
   - **🧽 Borrar**: quita tus marcas.
   - **🏠 Mi nido**: vuelve a tu nido.
   - **+🐜 / +⚔**: la reina cría obreras (8 🍯) o soldados (15 🍯). Las obreras juntan comida solas.
   - **🚩 Incursión**: tus soldados van al termitero más cercano. Pulsa otra vez para que vuelvan.
   - **ℹ**: recuerda las reglas y la mecánica de rescate de la partida.
5. El moderador puede **pausar** la partida y **expulsar** jugadores desde **👥 Jugadores**.

### Objetivo
- **Ganan** si destruyen todos los termiteros (en la superficie).
- Tras 1 minuto de gracia, las termitas atacan en grupos cada vez más grandes y van por las reinas.
- Si cae una reina, se activa la **mecánica de rescate** de la partida (una de 6, elegida al azar con bolsa
  sin repetir). Hay 3 minutos para rescatarla; si no, ese jugador queda **eliminado** (modo exigente).
- **Pierden** si cae la última reina en pie.

Avisos:
- Durante la partida la pantalla del teléfono no se apaga sola. Si igual se bloquea o cambias de app,
  al volver se reconecta sola y recupera su nido.
- Si un jugador recarga la página, que vuelva a entrar **con el mismo nombre** para recuperar su nido.
- La partida se guarda sola cada 15 s en el PC del moderador. Si se cierra la pestaña, al volver a abrir
  aparece **▶ Reanudar**: la sala conserva el código y los teléfonos se reconectan solos.
- Se puede instalar como app: en iPhone, *Compartir → Agregar a inicio*; en Android, *Instalar app*.
- 🔊 activa o silencia los sonidos (en iPhone suenan después del primer toque).
- El moderador debe dejar la pestaña visible: algunos navegadores frenan las pestañas ocultas.
- La roca no se excava: las marcas sobre roca se ignoran y hay que rodearla.

## Arquitectura

- **Host autoritativo.** La simulación corre solo en el navegador del host, dentro de un Web Worker
  (`src/sim/`), a 20 ticks/s. Cada 2 ticks genera un snapshot binario.
- **Red en estrella con WebRTC (PeerJS).** El host reenvía cada snapshot a todos (`src/red/sala.ts`).
- **Todos dibujan igual.** Host y teléfonos reconstruyen un `EstadoCliente` a partir de los mensajes
  y lo dibujan con PixiJS (`src/render/vista.ts`).
- **Formato de mensajes** en `src/compartido/protocolo.ts`: estado completo, 8 bytes por entidad,
  con un ID por entidad para poder filtrar por pantalla más adelante.

## Desarrollo

```bash
npm install
npm test          # pruebas de la simulacion y del protocolo (sin navegador)
npm run dev       # servidor local con recarga
npm run build     # compila a dist/
```

Opciones de URL:
- `?senal=host:puerto` usa otro servidor de presentación de PeerJS (por ejemplo uno propio o uno
  local para pruebas: `?senal=127.0.0.1:9000`).
- `?depurar` expone el estado en la consola como `window.hormiguero`.

Cada fusión en `main` se publica sola en GitHub Pages (`.github/workflows/pages.yml`).

## Hitos

1. ✅ Red: sala con código y medición de ping, jitter y pérdida.
2. ✅ Simulación mínima: mapa con un nido por jugador, obreras que excavan.
3. ✅ Cooperativo: moderador sin nido, órdenes desde los teléfonos, movimiento suave, zoom y arrastre táctil.
4. ✅ Juego: comida, obreras y soldados, termitas con IA, combate, incursiones, victoria y derrota,
   y las 6 mecánicas de rescate (bolsa aleatoria, modo exigente).
5. ✅ Robustez: pantalla siempre encendida, reconexión por nombre, guardado y reanudación, app instalable y sonidos.
   Pendiente solo si hace falta: servidor TURN (ver `bitacora.md`).
