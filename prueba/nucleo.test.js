// prueba/nucleo.test.js — el núcleo de Tableros, sin Obsidian: `npm test`.
// Las salidas esperadas reproducen las de las vistas de DataviewJS a las que reemplaza (bandeja, proyectos, salud,
// aleatoria, buscar y agrupar) y la lectura de campos de Dataview 0.5.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as n from "../src/nucleo.js";

const HOY = new Date(2026, 9, 31, 22, 0).getTime();
const dia = (a, m, d) => new Date(a, m - 1, d, 10, 0).getTime();
const pag = (ruta, campos = {}, extra = {}) => ({
    ruta,
    nombre: ruta.split("/").pop().replace(/\.md$/, ""),
    carpeta: ruta.split("/").slice(0, -1).join("/"),
    ctime: dia(2026, 10, 1),
    mtime: dia(2026, 10, 30),
    campos,
    tareas: [],
    etiquetas: [],
    entrantes: 1,
    salientes: 1,
    ...extra,
});
const CAMPOS = { campoTipo: "tipo", campoEstado: "estado" };

test("campos en línea: corchetes, paréntesis, línea completa y anidamientos", () => {
    assert.deepEqual(
        n.camposEnLinea("Tarea [prioridad:: alta] y (tema:: latex [x])").map((c) => [c.clave, c.valor]),
        [
            ["prioridad", "alta"],
            ["tema", "latex [x]"],
        ],
    );
    assert.deepEqual(n.camposEnLinea("[a](b) sin campos"), []);
    assert.deepEqual(n.campoDeLinea("keyword:: cuba"), { clave: "keyword", valor: "cuba" });
    assert.deepEqual(n.campoDeLinea("**autor**:: Amaya"), { clave: "autor", valor: "Amaya" });
    assert.equal(n.campoDeLinea("a.b:: c"), undefined);
    assert.equal(n.valorEnLinea("  "), null);
    assert.equal(n.canonica("Fecha Límite"), "fecha-límite");
});

test("leer una nota: frontmatter, campos sueltos, de listas (no de tareas) y tareas", () => {
    const texto = [
        "---",
        "tipo: proyecto",
        "estado: activo",
        "---",
        "keyword:: cuba",
        "",
        "- [ ] uno [estado:: en-progreso]",
        "  sigue",
        "- [x] dos",
        "- nota:: suelta",
    ].join("\n");
    const cache = {
        frontmatter: { tipo: "proyecto", estado: "activo" },
        sections: [
            { type: "yaml", inicio: 0, fin: 3 },
            { type: "paragraph", inicio: 4, fin: 4 },
            { type: "list", inicio: 6, fin: 9 },
        ],
        listItems: [
            { inicio: 6, fin: 7, task: " " },
            { inicio: 8, fin: 8, task: "x" },
            { inicio: 9, fin: 9 },
        ],
    };
    const { campos, tareas } = n.leerNota(texto, cache);
    assert.equal(campos.tipo, "proyecto");
    assert.equal(campos.estado, "activo"); // los campos de una tarea son de la tarea
    assert.equal(campos.keyword, "cuba");
    assert.equal(campos.nota, "suelta");
    assert.deepEqual(tareas, [
        { linea: 6, estado: " ", texto: "uno [estado:: en-progreso]\nsigue" },
        { linea: 8, estado: "x", texto: "dos" },
    ]);
});

test("opciones de un bloque", () => {
    assert.deepEqual(n.opcionesDeBloque("wip: 3\nsolo-siguiente: true", "```tablero proyectos"), { wip: 3, soloSiguiente: true, vista: "proyectos" });
    assert.deepEqual(n.opcionesDeBloque('bandeja\ncarpetas: notas, "datafw"\nresumen: "**{n}** esperando"'), {
        vista: "bandeja",
        carpetas: ["notas", "datafw"],
        resumen: "**{n}** esperando",
    });
    assert.ok(n.dentroDe("notas/a.md", ["notas"]) && !n.dentroDe("notas-b/a.md", ["notas"]) && n.dentroDe("x.md", []));
});

