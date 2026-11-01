/**
 * main.js — Tableros, complemento de Obsidian (https://github.com/achalmed/obsidian-tableros).
 *
 * Vistas en bloques de código ```tablero <vista>``` (bandeja, proyectos, salud, aleatoria, buscar, agrupar), leídas de
 * la caché de metadatos de Obsidian y del texto de cada nota, sin Dataview: el frontmatter y los campos en línea
 * `[clave:: valor]` se leen como Dataview. Solo leen; lo único que escribe es el botón «Agrupar» de la agrupación
 * sugerida, que añade `[tema:: palabra]` a las tareas elegidas («No» se recuerda en los ajustes). Además, órdenes
 * «Abrir tablero: <nombre>» configurables, para darles atajo. El núcleo (datos de entrada, bloques de salida) está en
 * nucleo.js.
 */
import {
    Plugin,
    PluginSettingTab,
    Setting,
    Notice,
    MarkdownRenderer,
    MarkdownRenderChild,
    Component,
    SuggestModal,
    Keymap,
    TFile,
    debounce,
    getAllTags,
    normalizePath,
} from "obsidian";
import * as n from "./nucleo.js";

const AJUSTES = {
    campoTipo: "tipo",
    campoEstado: "estado",
    tableros: [],
    bandeja: { carpetas: [], estado: "bandeja", carpeta: "", dias: 7, limite: 100, lote: 20, vacia: "✅ Bandeja vacía." },
    proyectos: { carpetas: [], tipo: "proyecto", activo: "activo", espera: "en_espera", algunDia: "algun_dia", campoEspera: "esperando", wip: 3, dias: 14 },
    salud: {
        carpetas: [],
        desde: "",
        requeridos: ["tipo", "estado", "id", "creado"],
        estadoBandeja: "bandeja",
        dias: 7,
        limite: 30,
        sinTitulo: "^(untitled|sin título|captura$|entrada \\d)",
        noHuerfanas: ["plan-diario"],
    },
    aleatoria: { carpetas: [], tipo: "", dias: 30, n: 3 },
    buscar: { carpetas: [], detalle: false, mensaje: "Escribe criterios en uno o más campos para buscar notas." },
    agrupar: {
        carpetas: [],
        patron: "^\\d{4}-\\d{2}-\\d{2}(?: |-)tareas$",
        diasAnalisis: 7,
        minLetrasPalabra: 4,
        minTareasPorGrupo: 2,
        maxSugerencias: 5,
        campo: "tema",
        stopwords: [],
        descartadas: [],
    },
};
const VISTAS = ["bandeja", "proyectos", "salud", "aleatoria", "buscar", "agrupar"];
const LUEGO = "tableros.agrupar.luego.";

export default class Tableros extends Plugin {
    async onload() {
        const g = (await this.loadData()) || {};
        const d = structuredClone(AJUSTES);
        this.ajustes = { ...d, ...g };
        for (const v of VISTAS) this.ajustes[v] = { ...d[v], ...(g[v] || {}) };
        this.indice = new Map();
        this.vivos = new Set();
        this.refrescar = debounce(() => this.vivos.forEach((b) => b.pintar()), 1500, true);

        this.registerMarkdownCodeBlockProcessor("tablero", (fuente, el, ctx) => ctx.addChild(new Bloque(this, el, fuente, ctx)));
        this.registerEvent(this.app.metadataCache.on("changed", (f) => (this.indice.delete(f.path), this.refrescar())));
        this.registerEvent(this.app.metadataCache.on("resolved", () => this.refrescar()));
        this.registerEvent(this.app.vault.on("delete", (f) => (this.indice.delete(f.path), this.refrescar())));
        this.registerEvent(this.app.vault.on("rename", (f, antes) => (this.indice.delete(antes), this.refrescar())));

        this.addCommand({ id: "abrir", name: "Abrir tablero…", callback: () => this.elegirTablero() });
        this.registrados = [];
        this.registrarTableros();
        this.addSettingTab(new PestanaTableros(this.app, this));
    }

