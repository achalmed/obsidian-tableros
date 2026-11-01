/**
 * nucleo.js — lo que Tableros hace con los datos, sin Obsidian: leer los campos de una nota (frontmatter y campos en
 * línea `[clave:: valor]`, `clave:: valor`) y sus tareas como lo hace Dataview, las opciones de un bloque, y cada vista
 * (bandeja, proyectos, salud, aleatoria, buscar, agrupar) como una lista de bloques que main.js pinta. Una página es un
 * objeto { ruta, nombre, carpeta, ctime, mtime, campos, tareas, etiquetas, entrantes, salientes }.
 */

// ---- texto ----------------------------------------------------------------------------------------------------------

/** Sin tildes y en minúsculas: «Investigación» → «investigacion». */
export const normalizar = (texto) =>
    String(texto ?? "")
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase();

/** Rellena «{clave}» en una plantilla; lo que no está en `valores` queda como estaba. */
export const rellenar = (plantilla, valores) => String(plantilla ?? "").replace(/\{(\w+)\}/g, (m, k) => (k in valores ? valores[k] : m));

/** La clave canónica de un campo, como la de Dataview: «Fecha Límite» → «fecha-límite». */
export function canonica(clave) {
    let r = "";
    for (const parte of String(clave).match(/\p{Extended_Pictographic}|[0-9\p{Letter}_-]+|\s+|./gsu) ?? []) {
        if (/^\s+$/.test(parte)) r += "-";
        else if (/^[0-9\p{Letter}_-]+$/u.test(parte)) r += parte.toLowerCase();
        else if (/\p{Extended_Pictographic}/u.test(parte)) r += parte;
    }
    return r;
}

// ---- campos en línea --------------------------------------------------------------------------------------------------

const ENVOLTURAS = { "[": "]", "(": ")" };

/** El cierre que corresponde a la apertura, respetando anidamientos y escapes; el valor y el índice tras el cierre. */
function cierre(linea, desde, abre, cierra) {
    let nivel = 0;
    let escapado = false;
    for (let i = desde; i < linea.length; i++) {
        const c = linea.charAt(i);
        if (c === "\\") {
            escapado = !escapado;
            continue;
        }
        if (escapado) {
            escapado = false;
            continue;
        }
        if (c === abre) nivel++;
        else if (c === cierra) nivel--;
        if (nivel < 0) return { valor: linea.substring(desde, i).trim(), fin: i + 1 };
    }
    return undefined;
}

function campoEn(linea, inicio) {
    const abre = linea.charAt(inicio);
    const sep = linea.indexOf("::", inicio + 1);
    if (sep < 0) return undefined;
    const clave = linea.substring(inicio + 1, sep).trim();
    if (/[[\]()]/.test(clave)) return undefined;
    const v = cierre(linea, sep + 2, abre, ENVOLTURAS[abre]);
    if (!v) return undefined;
    return { clave, valor: v.valor, inicio, fin: v.fin };
}

const EMOJIS_DE_TAREA = [
    { re: /\u{2795}\s*(\d{4}-\d{2}-\d{2})/u, clave: "created" },
    { re: /\u{1F6EB}\s*(\d{4}-\d{2}-\d{2})/u, clave: "start" },
    { re: /[\u{23F3}\u{231B}]\s*(\d{4}-\d{2}-\d{2})/u, clave: "scheduled" },
    { re: /(?:\u{1F4C5}|\u{1F4C6}|\u{1F5D3}\u{FE0F}?)\s*(\d{4}-\d{2}-\d{2})/u, clave: "due" },
    { re: /\u{2705}\s*(\d{4}-\d{2}-\d{2})/u, clave: "completion" },
];