test("bandeja: estado bandeja o sin estado en su carpeta; edad en rojo", () => {
    const o = { ...CAMPOS, estado: "bandeja", carpeta: "notas/00-bandeja", dias: 7, limite: 100, lote: 20 };
    const ps = [
        pag("notas/00-bandeja/a.md", {}, { ctime: dia(2026, 10, 20) }),
        pag("notas/00-bandeja/b.md", { estado: "hecho" }),
        pag("tareas/c.md", { estado: "bandeja", tipo: "idea" }, { ctime: dia(2026, 10, 28) }),
        pag("tareas/d.md", { estado: ["bandeja", "otro"] }),
    ];
    const r = n.bandeja(ps, o, HOY);
    assert.equal(r[0].md, "**2 elemento(s) sin procesar.** ");
    assert.deepEqual(r[1].filas, [
        [{ enlace: "notas/00-bandeja/a.md" }, "—", "🔴 11"],
        [{ enlace: "tareas/c.md" }, "idea", 3],
    ]);
    assert.deepEqual(n.bandeja([], o, HOY), [{ t: "p", md: "✅ **Bandeja vacía.** Nada que procesar. Ve a ejecutar." }]);
    assert.deepEqual(n.bandeja(ps, { ...o, resumen: "**{n} esperando**", vacia: "vacía" }, HOY), [{ t: "p", md: "**2 esperando**" }]);
});

test("proyectos: siguiente acción, detenidos, WIP y estados", () => {
    const o = { ...CAMPOS, tipo: "proyecto", activo: "activo", espera: "en_espera", algunDia: "algun_dia", campoEspera: "esperando", wip: 1, dias: 14 };
    const ps = [
        pag(
            "notas/a.md",
            { tipo: "proyecto", estado: "activo" },
            {
                tareas: [
                    { linea: 3, estado: "x", texto: "hecha" },
                    { linea: 4, estado: ">", texto: "sigue" },
                ],
            },
        ),
        pag("notas/b.md", { tipo: "proyecto", estado: "activo" }, { mtime: dia(2026, 10, 1) }),
        pag("notas/c.md", { tipo: "proyecto", estado: "en_espera", esperando: "MEF" }),
        pag("notas/d.md", { tipo: "proyecto", estado: "algun_dia" }),
    ];
    const r = n.proyectos(ps, o, HOY);
    assert.match(r[0].md, /^⚠️ \*\*2 proyectos activos \(límite: 1\)\.\*\*/);
    assert.deepEqual(r[2].filas, [
        [{ enlace: "notas/a.md" }, { md: "sigue" }, 1],
        [{ enlace: "notas/b.md" }, { md: "🚫 SIN siguiente acción — defínela o pasa el proyecto a en_espera" }, "😴 30"],
    ]);
    assert.deepEqual(r[4].filas, [[{ enlace: "notas/c.md" }, "MEF"]]);
    assert.deepEqual(r[6].items, [{ enlace: "notas/d.md" }]);
    assert.equal(n.proyectos(ps, { ...o, soloSiguiente: true }, HOY).length, 3);
});

test("salud: cuatro secciones sobre lo creado desde la fecha", () => {
    const o = {
        ...CAMPOS,
        desde: "2026-07-06",
        requeridos: ["tipo", "estado", "id", "creado"],
        estadoBandeja: "bandeja",
        dias: 7,
        limite: 30,
        sinTitulo: "^(untitled|sin título|captura$|entrada \\d)",
        noHuerfanas: ["plan-diario"],
    };
    const ps = [
        pag("notas/Untitled 2.md", { tipo: "nota", estado: "bandeja", id: 1, creado: "x" }, { entrantes: 0, salientes: 0 }),
        pag("notas/vieja.md", {}, { ctime: dia(2026, 1, 1) }),
        pag("diario/plan.md", { tipo: "plan-diario", estado: "activo", id: 2, creado: "x" }, { entrantes: 0, salientes: 0 }),
    ];
    const r = n.salud(ps, o, HOY);
    assert.deepEqual(
        r.filter((b) => b.t === "h").map((b) => b.texto),
        ["🏷️ Notas sin título real (1)", "📇 Notas sin tipo, estado, id o creado (0)", "🧟 Bandeja envejecida (> 7 días) (1)", "🔗 Huérfanas recientes (1)"],
    );
    assert.equal(r[4].md, "✅ Nada.");
});

test("aleatoria: viejas del tipo, o cualquiera del tipo si no hay viejas", () => {
    const o = { ...CAMPOS, tipo: "idea", dias: 30, n: 3 };
    const nueva = pag("notas/n.md", { tipo: "idea" });
    const vieja = pag("notas/v.md", { tipo: "idea" }, { mtime: dia(2026, 1, 1) });
    assert.deepEqual(n.candidatas([nueva, vieja], o, HOY), [vieja]);
    assert.deepEqual(n.candidatas([nueva], o, HOY), [nueva]);
    assert.deepEqual(n.aleatoria([], o, HOY), [{ t: "p", md: "Nada que resucitar todavía." }]);
});