    async guardar() {
        await this.saveData(this.ajustes);
    }

    /** Una orden «Abrir tablero: <nombre>» por tablero de los ajustes (se rehacen al cambiarlos). */
    registrarTableros() {
        for (const id of this.registrados) this.app.commands.removeCommand(`${this.manifest.id}:${id}`);
        this.registrados = [];
        for (const t of this.ajustes.tableros) {
            if (!t.id || !t.ruta) continue;
            const id = `abrir-${t.id}`;
            this.addCommand({ id, name: `Abrir tablero: ${t.nombre || t.id}`, callback: () => this.abrir(t.ruta) });
            this.registrados.push(id);
        }
    }

    async abrir(ruta) {
        const f = this.app.vault.getAbstractFileByPath(normalizePath(ruta));
        if (!(f instanceof TFile)) return new Notice(`No existe: ${ruta}`);
        await this.app.workspace.getLeaf(false).openFile(f);
    }

    elegirTablero() {
        const tableros = this.ajustes.tableros.filter((t) => t.ruta);
        if (!tableros.length) return new Notice("No hay tableros: añádelos en los ajustes de Tableros.");
        const plugin = this;
        new (class extends SuggestModal {
            getSuggestions(q) {
                return tableros.filter((t) => n.normalizar(`${t.nombre} ${t.ruta}`).includes(n.normalizar(q)));
            }
            renderSuggestion(t, el) {
                el.createDiv({ text: t.nombre || t.id });
                el.createEl("small", { text: t.ruta, cls: "tableros-ruta" });
            }
            onChooseSuggestion(t) {
                plugin.abrir(t.ruta);
            }
        })(this.app).open();
    }

    // ---- lectura ------------------------------------------------------------------------------------------------------

    /** Una nota como página de las vistas; se guarda mientras no cambie. */
    async pagina(f) {
        const guardada = this.indice.get(f.path);
        if (guardada && guardada.mtime === f.stat.mtime && guardada.size === f.stat.size) return guardada.pagina;
        const cache = this.app.metadataCache.getFileCache(f) ?? {};
        const linea = (p) => ({ inicio: p.position.start.line, fin: p.position.end.line });
        const { campos, tareas } = n.leerNota(await this.app.vault.cachedRead(f), {
            frontmatter: cache.frontmatter,
            sections: (cache.sections ?? []).map((s) => ({ type: s.type, ...linea(s) })),
            listItems: (cache.listItems ?? []).map((l) => ({ task: l.task, ...linea(l) })),
        });
        const pagina = {
            ruta: f.path,
            nombre: f.basename,
            carpeta: f.parent && f.parent.path !== "/" ? f.parent.path : "",
            ctime: f.stat.ctime,
            mtime: f.stat.mtime,
            campos,
            tareas,
            etiquetas: n.etiquetasConPadres(getAllTags(cache) ?? []),
            salientes: (cache.links?.length ?? 0) + (cache.embeds?.length ?? 0) + (cache.frontmatterLinks?.length ?? 0),
            entrantes: 0,
        };
        this.indice.set(f.path, { mtime: f.stat.mtime, size: f.stat.size, pagina });
        return pagina;
    }

    paginas(carpetas) {
        return Promise.all(
            this.app.vault
                .getMarkdownFiles()
                .filter((f) => n.dentroDe(f.path, carpetas))
                .map((f) => this.pagina(f)),
        );
    }

    /** Cuántos enlaces llegan a cada nota (de la caché de enlaces resueltos). */
    entrantes() {
        const r = new Map();
        for (const destinos of Object.values(this.app.metadataCache.resolvedLinks))
            for (const [destino, veces] of Object.entries(destinos)) r.set(destino, (r.get(destino) ?? 0) + veces);
        return r;
    }