/** Los campos `[clave:: valor]` y `(clave:: valor)` de una línea, en orden y sin solaparse (más las fechas con emoji). */
export function camposEnLinea(linea, conEmojis = false) {
    let hallados = [];
    for (const abre of Object.keys(ENVOLTURAS)) {
        let i = linea.indexOf(abre);
        while (i >= 0) {
            const c = campoEn(linea, i);
            if (!c) {
                i = linea.indexOf(abre, i + 1);
                continue;
            }
            hallados.push(c);
            i = linea.indexOf(abre, c.fin);
        }
    }
    if (conEmojis)
        for (const { re, clave } of EMOJIS_DE_TAREA) {
            const m = re.exec(linea);
            if (m) hallados.push({ clave, valor: m[1], inicio: m.index, fin: m.index + m[0].length });
        }
    hallados.sort((a, b) => a.inicio - b.inicio);
    return hallados.filter((c, i, todos) => i === 0 || todos[i - 1].fin < c.inicio);
}

/** Un campo de línea completa, `clave:: valor` (la clave puede ir en negrita o cursiva); undefined si no lo es. */
export function campoDeLinea(linea) {
    const sep = linea.indexOf("::");
    if (sep < 0) return undefined;
    const m = /^[^0-9\w\p{Letter}]*((?:\p{Extended_Pictographic}|[0-9\p{Letter}\w\s_/-])*?)[_*~`]*$/u.exec(linea.substring(0, sep).trim());
    if (!m) return undefined;
    return { clave: m[1], valor: linea.substring(sep + 2).trim() };
}

/** El valor de un campo en línea: null si está vacío, el texto si no. */
export const valorEnLinea = (v) => (String(v).trim() === "" ? null : String(v).trim());

const LINEA_DE_LISTA = /^[\s>]*(\d+\.|\d+\)|\*|-|\+)\s*(\[.{0,1}\])?\s*(.*)$/mu;

function anadir(mapa, clave, valor) {
    if (!mapa.has(clave)) mapa.set(clave, []);
    mapa.get(clave).push(valor);
}

function unir(destino, fuente) {
    for (const [k, vs] of fuente) destino.set(k, destino.has(k) ? destino.get(k).concat(vs) : vs);
    return destino;
}

/**
 * Los campos y las tareas de una nota, como Dataview 0.5: el frontmatter; los `[clave:: valor]` (y los `clave:: valor`
 * de línea completa) de los elementos de lista que no son tareas; y los de los párrafos, encabezados, tablas… fuera de
 * las listas. Los campos de una tarea son de la tarea, no de la nota. `cache` trae de la caché de metadatos de Obsidian
 * `frontmatter`, `sections` [{ type, inicio, fin }] y `listItems` [{ inicio, fin, task }] (líneas desde 0). Un campo que
 * aparece varias veces vale la lista de sus valores; cada clave tiene además su forma canónica («Fecha Límite» →
 * «fecha-límite») si no existe ya.
 */
export function leerNota(contenido, cache = {}) {
    const lineas = String(contenido ?? "").split("\n");
    const delFrontmatter = new Map();
    const fm = cache.frontmatter ?? {};
    for (const k of Object.keys(fm)) if (k !== "position") anadir(delFrontmatter, k, fm[k]);
    const tareas = [];
    const delTexto = new Map();
    const enListas = new Set();
    // Un elemento por línea, el último: «- [ ] 1. algo» da en la caché una tarea y una lista numerada en la misma línea, y
    // Dataview se queda con la lista (la tarea no cuenta).
    const porLinea = new Map();
    for (const el of cache.listItems ?? []) {
        const m = LINEA_DE_LISTA.exec(lineas[el.inicio] ?? "");
        if (!m) continue;
        for (let i = el.inicio; i <= el.fin; i++) enListas.add(i);
        porLinea.set(el.inicio, { el, m });
    }
    for (const { el, m } of [...porLinea.values()].sort((a, b) => a.el.inicio - b.el.inicio)) {
        const partes = [m[3], ...lineas.slice(el.inicio + 1, el.fin + 1)].map((t) => t.trim());
        if (el.task) {
            tareas.push({ linea: el.inicio, estado: el.task, texto: partes.join("\n") });
            continue;
        }
        const sinSaltos = partes.join(" ");
        const propios = camposEnLinea(sinSaltos, true);
        for (const c of propios) anadir(delTexto, c.clave, valorEnLinea(c.valor));
        if (!propios.length) {
            const c = campoDeLinea(sinSaltos);
            if (c) anadir(delTexto, c.clave, valorEnLinea(c.valor));
        }
    }
    for (const s of cache.sections ?? []) {
        if (s.type === "list" || s.type === "ruling") continue;
        for (let i = s.inicio; i <= s.fin; i++) {
            const linea = lineas[i];
            if (linea === undefined || enListas.has(i) || linea.length > 32768 || !linea.includes("::")) continue;
            const t = linea.trim();
            const enLinea = camposEnLinea(t);
            if (enLinea.length) for (const c of enLinea) anadir(delTexto, c.clave, valorEnLinea(c.valor));
            else {
                const c = campoDeLinea(t);
                if (c) anadir(delTexto, c.clave, valorEnLinea(c.valor));
            }
        }
    }
    const crudos = unir(delFrontmatter, delTexto);
    const canonicos = new Map();
    for (const [k, vs] of crudos) {
        const c = canonica(k);
        if (c && !crudos.has(c)) canonicos.set(c, canonicos.has(c) ? canonicos.get(c).concat(vs) : vs);
    }
    const campos = {};
    for (const [k, vs] of unir(unir(new Map(), crudos), canonicos)) campos[k] = vs.length === 1 ? vs[0] : vs;
    return { campos, tareas };
}

/** Las etiquetas con sus padres, como `file.tags` de Dataview: #a/b → #a, #a/b. */
export function etiquetasConPadres(etiquetas) {
    const r = new Set();
    for (const e of etiquetas) {
        const partes = String(e).replace(/^#?/, "#").split("/");
        for (let i = 1; i <= partes.length; i++) r.add(partes.slice(0, i).join("/"));
    }
    return [...r];
}

/** ¿La ruta está en alguna de las carpetas? Sin carpetas, todo el vault. */
export const dentroDe = (ruta, carpetas = []) =>
    !carpetas.length || carpetas.some((c) => c === "/" || c === "" || ruta === c || ruta.startsWith(c.replace(/\/+$/, "") + "/"));

// ---- fechas -----------------------------------------------------------------------------------------------------------

const dos = (x) => String(x).padStart(2, "0");

/** «AAAA-MM-DD» de un instante, en hora local. */
export const fechaLocal = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
};

const diaUTC = (ms) => {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
};

/** Días de calendario desde el día de `ms` hasta el de `hoy`. */
export const diasDesde = (ms, hoy) => Math.round((diaUTC(hoy) - diaUTC(ms)) / 864e5);

/** Restar días a una fecha «AAAA-MM-DD» (de calendario). */
export function menosDias(fecha, dias) {
    const [a, m, d] = fecha.split("-").map(Number);
    return fechaLocal(new Date(a, m - 1, d - dias).getTime());
}

// ---- opciones de un bloque ----------------------------------------------------------------------------------------------

const camello = (k) => k.trim().replace(/[-_ ]+(\p{Letter})/gu, (m, l) => l.toUpperCase());

/** Un valor escrito en un bloque: true/false, números, listas separadas por comas (`carpetas`) o el texto (sin comillas). */
function valorDeOpcion(clave, v) {
    const t = v.trim();
    if (/^(true|sí|si)$/i.test(t)) return true;
    if (/^(false|no)$/i.test(t)) return false;
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    if (/^(carpetas|stopwords|requeridos)$/.test(clave))
        return t
            .split(",")
            .map((x) => x.trim().replace(/^["']|["']$/g, ""))
            .filter(Boolean);
    return t.replace(/^"(.*)"$/s, "$1").replace(/^'(.*)'$/s, "$1");
}

/**
 * Las opciones de un bloque: la vista (la palabra tras «tablero» en la apertura, o `vista:`) y una opción por línea,
 * `clave: valor` (las claves en kebab o en camello). Las líneas vacías y las que empiezan con # se ignoran.
 */
export function opcionesDeBloque(fuente, apertura = "") {
    const o = {};
    for (const l of String(fuente ?? "").split("\n")) {
        if (!l.trim() || l.trim().startsWith("#")) continue;
        const i = l.indexOf(":");
        if (i < 0) {
            if (!o.vista) o.vista = l.trim();
            continue;
        }
        const k = camello(l.slice(0, i));
        o[k] = valorDeOpcion(k, l.slice(i + 1));
    }
    const enApertura = /^\s*[`~]{3,}\s*\S+\s+(\S+)/.exec(apertura)?.[1];
    if (enApertura && !o.vista) o.vista = enApertura;
    return o;
}