test("buscar: campos de texto, fechas, etiquetas y orden", () => {
    const ps = [
        pag("notas/a.md", { autor: "Amaya, José", "start-date": "2020-03-01" }, { etiquetas: ["#cuba", "#tema"] }),
        pag("notas/b.md", { author: "Pérez", "start-date": "2021-01-01" }),
        pag("notas/c.md", { autor: "Amaya" }),
    ];
    const actual = (campos, etiquetas = []) => ({ campos, etiquetas });
    assert.deepEqual(
        n
            .buscar(ps, actual({ author: "amaya" }))
            .map((p) => p.nombre)
            .sort(),
        ["a", "c"],
    );
    assert.deepEqual(
        n.buscar(ps, actual({ "start-date": ">2020-06-01" })).map((p) => p.nombre),
        ["b"],
    );
    assert.deepEqual(
        n.buscar(ps, actual({ "start-date": "2020-03-01" })).map((p) => p.nombre),
        ["a"],
    );
    assert.deepEqual(
        n.buscar(ps, actual({ tags: "#cuba" }, ["#cuba"])).map((p) => p.nombre),
        ["a"],
    );
    assert.deepEqual(
        n.buscar(ps, actual({ sortby: "start-date", sortorder: "desc" })).map((p) => p.nombre),
        ["b", "a", "c"],
    );
    assert.ok(n.hayCriterios(actual({ keyword: "cuba" })) && !n.hayCriterios(actual({ keyword: null })));
    assert.ok(n.tieneClave("texto con Cuba", "x", "cuba"));
    assert.equal(n.tablaDeBusqueda(ps, true)[0].cab.length, 12);
});

test("agrupar: palabras compartidas, descartadas y ya agrupadas", () => {
    const o = {
        patron: "^\\d{4}-\\d{2}-\\d{2}(?: |-)tareas$",
        diasAnalisis: 7,
        minLetrasPalabra: 4,
        minTareasPorGrupo: 2,
        maxSugerencias: 5,
        campo: "tema",
        stopwords: ["revisar"],
    };
    const t = (texto, linea) => ({ linea, estado: " ", texto });
    const ps = [
        pag(
            "tareas/2026-10-30-tareas.md",
            {},
            { tareas: [t("Revisar LaTeX del informe", 1), t("Compilar látex con biber", 2), { linea: 3, estado: "x", texto: "latex hecho" }] },
        ),
        pag("tareas/2026-10-01-tareas.md", {}, { tareas: [t("latex viejo", 1)] }),
        pag("tareas/otra.md", {}, { tareas: [t("latex fuera", 1)] }),
    ];
    const tareas = n.tareasRecientes(ps, o, HOY);
    assert.equal(tareas.length, 2);
    const ss = n.sugerencias(tareas, o);
    assert.deepEqual(
        ss.map((s) => [s.palabra, s.grupo.length]),
        [["latex", 2]],
    );
    assert.deepEqual(
        n.sugerencias(tareas, o, (w) => w === "latex"),
        [],
    );
    const r = n.agrupar(tareas, o);
    assert.equal(r[1].items[0], "Revisar LaTeX del informe  · 2026-10-30-tareas");
    const m = n.marcarTema("a\n- [ ] Revisar LaTeX del informe", 1, "Revisar LaTeX del informe", "latex");
    assert.deepEqual(m, { contenido: "a\n- [ ] Revisar LaTeX del informe [tema:: latex]", cambio: true });
    assert.equal(n.marcarTema(m.contenido, 1, "Revisar LaTeX del informe", "latex").cambio, false);
});

test("fechas de calendario", () => {
    assert.equal(n.diasDesde(dia(2026, 10, 24), HOY), 7);
    assert.equal(n.menosDias("2026-11-03", 7), "2026-10-27");
    assert.deepEqual(n.etiquetasConPadres(["#a/b", "c"]), ["#a", "#a/b", "#c"]);
});

test("una tarea numerada («- [ ] 1. algo») no cuenta como tarea, como en Dataview", () => {
    const cache = {
        sections: [{ type: "list", inicio: 0, fin: 0 }],
        listItems: [
            { inicio: 0, fin: 0, task: " " },
            { inicio: 0, fin: 0 },
        ],
    };
    assert.deepEqual(n.leerNota("- [ ] 1. algo", cache).tareas, []);
});

test("comparar como Dataview: null primero y tipos distintos por el nombre del tipo", () => {
    assert.deepEqual([3, "b", null, ["a"], "a"].sort(n.comparar), [null, ["a"], 3, "a", "b"]);
});
