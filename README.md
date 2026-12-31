# pobre-tono-render

Base de render en **GitHub Actions** para los sketches de pareja **Pobre Toño**
(Toño y Maru) con el motor nuevo **Three.js**: cada escena se renderiza en un
job separado, **en paralelo**, y al final se unen los parciales en un MP4.

Sin GPU: los runners gratuitos renderizan por CPU (Chromium headless +
SwiftShader). La ganancia es el paralelismo: 6 escenas a la vez tardan de
reloj lo que tarda la escena más larga, no la suma de todas.

## Cómo se renderiza un sketch

1. Pestaña **Actions** → workflow **Render sketch** → **Run workflow**.
2. Parámetros:
   - `sketch`: nombre de la carpeta en `sketches/` (ej. `prueba`).
   - `resolucion`: `540x960` (rápido, se escala a 720x1280 al unir) o
     `720x1280` (directo, más lento).
3. El workflow lanza un job por escena en paralelo, cada uno sube su MP4
   parcial como artefacto, y un job final los concatena en orden, mezcla el
   audio si existe y sube el artefacto **`<sketch>-final`** con el MP4 listo.

Al subir cambios en `motor/`, `sketches/prueba/` o el workflow, el pipeline
se valida solo renderizando el sketch `prueba` (2 escenas de 3 s).

## Estructura

```
motor/
  render.mjs            Renderiza UNA escena a MP4 parcial (Three.js + FFmpeg)
sketches/
  <nombre>/
    escenas.json        Manifiesto: escenas en orden, duración y fps
    escena.html         Página(s) de escena Three.js
    audio.mp3           (opcional) audio final del sketch; se mezcla al unir
.github/workflows/
  render.yml            workflow_dispatch + matriz por escena + unión final
package.json            three + puppeteer-core
```

## Formato de un sketch

`sketches/<nombre>/escenas.json`:

```json
{
  "sketch": "prueba",
  "escenas": [
    { "id": "escena1", "html": "escena.html?escena=1", "duracion": 3, "fps": 24 },
    { "id": "escena2", "html": "escena.html?escena=2", "duracion": 3, "fps": 24 }
  ]
}
```

Contrato de la página de escena (HTML con Three.js):

- Recibe `?w=<ancho>&h=<alto>` y crea el canvas a ese tamaño.
- `window.ready === true` cuando la escena está lista.
- `window.renderFrame(t)` devuelve un dataURL PNG del fotograma en el
  tiempo local `t` (segundos, de 0 a la duración de la escena). Puede ser
  `async`. El tiempo es determinista: nada de relojes reales, todo sale de `t`.

Three.js se importa desde `/node_modules/three/...` con importmap, igual que
en `sketches/prueba/escena.html`.

## Render local (una escena)

```sh
npm ci
npx @puppeteer/browsers install chrome-headless-shell@stable --path ~/.cache/puppeteer
node motor/render.mjs --sketch sketches/prueba --escena escena1 --res 540x960 --out out/escena1.mp4
```

Requiere Node 20+ y FFmpeg en el PATH.

## Notas

- Repo público por decisión del dueño: el código de personajes y guiones se
  ve. Sin secretos ni tokens en el repo; el workflow no usa ninguno.
- Los artefactos parciales se guardan 7 días y el final 14 días.
- Los subtítulos y la voz se preparan fuera; si el sketch trae `audio.*`,
  el job final lo mezcla con `-shortest`.