// ---- vistas -------------------------------------------------------------------------------------------------------------
// Cada vista devuelve bloques: { t: "p", md } · { t: "h", nivel, texto } · { t: "tabla", cab, filas } ·
// { t: "lista", items } · { t: "grupo", palabra, tareas, items }. Una celda es { enlace } (una ruta), { md } (markdown),
// o un valor (texto, número, null, lista).

const enlace = (p) => ({ enlace: p.ruta });
const porRuta = (a, b) => (a.ruta < b.ruta ? -1 : a.ruta > b.ruta ? 1 : 0);
const estable = (cmp) => (a, b) => cmp(a, b) || porRuta(a, b);

/** Lo que está en la bandeja: `estado: bandeja`, o sin estado y en la carpeta de la bandeja; lo más viejo primero. */
export function bandeja(paginas, o, hoy = Date.now()) {
    const est = o.campoEstado;
    const en = paginas
        .filter((p) => p.campos[est] === o.estado || (!p.campos[est] && o.carpeta && p.carpeta === o.carpeta))
        .sort(estable((a, b) => a.ctime - b.ctime));
    if (o.resumen) return [{ t: "p", md: en.length === 0 ? o.vacia : rellenar(o.resumen, { n: en.length }) }];
    if (en.length === 0) return [{ t: "p", md: "✅ **Bandeja vacía.** Nada que procesar. Ve a ejecutar." }];
    const edad = (p) => diasDesde(p.ctime, hoy);
    return [
        { t: "p", md: `**${en.length} elemento(s) sin procesar.** ` + (en.length > o.lote ? "⚠️ Procesa en lote: decide rápido, no organices bonito." : "") },
        {
            t: "tabla",
            cab: ["Nota", "Tipo", "Edad (días)"],
            filas: en.slice(0, o.limite).map((p) => [enlace(p), p.campos[o.campoTipo] ?? "—", edad(p) > o.dias ? `🔴 ${edad(p)}` : edad(p)]),
        },
    ];
}