    /** Los bloques de una vista con sus opciones (ajustes de la vista + las del bloque). */
    async vista(o, ruta, azar) {
        switch (o.vista) {
            case "bandeja":
                return n.bandeja(await this.paginas(o.carpetas), o);
            case "proyectos":
                return n.proyectos(await this.paginas(o.carpetas), o);
            case "salud": {
                const e = this.entrantes();
                return n.salud(
                    (await this.paginas(o.carpetas)).map((p) => ({ ...p, entrantes: e.get(p.ruta) ?? 0 })),
                    o,
                );
            }
            case "aleatoria":
                return n.aleatoria(await this.paginas(o.carpetas), o, Date.now(), azar);
            case "buscar": {
                const f = this.app.vault.getAbstractFileByPath(ruta);
                const actual = f instanceof TFile ? await this.pagina(f) : { campos: {}, etiquetas: [] };
                if (!n.hayCriterios(actual)) return [{ t: "p", md: o.mensaje }];
                let ps = n.buscar(await this.paginas(o.carpetas), actual);
                const clave = actual.campos.keyword;
                if (clave) {
                    const textos = await Promise.all(ps.map((p) => this.app.vault.cachedRead(this.app.vault.getAbstractFileByPath(p.ruta))));
                    ps = ps.filter((p, i) => n.tieneClave(textos[i], p.nombre, clave));
                }
                return n.tablaDeBusqueda(ps, o.detalle);
            }
            case "agrupar": {
                const descartada = (w) => this.ajustes.agrupar.descartadas.includes(w) || sesion(LUEGO + w) === "1";
                return n.agrupar(n.tareasRecientes(await this.paginas(o.carpetas), o), o, descartada);
            }
            default:
                return [{ t: "p", md: `⚠️ Vista desconocida «${o.vista ?? ""}». Vistas: ${VISTAS.join(", ")} (\`\`\`tablero proyectos\`\`\`).` }];
        }
    }

    // ---- agrupar ------------------------------------------------------------------------------------------------------

    async agruparTareas(palabra, tareas, campo) {
        let hechas = 0;
        for (const t of tareas) {
            const f = this.app.vault.getAbstractFileByPath(t.ruta);
            if (!(f instanceof TFile)) continue;
            await this.app.vault.process(f, (texto) => {
                const r = n.marcarTema(texto, t.linea, t.texto, palabra, campo);
                if (r.cambio) hechas++;
                return r.contenido;
            });
        }
        new Notice(`🧩 [${campo}:: ${palabra}] añadido a ${hechas} tarea(s).`);
    }

    async descartar(palabra) {
        const a = this.ajustes.agrupar;
        if (!a.descartadas.includes(palabra)) a.descartadas.push(palabra);
        await this.guardar();
    }
}

/** sessionStorage, que puede faltar (vista previa, ventana privada). */
function sesion(clave, valor) {
    try {
        if (valor === undefined) return window.sessionStorage.getItem(clave);
        window.sessionStorage.setItem(clave, valor);
    } catch (e) {
        return null;
    }
}

