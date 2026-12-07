---
tipo: readme
estado: activo
---
# obsidian-tableros/ — Tableros, el complemento de vistas que se recalculan solas

Complemento de Obsidian para armar **tableros** con vistas que se recalculan solas: la bandeja por procesar, los
proyectos con su siguiente acción, la salud del vault, notas antiguas al azar, una búsqueda por campos y la agrupación
sugerida de tareas por tema. Cada vista es un bloque de código; no hace falta Dataview ni escribir consultas.

````markdown
![Abrir un tablero: la orden «Abrir tablero…» lista los tableros del vault con su ruta, para saltar a cualquiera sin buscarlo](docs/capturas/tableros-selector.png)

![El tablero Proyectos: el tablero ya abierto: sus propiedades, la regla del método arriba y las vistas «Activos», «En espera» y «Algún día» con sus columnas, recalculadas al abrir y sin Dataview](docs/capturas/tableros.png)

Todas las capturas del proyecto, en [docs/capturas.md](docs/capturas.md).

## Proyectos

```tablero proyectos
wip: 3
```
````

Las vistas leen la caché de metadatos de Obsidian y el texto de cada nota, y entienden el frontmatter y los campos en
línea `[clave:: valor]`, `(clave:: valor)` y `clave:: valor` igual que Dataview: los mismos valores, incluidos los
repetidos (una lista) y las claves canónicas («Fecha Límite» → `fecha-límite`). Los campos de una tarea son de la tarea,
no de la nota. Solo leen; lo único que escribe es el botón «Agrupar».

## Las vistas

Opciones: una por línea, `clave: valor` (en kebab o en camello), debajo de la apertura. Lo que no se escribe sale de los
ajustes de la vista. `carpetas: notas, tareas` limita cualquier vista a esas carpetas (sin carpetas, todo el vault).

| vista | muestra | opciones del bloque |
|---|---|---|
| `bandeja` | lo que está por procesar (con `estado: bandeja`, o sin estado y en la carpeta de la bandeja), lo más viejo primero, con su tipo y su edad en días (🔴 si pasa de los días fijados) | `limite`, `dias`; `resumen` (una línea con `{n}`, para un tablero de inicio) y `vacia` |
| `proyectos` | los activos con su **siguiente acción** (la primera tarea sin completar; 🚫 si no hay) y los días sin tocar (😴 si pasan de 14), los en espera con lo que esperan y los de algún día; avisa si los activos pasan del límite | `wip`, `dias`, `solo-siguiente: true` (solo los activos) |
| `salud` | las notas creadas desde una fecha que rompen el estándar: sin título real (`Untitled`, `captura`…), sin los campos obligatorios, en la bandeja hace más de 7 días, y huérfanas (sin enlaces de entrada ni de salida) | `desde: AAAA-MM-DD`, `limite` |
| `aleatoria` | `n` notas al azar, de preferencia sin tocar en más de 30 días, para resucitar ideas viejas; cambian al reabrir la nota, no al editar | `tipo: idea`, `n`, `dias` |
| `buscar` | las notas que cumplen los criterios escritos como campos en la propia nota (abajo) | `detalle: true` (tabla completa), `mensaje` |
| `agrupar` | las tareas pendientes de los diarios de tareas recientes que comparten una palabra significativa, como grupos para unir bajo un tema | — |

### Buscar

Los criterios son campos en línea de la nota que contiene el bloque:

```markdown
keyword:: cuba
author:: amaya
sortby:: start-date
sortorder:: desc

```tablero buscar
detalle: true
```
```

`keyword` busca en el texto y el nombre de cada nota; `author`, `recipient`, `title`, `publication`, `archive`,
`archive-location`, `comment` y `note-title` buscan una frase sin distinguir mayúsculas (en los campos españoles
`autor`, `titulo`, `publicacion`… o en los ingleses de Zotero); `date`, `start-date`, `end-date`, `note-created` y
`note-modified` aceptan `AAAA-MM-DD`, `<AAAA-MM-DD` o `>AAAA-MM-DD`; `tags:: #a #b` exige todas esas etiquetas.
`sortby` ordena por un campo (o `note-created`, `note-modified`, `note-title`) y `sortorder` dice `asc` o `desc`; sin
ellos, lo modificado más reciente primero.

### Agrupar

La técnica de la hoja de papel: capturar suelto durante el día y al final ver qué ideas son del mismo tema. La vista
mira las tareas sin marcar de los diarios de tareas (notas cuyo nombre empieza por `AAAA-MM-DD` y cumple un patrón,
`AAAA-MM-DD-tareas` por defecto) de los últimos 7 días, quita los campos, las tildes y las palabras vacías, y propone:

> **Estas 3 tareas parecen del mismo tema: «latex»**
> [✅ Agrupar como [tema:: latex]] [🚫 No] [⏰ Más tarde]

**Agrupar** añade `[tema:: latex]` al final de cada una (no mueve nada); **No** guarda la palabra en los ajustes y no
vuelve a sugerirla; **Más tarde** la oculta hasta cerrar Obsidian.

## Abrir tableros

En los ajustes se da una lista de tableros (identificador, nombre y ruta de la nota). Cada uno da una orden «Abrir
tablero: <nombre>» para asignarle un atajo, y la orden «Abrir tablero…» los ofrece todos.

## Ajustes

Los campos del tipo y del estado (`tipo`, `estado`); y por vista, sus carpetas y sus valores: el estado y la carpeta de
la bandeja, el tipo y los estados de un proyecto (`proyecto`; `activo`, `en_espera`, `algun_dia`) y el campo de lo que
espera, los campos obligatorios y la fecha de la salud, los días de la aleatoria, y el patrón de los diarios, los
umbrales, el campo del tema, las palabras vacías y las descartadas de la agrupación.

## Instalar

Desde una versión publicada: copia `main.js`, `manifest.json` y `styles.css` de la
[última versión](https://github.com/achalmed/obsidian-tableros/releases/latest) a `<vault>/.obsidian/plugins/tableros/`,
o instálalo con [BRAT](https://github.com/TfTHacker/obsidian42-brat) dando `achalmed/obsidian-tableros`. Después:
Ajustes → Complementos de la comunidad → activar «Tableros».

Desde este repo:

```bash
npm install
npm run build
./instalar.sh <ruta-del-vault>             # simula
./instalar.sh <ruta-del-vault> --aplicar
```

## Desarrollar

```bash
npm test     # el núcleo (src/nucleo.js): lectura de campos y tareas, opciones y cada vista, sin Obsidian
```

## Familia

Tableros es parte de una familia de complementos independientes que se complementan por convenciones de datos
(frontmatter y campos en línea), no por dependencias:
[Omitir carpetas](https://github.com/achalmed/obsidian-omitir-carpetas) ·
[Formatear Markdown](https://github.com/achalmed/obsidian-formatear-markdown) ·
[Tema de iconos](https://github.com/achalmed/obsidian-tema-de-iconos) ·
[Captura](https://github.com/achalmed/obsidian-captura) ·
[Notas tipadas](https://github.com/achalmed/obsidian-notas-tipadas) · Tableros.

## Licencia

MIT.