/** La primera tarea sin completar (un estado que no es x ni X), o undefined. */
export const siguienteTarea = (p) => p.tareas.find((t) => t.estado !== "x" && t.estado !== "X");

/** Los proyectos: activos con su siguiente acción y los días sin tocar, en espera y algún día; avisa si pasan del WIP. */
export function proyectos(paginas, o, hoy = Date.now()) {
    const [tipo, est] = [o.campoTipo, o.campoEstado];
    const todos = paginas.filter((p) => p.campos[tipo] === o.tipo);
    const activos = todos.filter((p) => p.campos[est] === o.activo).sort(estable((a, b) => b.mtime - a.mtime));
    const espera = todos.filter((p) => p.campos[est] === o.espera).sort(porRuta);
    const algunDia = todos.filter((p) => p.campos[est] === o.algunDia).sort(porRuta);
    const sinTocar = (p) => diasDesde(p.mtime, hoy);
    const r = [];
    if (activos.length > o.wip)
        r.push({
            t: "p",
            md:
                `⚠️ **${activos.length} proyectos activos (límite: ${o.wip}).** ` +
                `Demasiados frentes = ninguno avanza. Pasa alguno a \`${est}: ${o.espera}\` o \`${o.algunDia}\`.`,
        });
    r.push({ t: "h", nivel: 3, texto: `🟢 Activos (${activos.length})` });
    r.push({
        t: "tabla",
        cab: ["Proyecto", "Siguiente acción", "Días sin tocar"],
        filas: activos.map((p) => [
            enlace(p),
            { md: siguienteTarea(p)?.texto ?? `🚫 SIN siguiente acción — defínela o pasa el proyecto a ${o.espera}` },
            sinTocar(p) > o.dias ? `😴 ${sinTocar(p)}` : sinTocar(p),
        ]),
    });
    if (!o.soloSiguiente) {
        r.push({ t: "h", nivel: 3, texto: `⏸️ En espera (${espera.length})` });
        r.push({ t: "tabla", cab: ["Proyecto", "Esperando"], filas: espera.map((p) => [enlace(p), p.campos[o.campoEspera] ?? "—"]) });
        r.push({ t: "h", nivel: 3, texto: `🌤️ Algún día (${algunDia.length})` });
        r.push({ t: "lista", items: algunDia.map(enlace) });
    }
    return r;
}