/** Un generador de números en [0, 1) con semilla (mulberry32): la aleatoria no cambia al refrescar, sí al reabrir. */
function conSemilla(semilla) {
    let s = semilla >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Un bloque ```tablero```: se pinta al cargar y cada vez que cambia el vault. */
class Bloque extends MarkdownRenderChild {
    constructor(plugin, el, fuente, ctx) {
        super(el);
        this.plugin = plugin;
        this.fuente = fuente;
        this.ctx = ctx;
        this.semilla = Math.floor(Math.random() * 2 ** 32);
        this.turno = 0;
        this.hoverPopover = null;
    }

    onload() {
        this.plugin.vivos.add(this);
        this.pintar();
    }

    onunload() {
        this.plugin.vivos.delete(this);
    }

    opciones() {
        const info = this.ctx.getSectionInfo(this.containerEl);
        const apertura = info ? info.text.split("\n")[info.lineStart] : "";
        const b = n.opcionesDeBloque(this.fuente, apertura);
        const a = this.plugin.ajustes;
        return { campoTipo: a.campoTipo, campoEstado: a.campoEstado, ...(a[b.vista] || {}), ...b };
    }

    async pintar() {
        const turno = ++this.turno;
        let bloques;
        try {
            bloques = await this.plugin.vista(this.opciones(), this.ctx.sourcePath, conSemilla(this.semilla));
        } catch (e) {
            console.error("[tableros]", e);
            bloques = [{ t: "p", md: `⚠️ Tableros: ${e.message}` }];
        }
        if (turno !== this.turno) return;
        // Se pinta fuera de la página y se cambia de una vez: un refresco que llega a media pintura no mezcla las dos.
        const hijo = this.addChild(new Component());
        const el = createDiv();
        for (const b of bloques) await this.bloque(b, el, hijo);
        if (turno !== this.turno) return this.removeChild(hijo);
        if (this.hijo) this.removeChild(this.hijo);
        this.hijo = hijo;
        this.containerEl.addClass("tableros");
        this.containerEl.replaceChildren(...el.childNodes);
    }

    async bloque(b, el, hijo) {
        if (b.t === "p") return MarkdownRenderer.render(this.plugin.app, b.md, el.createDiv({ cls: "tableros-parrafo" }), this.ctx.sourcePath, hijo);
        if (b.t === "h") return el.createEl(`h${b.nivel}`, { text: b.texto });
        if (b.t === "lista") {
            const ul = el.createEl("ul", { cls: "list-view-ul" });
            for (const i of b.items) await this.celda(i, ul.createEl("li"), hijo);
            return;
        }
        if (b.t === "tabla") {
            const tabla = el.createEl("table", { cls: "table-view-table" });
            const cab = tabla.createEl("thead").createEl("tr", { cls: "table-view-tr-header" });
            for (const c of b.cab) cab.createEl("th", { cls: "table-view-th", text: c });
            const cuerpo = tabla.createEl("tbody", { cls: "table-view-tbody" });
            for (const fila of b.filas) {
                const tr = cuerpo.createEl("tr");
                for (const c of fila) await this.celda(c, tr.createEl("td"), hijo);
            }
            return;
        }
        if (b.t === "grupo") return this.grupo(b, el);
    }

    async celda(v, el, hijo) {
        if (v === null || v === undefined || v === "") return el.setText("-");
        if (Array.isArray(v)) {
            const ul = el.createEl("ul", { cls: "dataview-ul" });
            for (const x of v) await this.celda(x, ul.createEl("li"), hijo);
            return;
        }
        if (typeof v === "object" && v.enlace) return this.enlace(v.enlace, el);
        if (typeof v === "object" && "md" in v) return this.markdown(v.md, el, hijo);
        if (typeof v === "number" || typeof v === "boolean") return el.setText(String(v));
        if (typeof v === "object") return el.setText(JSON.stringify(v));
        return this.markdown(String(v), el, hijo);
    }

    /** Markdown en línea: sin el párrafo que envuelve al texto de una sola línea. */
    async markdown(md, el, hijo) {
        const tmp = createDiv();
        await MarkdownRenderer.render(this.plugin.app, md, tmp, this.ctx.sourcePath, hijo);
        const solo = tmp.childNodes.length === 1 && tmp.firstChild.nodeName === "P" ? tmp.firstChild : tmp;
        while (solo.firstChild) el.appendChild(solo.firstChild);
    }

    enlace(ruta, el) {
        const app = this.plugin.app;
        const nombre = ruta.split("/").pop().replace(/\.md$/, "");
        const a = el.createEl("a", { cls: "internal-link", text: nombre, href: ruta, attr: { "data-href": ruta } });
        a.addEventListener("click", (e) => {
            e.preventDefault();
            app.workspace.openLinkText(ruta, this.ctx.sourcePath, Keymap.isModEvent(e));
        });
        a.addEventListener("mouseover", (e) =>
            app.workspace.trigger("hover-link", {
                event: e,
                source: "preview",
                hoverParent: this,
                targetEl: a,
                linktext: ruta,
                sourcePath: this.ctx.sourcePath,
            }),
        );
    }

    grupo(b, el) {
        const o = this.opciones();
        const caja = el.createDiv({ cls: "tableros-grupo" });
        caja.createEl("strong", { text: `Estas ${b.tareas.length} tareas parecen del mismo tema: «${b.palabra}»` });
        const ul = caja.createEl("ul");
        for (const i of b.items) ul.createEl("li", { text: i });
        const botones = caja.createDiv({ cls: "tableros-botones" });
        const boton = (texto, accion) => botones.createEl("button", { text: texto }).addEventListener("click", accion);
        boton(`✅ Agrupar como [${o.campo}:: ${b.palabra}]`, async () => {
            caja.remove();
            await this.plugin.agruparTareas(b.palabra, b.tareas, o.campo);
        });
        boton("🚫 No", async () => {
            caja.remove();
            await this.plugin.descartar(b.palabra);
        });
        boton("⏰ Más tarde", () => {
            sesion(LUEGO + b.palabra, "1");
            caja.remove();
        });
    }
}

// Las opciones de cada vista en los ajustes: [clave, nombre, descripción, forma ("texto", "numero" o "lista")].
const CARPETAS = ["carpetas", "Carpetas", "Una por línea; la vista solo mira las notas que cuelgan de ellas. Vacía = todo el vault.", "lista"];
const OPCIONES = {
    bandeja: [
        CARPETAS,
        ["estado", "Estado de la bandeja", "Una nota con este estado está en la bandeja.", "texto"],
        [
            "carpeta",
            "Carpeta de la bandeja",
            "Una nota sin estado en esta carpeta también está en la bandeja (creada fuera del sistema). Vacía = ninguna.",
            "texto",
        ],
        ["dias", "Días para marcar en rojo", "Lo que lleva más días sin procesar sale con 🔴.", "numero"],
        ["limite", "Filas como máximo", "En la tabla (el recuento es de todas).", "numero"],
    ],
    proyectos: [
        CARPETAS,
        ["tipo", "Tipo de un proyecto", "El valor de «tipo» de las notas de proyecto.", "texto"],
        ["activo", "Estado activo", "", "texto"],
        ["espera", "Estado en espera", "", "texto"],
        ["algunDia", "Estado algún día", "", "texto"],
        ["campoEspera", "Campo de lo que se espera", "Se muestra junto a los proyectos en espera.", "texto"],
        ["wip", "Límite de activos (WIP)", "Con más activos, avisa.", "numero"],
        ["dias", "Días para dar por detenido", "Un activo sin tocar más días sale con 😴.", "numero"],
    ],
    salud: [
        CARPETAS,
        ["desde", "Desde", "AAAA-MM-DD: solo se auditan las notas creadas desde ese día. Vacío = todas.", "texto"],
        ["requeridos", "Campos obligatorios", "Uno por línea; una nota sin alguno sale en «sin metadatos».", "lista"],
        ["estadoBandeja", "Estado de la bandeja", "", "texto"],
        ["dias", "Días de bandeja envejecida", "", "numero"],
        ["limite", "Notas por sección como máximo", "", "numero"],
        ["sinTitulo", "Nombre sin título real", "Expresión regular (sin mayúsculas) de los nombres automáticos.", "texto"],
        ["noHuerfanas", "Tipos que no cuentan como huérfanos", "Uno por línea.", "lista"],
    ],
    aleatoria: [CARPETAS, ["dias", "Días para ser antigua", "Se prefieren las notas sin tocar en más días.", "numero"], ["n", "Cuántas", "", "numero"]],
    buscar: [CARPETAS],
    agrupar: [
        CARPETAS,
        ["patron", "Nombre de los diarios de tareas", "Expresión regular; el nombre empieza por AAAA-MM-DD.", "texto"],
        ["diasAnalisis", "Días analizados", "", "numero"],
        ["minLetrasPalabra", "Letras mínimas de una palabra", "", "numero"],
        ["minTareasPorGrupo", "Tareas mínimas por grupo", "", "numero"],
        ["maxSugerencias", "Sugerencias como máximo", "", "numero"],
        ["campo", "Campo del tema", "«Agrupar» añade [campo:: palabra].", "texto"],
        ["stopwords", "Palabras vacías", "Una por línea; nunca forman grupo.", "lista"],
        ["descartadas", "Descartadas («No»)", "Una por línea; no vuelven a sugerirse.", "lista"],
    ],
};

class PestanaTableros extends PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display() {
        const { containerEl } = this;
        const p = this.plugin;
        const a = p.ajustes;
        containerEl.empty();
        containerEl.createEl("p", {
            cls: "setting-item-description",
            text: "Bloques: ```tablero <vista>``` con una opción por línea («wip: 3», «carpetas: notas, tareas»…), que manda sobre lo de aquí. Vistas: bandeja, proyectos, salud, aleatoria, buscar y agrupar.",
        });

        new Setting(containerEl).setName("Tableros").setHeading();
        containerEl.createEl("p", {
            cls: "setting-item-description",
            text: "Cada uno da la orden «Abrir tablero: <nombre>» (asígnale atajo en Ajustes → Atajos); el identificador es el de la orden y no debe cambiar si ya tiene atajo.",
        });
        a.tableros.forEach((t, i) => {
            new Setting(containerEl)
                .addText((x) =>
                    x
                        .setPlaceholder("identificador")
                        .setValue(t.id)
                        .onChange(async (v) => ((t.id = n.normalizar(v).replace(/[^a-z0-9-]+/g, "-")), await this.guardarTableros())),
                )
                .addText((x) =>
                    x
                        .setPlaceholder("nombre")
                        .setValue(t.nombre)
                        .onChange(async (v) => ((t.nombre = v), await this.guardarTableros())),
                )
                .addText((x) =>
                    x
                        .setPlaceholder("ruta/de/la-nota.md")
                        .setValue(t.ruta)
                        .onChange(async (v) => ((t.ruta = v.trim()), await this.guardarTableros())),
                )
                .addExtraButton((b) =>
                    b
                        .setIcon("trash")
                        .setTooltip("Quitar")
                        .onClick(async () => {
                            a.tableros.splice(i, 1);
                            await this.guardarTableros();
                            this.display();
                        }),
                );
        });
        new Setting(containerEl).addButton((b) =>
            b.setButtonText("Añadir un tablero").onClick(async () => {
                a.tableros.push({ id: `tablero-${a.tableros.length + 1}`, nombre: "", ruta: "" });
                await this.guardarTableros();
                this.display();
            }),
        );

        new Setting(containerEl).setName("Campos").setHeading();
        for (const [k, nombre] of [
            ["campoTipo", "Campo del tipo"],
            ["campoEstado", "Campo del estado"],
        ])
            new Setting(containerEl).setName(nombre).addText((x) => x.setValue(a[k]).onChange(async (v) => ((a[k] = v.trim()), await p.guardar())));

        for (const v of VISTAS) {
            new Setting(containerEl).setName(`Vista ${v}`).setHeading();
            for (const [k, nombre, desc, forma] of OPCIONES[v]) {
                const s = new Setting(containerEl).setName(nombre).setDesc(desc);
                const obj = a[v];
                if (forma === "lista")
                    s.addTextArea((x) => {
                        x.inputEl.rows = k === "stopwords" ? 8 : 3;
                        x.inputEl.addClass("tableros-area");
                        x.setValue((obj[k] ?? []).join("\n")).onChange(
                            async (t) => (
                                (obj[k] = t
                                    .split("\n")
                                    .map((l) => l.trim())
                                    .filter(Boolean)),
                                await p.guardar()
                            ),
                        );
                    });
                else
                    s.addText((x) =>
                        x.setValue(String(obj[k] ?? "")).onChange(async (t) => {
                            obj[k] = forma === "numero" ? Number(t) || 0 : t;
                            await p.guardar();
                        }),
                    );
            }
        }
    }

    async guardarTableros() {
        await this.plugin.guardar();
        this.plugin.registrarTableros();
    }
}