/** La salud del estándar en las notas creadas desde `desde`: sin título, sin metadatos, bandeja vieja y huérfanas. */
export function salud(paginas, o, hoy = Date.now()) {
    const [tipo, est] = [o.campoTipo, o.campoEstado];
    const recientes = paginas.filter((p) => !o.desde || fechaLocal(p.ctime) >= String(o.desde)).sort(estable((a, b) => b.ctime - a.ctime));
    const sinTitulo = new RegExp(o.sinTitulo, "i");
    const secciones = [
        ["🏷️ Notas sin título real", recientes.filter((p) => sinTitulo.test(p.nombre)), "Renómbralas con un título descriptivo (o bórralas si ya no aportan)."],
        [
            `📇 Notas sin ${o.requeridos.slice(0, -1).join(", ")}${o.requeridos.length > 1 ? " o " : ""}${o.requeridos.slice(-1)}`,
            recientes.filter((p) => o.requeridos.some((k) => !p.campos[k])),
            `Añade ${o.requeridos
                .map((k) => `\`${k}:\``)
                .join(", ")
                .replace(/, ([^,]*)$/, " y $1")} en Properties, o recréalas desde una plantilla.`,
        ],
        [
            `🧟 Bandeja envejecida (> ${o.dias} días)`,
            recientes.filter((p) => p.campos[est] === o.estadoBandeja && diasDesde(p.ctime, hoy) > o.dias),
            "Decisión rápida por cada una: hacer, agendar, algún-día o borrar.",
        ],
        [
            "🔗 Huérfanas recientes",
            recientes.filter((p) => p.entrantes === 0 && p.salientes === 0 && !o.noHuerfanas.includes(p.campos[tipo])),
            "Enlázalas desde el proyecto/tema al que pertenecen, o archívalas.",
        ],
    ];
    const r = [];
    for (const [titulo, ps, consejo] of secciones) {
        r.push({ t: "h", nivel: 3, texto: `${titulo} (${ps.length})` });
        if (ps.length === 0) r.push({ t: "p", md: "✅ Nada." });
        else r.push({ t: "p", md: consejo }, { t: "lista", items: ps.slice(0, o.limite).map(enlace) });
    }
    return r;
}

/** Las candidatas a resucitar: del tipo pedido (o todas) y sin tocar en más de `dias`; si no hay, cualquiera del tipo. */
export function candidatas(paginas, o, hoy = Date.now()) {
    const delTipo = paginas.filter((p) => (o.tipo ? p.campos[o.campoTipo] === o.tipo : true));
    const viejas = delTipo.filter((p) => diasDesde(p.mtime, hoy) > o.dias);
    return viejas.length === 0 && o.tipo ? delTipo : viejas;
}

/** `n` notas al azar de las candidatas (Fisher–Yates; `azar` da números en [0, 1)). */
export function aleatoria(paginas, o, hoy = Date.now(), azar = Math.random) {
    const ps = candidatas(paginas, o, hoy).slice();
    for (let i = ps.length - 1; i > 0; i--) {
        const j = Math.floor(azar() * (i + 1));
        [ps[i], ps[j]] = [ps[j], ps[i]];
    }
    const elegidas = ps.slice(0, o.n);
    if (elegidas.length === 0) return [{ t: "p", md: "Nada que resucitar todavía." }];
    return [
        { t: "p", md: "¿Sigue viva? Enlázala a un proyecto. ¿Muerta? Archívala o bórrala." },
        { t: "lista", items: elegidas.map(enlace) },
    ];
}

// ---- buscar ---------------------------------------------------------------------------------------------------------------

/** Una fecha de una nota o de un criterio a milisegundos (AAAA-MM-DD y AAAA-MM, a la medianoche local). */
function aTiempo(valor, local = true) {
    const t = String(valor);
    const m = local && /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(t);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3] ?? 1)).getTime() : new Date(t).getTime();
}

/** Un filtro de fecha: `AAAA-MM-DD` (ese día), `<AAAA-MM-DD` (antes) o `>AAAA-MM-DD` (después). */
export function filtroFecha(valor) {
    if (!valor) return null;
    const texto = String(valor);
    const op = texto.includes("<") ? "<" : texto.includes(">") ? ">" : "=";
    const tiempo = aTiempo(texto.replace(/[<>]/g, "").trim(), op === "=");
    return Number.isNaN(tiempo) ? null : { op, tiempo };
}

export function pasaFecha(valor, filtro) {
    if (!filtro) return true;
    if (valor === null || valor === undefined || valor === "") return false;
    const t = typeof valor === "number" ? valor : aTiempo(valor);
    if (Number.isNaN(t)) return false;
    return filtro.op === "<" ? t < filtro.tiempo : filtro.op === ">" ? t > filtro.tiempo : t === filtro.tiempo;
}

const contiene = (valor, criterio) =>
    !criterio || (valor !== null && valor !== undefined && String(valor).toLowerCase().includes(String(criterio).toLowerCase()));

/** El primer campo con valor entre varias claves (las españolas de las notas nuevas y las inglesas de Zotero). */
export const campo = (p, ...claves) => claves.map((k) => p.campos[k]).find((v) => v !== undefined && v !== null);

/** Los criterios de búsqueda escritos como campos en la nota que busca. */
export const CRITERIOS = [
    "keyword",
    "author",
    "recipient",
    "title",
    "publication",
    "date",
    "archive",
    "archive-location",
    "note-title",
    "start-date",
    "end-date",
    "note-created",
    "note-modified",
    "comment",
    "tags",
];

export const hayCriterios = (actual) => CRITERIOS.some((k) => Boolean(actual.campos[k]));

/** Las notas que cumplen los criterios de `actual` (menos keyword, que lee el contenido), ordenadas por `sortby`. */
export function buscar(paginas, actual) {
    const c = actual.campos;
    const f = {
        date: filtroFecha(c.date),
        inicio: filtroFecha(c["start-date"]),
        fin: filtroFecha(c["end-date"]),
        creada: filtroFecha(c["note-created"]),
        editada: filtroFecha(c["note-modified"]),
    };
    const dia = (ms) => aTiempo(fechaLocal(ms));
    const pasa = (p) =>
        contiene(campo(p, "autor", "author"), c.author) &&
        contiene(p.campos.recipient, c.recipient) &&
        contiene(campo(p, "titulo", "title"), c.title) &&
        contiene(campo(p, "publicacion", "publication"), c.publication) &&
        contiene(campo(p, "archivo", "archive"), c.archive) &&
        contiene(campo(p, "archivo_ubicacion", "archive-location"), c["archive-location"]) &&
        contiene(campo(p, "comentario", "comment"), c.comment) &&
        contiene(p.nombre, c["note-title"]) &&
        (!c.date || pasaFecha(campo(p, "publicado", "date"), f.date)) &&
        (!c["start-date"] || pasaFecha(campo(p, "fecha_inicio", "start-date"), f.inicio)) &&
        (!c["end-date"] || pasaFecha(campo(p, "fecha_fin", "end-date"), f.fin)) &&
        (!c["note-created"] || pasaFecha(dia(p.ctime), f.creada)) &&
        (!c["note-modified"] || pasaFecha(dia(p.mtime), f.editada)) &&
        (!c.tags || actual.etiquetas.every((e) => p.etiquetas.includes(e)));
    const clave = (p) => ({ "note-created": p.ctime, "note-modified": p.mtime, "note-title": p.nombre })[c.sortby] ?? p.campos[c.sortby] ?? p.mtime;
    const signo = c.sortorder === "asc" ? 1 : c.sortorder === undefined || c.sortorder === null || c.sortorder === "desc" ? -1 : 1;
    return paginas
        .filter(pasa)
        .map((p, i) => ({ p, i, k: clave(p) }))
        .sort((a, b) => signo * comparar(a.k, b.k) || a.i - b.i)
        .map((x) => x.p);
}

const tipoDe = (x) => (Array.isArray(x) ? "array" : typeof x === "object" ? "object" : typeof x);

/**
 * Comparar dos valores como Dataview: null primero, los de tipos distintos por el nombre del tipo, los números por
 * valor, los textos por localeCompare y las listas por elementos.
 */
export function comparar(a, b) {
    const n = (x) => (x === undefined ? null : x);
    [a, b] = [n(a), n(b)];
    if (a === null && b === null) return 0;
    if (a === null) return -1;
    if (b === null) return 1;
    if (Array.isArray(a) && Array.isArray(b)) {
        for (let i = 0; i < Math.min(a.length, b.length); i++) {
            const r = comparar(a[i], b[i]);
            if (r) return r;
        }
        return a.length - b.length;
    }
    const [ta, tb] = [tipoDe(a), tipoDe(b)];
    if (ta !== tb) return ta.localeCompare(tb);
    if (ta === "number") return a - b;
    if (ta === "boolean") return Number(a) - Number(b);
    return String(typeof a === "object" ? JSON.stringify(a) : a).localeCompare(String(typeof b === "object" ? JSON.stringify(b) : b));
}

/** ¿La palabra clave está en el contenido o en el nombre? (sin mayúsculas) */
export const tieneClave = (contenido, nombre, clave) =>
    String(contenido).toLowerCase().includes(String(clave).toLowerCase()) || String(nombre).toLowerCase().includes(String(clave).toLowerCase());

/** El resultado de una búsqueda: la tabla de títulos, o la completa con `detalle`. */
export function tablaDeBusqueda(paginas, detalle) {
    if (!detalle) return [{ t: "tabla", cab: ["Nota"], filas: paginas.map((p) => [enlace(p)]) }];
    return [
        {
            t: "tabla",
            cab: [
                "Nota",
                "Fecha inicio",
                "Fecha fin",
                "Autor",
                "Destinatario",
                "Título",
                "Publicación",
                "Fecha",
                "Páginas",
                "Archivo",
                "Ubicación",
                "Comentario",
            ],
            filas: paginas.map((p) => [
                enlace(p),
                campo(p, "fecha_inicio", "start-date"),
                campo(p, "fecha_fin", "end-date"),
                campo(p, "autor", "author"),
                p.campos.recipient,
                campo(p, "titulo", "title"),
                campo(p, "publicacion", "publication"),
                campo(p, "publicado", "date"),
                campo(p, "pagina", "page-no"),
                campo(p, "archivo", "archive"),
                campo(p, "archivo_ubicacion", "archive-location"),
                campo(p, "comentario", "comment"),
            ]),
        },
    ];
}

// ---- agrupar ----------------------------------------------------------------------------------------------------------

const SIN_CAMPOS = /\[[^\]]*::[^\]]*\]/g;

/** Las palabras significativas de una tarea: sin campos en línea, sin tildes, con `minLetras` letras y fuera de las vacías. */
export function palabrasDe(texto, minLetras, vacias) {
    const limpio = normalizar(String(texto).replace(SIN_CAMPOS, " "));
    return [...new Set(limpio.split(/[^a-zñ0-9]+/).filter((w) => w.length >= minLetras && !vacias.has(w)))];
}

/**
 * Las tareas pendientes (estado « ») de los diarios de tareas recientes: notas cuyo nombre cumple `patron` y empieza
 * por una fecha que no tiene más de `diasAnalisis` días.
 */
export function tareasRecientes(paginas, o, hoy = Date.now()) {
    const patron = new RegExp(o.patron, "i");
    const limite = menosDias(fechaLocal(hoy), o.diasAnalisis);
    const r = [];
    for (const p of paginas.filter((p) => patron.test(p.nombre) && p.nombre.slice(0, 10) >= limite).sort((a, b) => comparar(a.nombre, b.nombre)))
        for (const t of p.tareas) if (t.estado === " ") r.push({ ruta: p.ruta, nombre: p.nombre, linea: t.linea, texto: t.texto });
    return r;
}

/** Las sugerencias: palabras compartidas por `minTareasPorGrupo` tareas, ni descartadas ni ya agrupadas; las mayores primero. */
export function sugerencias(tareas, o, descartada = () => false) {
    const vacias = new Set((o.stopwords ?? []).map((w) => w.toLowerCase()));
    const porPalabra = new Map();
    for (const t of tareas)
        for (const w of palabrasDe(t.texto, o.minLetrasPalabra, vacias)) {
            if (!porPalabra.has(w)) porPalabra.set(w, []);
            porPalabra.get(w).push(t);
        }
    const marca = new RegExp(`\\[${o.campo}::`);
    const vistos = new Set();
    const r = [];
    for (const [palabra, grupo] of [...porPalabra.entries()].sort((a, b) => b[1].length - a[1].length)) {
        if (grupo.length < o.minTareasPorGrupo || descartada(palabra) || grupo.every((t) => marca.test(t.texto))) continue;
        const clave = grupo
            .map((t) => `${t.ruta}:${t.linea}`)
            .sort()
            .join("|");
        if (vistos.has(clave)) continue;
        vistos.add(clave);
        r.push({ palabra, grupo });
        if (r.length >= o.maxSugerencias) break;
    }
    return r;
}

/** La vista de agrupación: el aviso y una caja por sugerencia. */
export function agrupar(tareas, o, descartada) {
    const ss = sugerencias(tareas, o, descartada);
    if (ss.length === 0) return [{ t: "p", md: "💤 Sin sugerencias: ninguna palabra significativa se repite entre las tareas pendientes recientes." }];
    return [
        {
            t: "p",
            md: `🧩 **${ss.length} posible(s) tema(s) detectado(s)** en tus tareas de los últimos ${o.diasAnalisis} días. Tú decides — el sistema nunca agrupa solo.`,
        },
        ...ss.map(({ palabra, grupo }) => ({
            t: "grupo",
            palabra,
            tareas: grupo,
            items: grupo.map((t) => t.texto.replace(SIN_CAMPOS, "").trim() + `  · ${t.nombre}`),
        })),
    ];
}

/**
 * Añade ` [<campo>:: <palabra>]` a la línea de la tarea si sigue siendo ella (empieza igual) y no tiene ya el campo.
 * Devuelve el contenido nuevo y si cambió.
 */
export function marcarTema(contenido, linea, texto, palabra, campoTema = "tema") {
    const lineas = String(contenido).split("\n");
    const l = lineas[linea];
    if (l === undefined || !l.includes(String(texto).slice(0, 20)) || l.includes(`[${campoTema}::`)) return { contenido, cambio: false };
    lineas[linea] = `${l} [${campoTema}:: ${palabra}]`;
    return { contenido: lineas.join("\n"), cambio: true };
}
