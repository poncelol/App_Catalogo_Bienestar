/**
 * Asistente del catálogo: consultas a los datos y revisión de lo que responde el modelo de IA.
 *
 * El modelo corre en el dispositivo (ver motor-ia), es pequeño y no conoce el catálogo. Por eso no decide qué buscar:
 * la app entiende la pregunta, consulta los artículos ya descargados (consultarCatalogo) y le pasa los datos; el
 * modelo solo redacta la respuesta con ellos. Este archivo no depende de la librería del modelo, para poder
 * probarlo y usarlo en cualquier plataforma.
 */
import {
  REGIONES, SIGLAS, contar, diasHasta, diasVigencia, dinero, entero, fechaCorta, hojasNegociacion, hoyISO, nArt, sinAcentos,
  type Articulo, type Hoja,
} from '@/data/abasto';
import { filtrarArticulos, palabras, type Orden } from '@/data/busqueda';

/** Consulta al catálogo con su descripción (el formato de herramientas de los modelos de IA). */
export type Herramienta = {
  type: 'function';
  function: { name: string; description: string; parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] } };
  execute: (args: Record<string, unknown>) => string;
};

/** Mensaje de la conversación tal como se muestra. */
export type Mensaje = {
  id: string;
  rol: 'usuario' | 'asistente';
  texto: string;
  /** Artículos que encontró la consulta al catálogo, para mostrarlos bajo la respuesta. */
  articulos?: Articulo[];
  /** Mientras el modelo escribe la respuesta. */
  pendiente?: boolean;
  error?: boolean;
  /** Advertencia cuando la respuesta trae datos que no salieron del catálogo (ver revisarRespuesta). */
  aviso?: string;
  /** Pregunta que originó una respuesta con error, para poder reintentarla. */
  pregunta?: string;
  /** Proveedores o productos que se pidieron («¿quién vende aceite?»), como tarjetas. */
  proveedores?: Grupo[];
  productos?: Grupo[];
  /** Hojas de negociación, tipos de inventario y regiones, también como tarjetas. */
  hojas?: Grupo[];
  inventarios?: Grupo[];
  regiones?: Grupo[];
  /** Lo que la app entendió que se buscó («vinagre · región Metropolitana»), para que se note si tomó la pregunta anterior. */
  entendido?: string;
};

export type PropsChat = {
  mensajes: Mensaje[];
  setMensajes: (f: (m: Mensaje[]) => Mensaje[]) => void;
  onVerArticulo: (a: Articulo) => void;
  onVerProveedor: (cve: string) => void;
  onVerProducto: (prod: string) => void;
  onVerHoja: (negociacion: string) => void;
  onVerInventario: (inventario: string) => void;
  onVerRegion: (sigla: string) => void;
};

/** En qué va el modelo: revisando si ya está descargado, descargando, cargando en memoria, listo o con error. */
export type EstadoMotor =
  | { fase: 'revisando' }
  | { fase: 'descargando'; progreso: number }
  | { fase: 'cargando'; progreso?: number }
  | { fase: 'listo' }
  | { fase: 'error'; tipo: 'descarga' | 'carga' | 'navegador' | 'app'; detalle: string };

/** Lo que el chat necesita del modelo; cada plataforma lo implementa con su librería (motor-ia). */
export type Motor = {
  estado: EstadoMotor;
  /** Manda el mensaje (pregunta con datos, ver mensajeConDatos); `onCrudo` recibe todo lo escrito hasta el momento. */
  enviar: (mensaje: string, onCrudo: (crudo: string) => void) => Promise<{ texto: string; cancelado: boolean }>;
  detener: () => void;
  /** Memoria de contexto del modelo (en tokens) que queda para cada pregunta: instrucciones, datos y respuesta. */
  contexto: number;
  /** Artículos que se le pasan por pregunta, como mucho (menos = empieza a responder antes). */
  maxArticulos?: number;
  /**
   * Caracteres de datos por pregunta, como mucho, aunque quepan más en su memoria: cuanto menos lee, antes empieza a
   * responder. Si no caben, se pasan con menos detalle (ver consultarCatalogo).
   */
  maxDatos?: number;
};

/**
 * Cuántos artículos se le pasan al modelo por consulta, como mucho: cada uno es más texto que leer antes de empezar
 * a responder. Cada motor puede pedir menos (en el teléfono, 5; ver Motor.maxArticulos).
 */
const MAX_ARTICULOS = 8;
/** Largo máximo de la respuesta, en tokens: escribir es lo más lento, y el detalle ya está en las tarjetas. */
export const RESPUESTA_MAX = 200;

/**
 * Cuántos caracteres de datos caben en la memoria del modelo: lo que queda tras las instrucciones, la pregunta y
 * la respuesta. Se cuentan unos 2.6 caracteres por token (los nombres en mayúsculas y los números rinden menos
 * que el texto normal).
 */
export function presupuestoDatos(contexto: number) {
  const tokens = contexto - Math.ceil(instrucciones().length / 2.6) - 150 - RESPUESTA_MAX;
  return Math.max(1500, Math.floor(tokens * 2.6));
}

/**
 * Instrucciones del modelo. Cortas: el modelo las lee completas antes de cada respuesta. Solo cubren lo que le
 * llega al modelo (artículos y comparaciones); las listas de proveedores, hojas, regiones, tipos de inventario, el
 * resumen, lo que no se encontró y lo que no es del catálogo se responden sin él (ver respuestaDirecta).
 */
export function instrucciones() {
  return [
    'Eres el asistente del catálogo del Programa de Abasto Rural 2026 de Alimentación para el Bienestar. Responde en español, con palabras sencillas.',
    'Usa SOLO los "Datos del catálogo" del mensaje: no inventes artículos, precios ni cantidades.',
    // (Sin un ejemplo con cifras: un modelo pequeño lo copia tal cual en respuestas que no tienen nada que ver)
    '- Empieza contestando directo en una frase, con el total y el tema exactos de los datos.',
    '- Luego 2 o 3 artículos útiles, uno por viñeta: nombre, marca, presentación y precio.',
    '- Las cuentas ya están hechas (total, más bajo, más alto, promedio, precio por litro o kilo): repítelas, no calcules. Para comparar presentaciones distintas, usa el precio por litro o kilo.',
    '- Si hay "Comparación", empieza por su "Conclusión". Si hay "Parte 1", "Parte 2"…, una viñeta por parte.',
    '- Sin claves ni abreviaturas (ART., CVE, PROD., c/u). Precios por pieza, en pesos.',
    '- Máximo 4 líneas; el resto está en las tarjetas de abajo.',
  ].join('\n');
}

const texto = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const numero = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(texto(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};
const contiene = (campo: string, consulta: string) => sinAcentos(campo).includes(sinAcentos(consulta));

/** Sigla de la región por sigla, nombre, estado o unidad operativa; null si no se reconoce. */
function sigla(consulta: string): string | null {
  const q = sinAcentos(consulta);
  if (!q) return null;
  return SIGLAS.find((s) => sinAcentos(s) === q || sinAcentos(REGIONES[s].nombre) === q)
    ?? SIGLAS.find((s) => [REGIONES[s].nombre, ...REGIONES[s].estados, ...REGIONES[s].unidades].some((l) => sinAcentos(l).includes(q)))
    ?? null;
}

function vigencia(a: Articulo) {
  const d = diasVigencia(a);
  if (d === null) return 'sin fecha de vigencia';
  return d < 0 ? `vencido desde ${fechaCorta(a.vigencia!)}` : `vigente al ${fechaCorta(a.vigencia!)}`;
}

/** Contenido de una pieza en litros o kilos («12 × 946 ML» → 0.946 litros); null si se vende por piezas. */
function medida(a: Articulo): { cantidad: number; unidad: 'litro' | 'kilo' } | null {
  const m = a.presentacion.match(/[×x]\s*(\d+(?:[.,]\d+)?)\s*(ML|LTS?|L|GRS?|G|KGS?)\b/i);
  const n = m ? Number(m[1].replace(',', '.')) : 0;
  if (!m || !n) return null;
  const u = m[2].toUpperCase();
  if (u === 'ML') return { cantidad: n / 1000, unidad: 'litro' };
  if (u.startsWith('L')) return { cantidad: n, unidad: 'litro' };
  if (u.startsWith('G')) return { cantidad: n / 1000, unidad: 'kilo' };
  return { cantidad: n, unidad: 'kilo' };
}

/** Precio por litro o por kilo: así se comparan presentaciones distintas (500 ml contra 1 litro). */
function porMedida(a: Articulo) {
  const m = medida(a);
  return m && a.costoUnit !== null ? { precio: a.costoUnit / m.cantidad, unidad: m.unidad } : null;
}

function renglon(a: Articulo) {
  const cobertura = a.alcance === 'Nacional' ? 'todo el país' : a.regiones.map((s) => REGIONES[s]?.nombre ?? s).join(', ') || 'sin cobertura';
  const inventario = a.inventario === 'Oferta' ? 'en oferta' : `inventario ${a.inventario}`;
  // Datos con etiquetas, en frases: así el modelo los repite en palabras y no como una tabla
  const pm = porMedida(a);
  return `- ${a.articulo}, marca ${a.marca}, presentación ${a.presentacion}. Precio: ${dinero(a.costoUnit)} por pieza`
    + `${pm ? ` (${dinero(pm.precio)} el ${pm.unidad})` : ''}. `
    + `Proveedor: ${a.provCorto}. ${inventario}, hoja de negociación ${a.negociacion || 'sin número'}, ${vigencia(a)}. `
    + `Se surte en: ${cobertura}. (ART. ${a.artId})`;
}

function rango(arts: Articulo[]) {
  const costos = arts.map((a) => a.costoUnit).filter((c): c is number => c !== null);
  if (!costos.length) return 'sin costo registrado';
  const [min, max] = [Math.min(...costos), Math.max(...costos)];
  return min === max ? dinero(min) : `de ${dinero(min)} a ${dinero(max)}`;
}

/**
 * Cifras de precio ya calculadas (más bajo, más alto, promedio), para que el modelo no tenga que hacer cuentas:
 * un modelo pequeño se equivoca al comparar o promediar, pero repite bien un dato.
 */
function precios(arts: Articulo[]) {
  const con = arts.filter((a): a is Articulo & { costoUnit: number } => a.costoUnit !== null);
  if (!con.length) return 'Sin precio registrado.';
  const barato = con.reduce((x, y) => (y.costoUnit < x.costoUnit ? y : x));
  const caro = con.reduce((x, y) => (y.costoUnit > x.costoUnit ? y : x));
  const promedio = con.reduce((s, a) => s + a.costoUnit, 0) / con.length;
  if (con.length === 1) return `Precio: ${dinero(barato.costoUnit)} por pieza.`;
  // Si todos se miden igual (litros o kilos), también el que sale más barato por litro o kilo
  const medidos = con.map((a) => ({ a, pm: porMedida(a) }));
  const unidad = medidos[0].pm?.unidad;
  const rinde = unidad && medidos.every((m) => m.pm?.unidad === unidad)
    ? medidos.reduce((x, y) => (y.pm!.precio < x.pm!.precio ? y : x))
    : null;
  return `Precio por pieza: el más bajo ${dinero(barato.costoUnit)} (${barato.articulo}, ${barato.marca}); `
    + `el más alto ${dinero(caro.costoUnit)} (${caro.articulo}, ${caro.marca}); promedio ${dinero(promedio)}.`
    + (rinde ? ` Por ${unidad}, el más barato es ${rinde.a.articulo} (${rinde.a.marca}, ${rinde.a.presentacion}) a ${dinero(rinde.pm!.precio)} el ${unidad}.` : '');
}

const lista = (cs: { etiqueta: string; valor: number }[], n = 5) =>
  cs.slice(0, n).map((c) => `${c.etiqueta} (${c.valor})`).join(', ') + (cs.length > n ? ` y ${cs.length - n} más` : '');

/**
 * Herramientas sobre el catálogo. `catalogo()` se llama en cada consulta para usar siempre los datos más recientes;
 * `alEncontrar` recibe los artículos de cada búsqueda para mostrarlos como tarjetas bajo la respuesta.
 * `completo` es todo el catálogo cuando `catalogo` ya viene acotado (por precio o por lo excluido).
 */
export function crearHerramientas(
  catalogo: () => Articulo[], alEncontrar: (arts: Articulo[], filas?: Articulo[]) => void, completo: () => Articulo[] = catalogo,
): Herramienta[] {
  return [
    {
      type: 'function',
      function: {
        name: 'buscar_articulos',
        description: 'Busca artículos del catálogo. Devuelve clave ART., nombre, marca, presentación, proveedor, costo unitario, tipo de inventario, vigencia y cobertura.',
        parameters: {
          type: 'object',
          properties: {
            texto: { type: 'string', description: 'Palabras a buscar: nombre, marca, producto o código de barras. Ej. "aceite 900 ml"' },
            proveedor: { type: 'string', description: 'Nombre del proveedor' },
            inventario: { type: 'string', description: 'Tipo de inventario, p. ej. "PAR" u "Oferta"' },
            region: { type: 'string', description: 'Gerencia regional (sigla, nombre o estado) donde se surte' },
            precio_maximo: { type: 'number', description: 'Costo unitario máximo en pesos' },
            vence_en_dias: { type: 'number', description: 'Solo artículos cuya vigencia termina en esta cantidad de días o menos' },
            orden: { type: 'string', enum: ['relevancia', 'menor', 'mayor', 'nombre'], description: 'menor = más barato primero' },
          },
        },
      },
      execute: (args) => {
        const q = texto(args.texto);
        const prov = texto(args.proveedor);
        const inv = texto(args.inventario);
        const reg = texto(args.region);
        const sig = reg ? sigla(reg) : null;
        if (reg && !sig) return `No reconozco la región «${reg}». Regiones: ${SIGLAS.map((s) => `${s} ${REGIONES[s].nombre}`).join(', ')}.`;
        const max = numero(args.precio_maximo);
        const min = numero(args.precio_minimo);
        // 0: solo las cifras, sin la lista de artículos (cuando casi no queda memoria)
        const limite = args.limite === 0 ? 0 : numero(args.limite) ?? MAX_ARTICULOS;
        const dias = numero(args.vence_en_dias);
        const vencidos = args.vencidos === true;
        const orden = (['relevancia', 'menor', 'mayor', 'nombre'] as const).find((o) => o === texto(args.orden)) as Orden | undefined;
        const hoy = hoyISO();
        const base = catalogo().filter((a) => {
          if (prov && !contiene(`${a.provCorto} ${a.proveedor}`, prov)) return false;
          if (inv && sinAcentos(a.inventario) !== sinAcentos(inv)) return false;
          if (sig && a.alcance !== 'Nacional' && !a.regiones.includes(sig)) return false;
          if (max !== null && (a.costoUnit === null || a.costoUnit > max)) return false;
          if (min !== null && (a.costoUnit === null || a.costoUnit < min)) return false;
          if (dias !== null) {
            const d = diasVigencia(a, hoy);
            if (d === null || d < 0 || d > dias) return false;
          }
          if (vencidos) {
            const d = diasVigencia(a, hoy);
            if (d === null || d >= 0) return false;
          }
          return true;
        });
        // Si lo buscado es un producto («aceite», «frijol»), solo ese producto: si no, «aceite» por precio
        // empezaría por el atún en aceite. Se revisa en todo el catálogo: si ningún aceite pasa los filtros, la
        // respuesta es «no hay», no el atún en aceite que sí los pasa
        const ps = palabras(q);
        const delProducto = (a: Articulo) => ps.every((p) => sinAcentos(a.producto).includes(p.length > 3 ? p.replace(/e?s$/, '') : p));
        const acotado = ps.length && completo().some(delProducto) ? base.filter(delProducto) : base;
        const encontrados = filtrarArticulos(acotado, { texto: q || undefined, orden });
        // Además de un renglón por artículo, todos sus renglones (uno por hoja) para contar hojas y tipos de inventario
        const ids = new Set(encontrados.map((a) => a.artId));
        alEncontrar(encontrados, acotado.filter((a) => ids.has(a.artId)));
        if (!encontrados.length) return 'No se encontraron artículos con esos criterios.';
        const resto = encontrados.length - limite;
        return [
          `${encontrados.length} ${encontrados.length === 1 ? 'artículo encontrado' : 'artículos encontrados'}. ${precios(encontrados)}`,
          limite ? `${resto <= 0 ? 'Son' : limite === 1 ? 'El primero' : `Los primeros ${limite}`}:` : '',
          ...encontrados.slice(0, limite).map(renglon),
        ].filter(Boolean).join('\n');
      },
    },
    {
      type: 'function',
      function: {
        name: 'consultar_proveedor',
        description: 'Datos de un proveedor: clave CVE, cuántos artículos tiene, sus productos, marcas, tipos de inventario, regiones y rango de costos.',
        parameters: {
          type: 'object',
          properties: { nombre: { type: 'string', description: 'Nombre o parte del nombre del proveedor' } },
          required: ['nombre'],
        },
      },
      execute: (args) => {
        const q = texto(args.nombre);
        const arts = catalogo();
        const proveedores = contar(arts.filter((a) => contiene(`${a.provCorto} ${a.proveedor} ${a.cve}`, q)), (a) => a.cve, (a) => a.provCorto);
        if (!q || !proveedores.length) return `No encontré proveedores que coincidan con «${q}».`;
        return proveedores.slice(0, 3).map(({ clave: cve }) => {
          const g = arts.filter((a) => a.cve === cve);
          alEncontrar(filtrarArticulos(g, {}));
          const nal = g.some((a) => a.alcance === 'Nacional');
          return [
            `Proveedor ${g[0].provCorto} (CVE ${cve}, razón social: ${g[0].proveedor})`,
            `Artículos: ${nArt(g)}. Costo unitario ${rango(g)}.`,
            `Productos: ${lista(contar(g, (a) => a.producto))}.`,
            `Marcas: ${lista(contar(g, (a) => a.marca))}.`,
            `Tipo de inventario: ${lista(contar(g, (a) => a.inventario))}.`,
            `Cobertura: ${nal ? 'nacional' : lista(contar(g, (a) => a.regiones), 12)}.`,
          ].join('\n');
        }).join('\n\n') + (proveedores.length > 3 ? `\nTambién coinciden: ${proveedores.slice(3, 8).map((p) => p.etiqueta).join(', ')}.` : '');
      },
    },
    {
      type: 'function',
      function: {
        name: 'consultar_producto',
        description: 'Datos de un producto (categoría como "Aceite vegetal comestible" o "Frijoles enlatados"): artículos, proveedores, marcas y rango de costos.',
        parameters: {
          type: 'object',
          properties: { nombre: { type: 'string', description: 'Nombre del producto o clave PROD.' } },
          required: ['nombre'],
        },
      },
      execute: (args) => {
        const q = texto(args.nombre);
        const arts = catalogo();
        const productos = contar(arts.filter((a) => contiene(`${a.producto} ${a.prod}`, q)), (a) => a.prod, (a) => a.producto);
        if (!q || !productos.length) return `No encontré productos que coincidan con «${q}». Prueba con buscar_articulos.`;
        return productos.slice(0, 3).map(({ clave: prod }) => {
          const g = arts.filter((a) => a.prod === prod);
          alEncontrar(filtrarArticulos(g, { orden: 'menor' }));
          return [
            `Producto ${g[0].producto} (PROD. ${prod})`,
            `Artículos: ${nArt(g)}. Costo unitario ${rango(g)}.`,
            `Proveedores: ${lista(contar(g, (a) => a.cve, (a) => a.provCorto))}.`,
            `Marcas: ${lista(contar(g, (a) => a.marca))}.`,
            `Tipo de inventario: ${lista(contar(g, (a) => a.inventario))}.`,
          ].join('\n');
        }).join('\n\n') + (productos.length > 3 ? `\nTambién coinciden: ${productos.slice(3, 8).map((p) => p.etiqueta).join(', ')}.` : '');
      },
    },
    {
      type: 'function',
      function: {
        name: 'resumen_catalogo',
        description: 'Cifras generales del catálogo: total de artículos, proveedores, productos, marcas, tipos de inventario y vigencias.',
        parameters: { type: 'object', properties: {} },
      },
      execute: () => {
        const arts = catalogo();
        const hoy = hoyISO();
        const dias = arts.map((a) => diasVigencia(a, hoy));
        const vencidos = nArt(arts.filter((_, i) => dias[i] !== null && dias[i]! < 0));
        const pronto = nArt(arts.filter((_, i) => dias[i] !== null && dias[i]! >= 0 && dias[i]! <= 30));
        return [
          `Artículos: ${nArt(arts)}. Proveedores: ${new Set(arts.map((a) => a.cve)).size}. Productos: ${new Set(arts.map((a) => a.prod)).size}. Marcas: ${new Set(arts.map((a) => a.marca)).size}.`,
          `Hojas de negociación: ${new Set(arts.map((a) => a.negociacion).filter(Boolean)).size}. Gerencias regionales: ${SIGLAS.length}.`,
          `Por tipo de inventario: ${lista(contar(arts, (a) => a.inventario), 8)}.`,
          `Productos con más artículos: ${lista(contar(arts, (a) => a.producto))}.`,
          `Vigencia vencida: ${vencidos}. Vencen en 30 días o menos: ${pronto}.`,
        ].join('\n');
      },
    },
  ];
}

// ──────────────────────────────────────────────────────────────
// Búsqueda previa: la app entiende la pregunta y consulta el catálogo; el modelo solo redacta con esos datos
// ──────────────────────────────────────────────────────────────

/** Palabras que no dicen qué buscar (se quitan antes de buscar artículos). */
const VACIAS = new Set(`
  a al algo algun alguna algunas algunos ante cada como con cual cuales cualquier cuando de del desde donde dos e el
  ella ellos en entre es esta estan este esto estos fue ha hay la las le les lo los mas me mi mis muy ni no nos o otra
  otro para pero poco por que quien se segun ser si sin sobre solo son su sus tal tambien te tiene tienen todo todos
  tu tus un una unas uno unos y ya yo usted ustedes nosotros
  dame dime di muestra muestrame mostrar ensena ensename quiero queria quisiera saber conocer busca buscar buscame
  encuentra necesito puedes podrias favor gracias hola oye ver lista listado cuales
  articulo articulos producto productos catalogo precio precios costo costos cuesta cuestan cuanto cuanta cuantos
  cuantas vale valen tenemos tengo hay existe existen vende venden vendemos maneja manejan surte surten ofrece ofrecen
  barato barata baratos baratas economico economica economicos economicas caro cara caros caras mejor peor
  menor mayor mas menos alto alta bajo baja
  oferta ofertas promocion promociones inventario par tipo tipos
  vence vencen vencer vencido vencidos vencida vencidas vencio vencieron vigencia vigente vigentes caduca caducan
  caducado caducados pronto proximo proximos proximas dias dia mes semana hoy
  hoja hojas negociacion negociaciones acuerdo acuerdos
  region regiones gerencia gerencias zona estado estados unidad unidades
  proveedor proveedores marca marcas empresa empresas
  dato datos interesante interesantes resumen total totales general cifras numero numeros estadistica estadisticas
  importante importantes principal principales mejores popular populares destacado destacados top primeros primeras
  ultimos ultimas nuevo nuevos tres cinco diez algunos varios ejemplo ejemplos opciones info informacion detalle
  detalles favor porfa porfavor sus
  debajo abajo arriba encima hasta maximo maxima minimo minima pesos peso inferior inferiores superior superiores
  compara comparar comparame comparacion comparativa diferencia diferencias versus vs contra conviene convenga
  respecto promedio promedios rango cual cuales excepto salvo quitando exceptuando sea sean distinto distinta
  distintos distintas diferente diferentes otro otra cuenta contar esten estan esta
  ese esa esos esas eso quienes mismo misma mismos mismas aquel aquella aquellos aquellas ellas
  tienes tiene tenga tengan tendras tendran porque puedo puede pueden podemos sirve sirven servir usar uso ocupo ocupa
  ocupamos necesita necesitan necesitamos alguien algo cosa cosas dar comprar conseguir
  subregion subregiones operativa operativas uo pertenece pertenecen corresponde corresponden abarca abarcan
  comprende comprenden cubre cubren incluye incluyen llega llegan cobertura ahi alli alla aca aqui
`.split(/\s+/).filter(Boolean));

/**
 * Formas de pedir las cosas, con cualquier terminación («decirme», «mostrarme», «ayúdame», «recomiéndanos», «me
 * gustaría»): tampoco dicen qué buscar. Si la palabra existe en el catálogo sí se busca (ver entenderParte).
 */
const CORTESIA = new RegExp(`^(${[
  'pod(r|em|am)[a-z]*', 'pud(ier|es)[a-z]*', 'puede[ns]?', 'quier[a-z]*', 'quer[ei][a-z]*', 'quis[a-z]*', 'gusta(ria[ns]?|n)?',
  'decir[a-z]*', 'di(me|nos|ga|gas|gan|game|ganme|ganos|ces|cen)', 'muestr[ae][a-z]*', 'mostrar[a-z]*', 'ensen[a-z]*',
  'busc[aoq][a-z]*', 'encontr[a-z]*', 'encuentr[a-z]*', 'consult[aoe][a-z]*', 'averigu[a-z]*', 'ayud(a|as|ar|e|es|en)(me|nos)?',
  'indi(ca|ques?|car)[a-z]*', 'recom(iend|end)[a-z]*', 'sugi?er[a-z]*', 'aconsej[a-z]*', 'expli(ca|que)[a-z]*', 'inform(ar|e|es)(me|nos)?',
  'compart(ir|e|es)(me|nos)?', 'proporcion[a-z]*', 'sab(es|en|er|ria|rias|rian)', 'dar(me|nos|le)?', 'da(nos|rias?)', 'interes(a|an|aria)',
  'necesit[a-z]*', 'ver(las?|los?|me)?', 'ay', 'disponibles?', 'encontrad[oa]s?', 'ubicad[oa]s?',
].join('|')})$`);

/**
 * Para qué sirve algo («¿qué tienes para lavar?») → los productos que sirven para eso. Cada producto va separado
 * por comas: se consulta como una parte de la pregunta. Solo si la pregunta no nombra ya un producto.
 */
const USOS: [RegExp, string][] = [
  [/\b(para |de )?(lavar|lavado|lavanderia|ropa)\b/g, ' , detergente, lavanderia, suavizantes, blanqueadores , '],
  [/\b(para |de )?(limpiar|limpieza|trapear|desinfectar|asear la casa)\b/g, ' , limpiadores liquidos, desinfectantes, trapeadores, escobas , '],
  [/\b(para |de )?(el |la |los |las |un |una )?(bebes?|recien nacidos?)\b/g, ' , panales, formula, colados, biberones , '],
  [/\b(para |de )?(los )?dientes\b/g, ' , cremas dentales, cepillos dentales , '],
  [/\b(para |de )?(los |las )?(plagas|cucarachas|ratas|ratones|moscos|mosquitos|insectos|bichos)\b/g, ' , insecticidas , '],
];

function conUsos(pregunta: string, arts: Articulo[]) {
  const q = sinAcentos(pregunta);
  if (!USOS.some(([re]) => re.test(q)) || entender(pregunta, arts).producto) return pregunta;
  return USOS.reduce((t, [re, productos]) => t.replace(re, productos), q);
}

/** Palabras del catálogo (artículos, productos, marcas y proveedores), para no buscar palabras que no son de él. */
const vocabularios = new WeakMap<Articulo[], string[]>();
function vocabulario(arts: Articulo[]) {
  let v = vocabularios.get(arts);
  if (!v) {
    v = [...new Set(arts.flatMap((a) => palabras(`${a.articulo} ${a.producto} ${a.marca} ${a.provCorto}`)))];
    vocabularios.set(arts, v);
  }
  return v;
}

/** Palabras de razones sociales que no identifican a un proveedor. */
const GENERICAS_PROVEEDOR = new Set(`
  comercial comercializadora conservas industrial industrias industria grupo alimentos alimentaria productos marcas
  representaciones distribuidora distribuidores compania corporativo corporacion internacional servicios soluciones
  activos fabrica empresas abarrotes leche para bienestar mexico mexicana mexicano nacional del los las
`.split(/\s+/).filter(Boolean));

/** ¿Aparece la palabra p (o su singular/plural) entre las de la pregunta? */
function aparece(ps: string[], p: string) {
  return ps.some((w) => w === p || w === `${p}s` || w === `${p}es` || p === `${w}s` || p === `${w}es` || (p.length >= 5 && w.startsWith(p)));
}

/** Lo que entiende la app de una pregunta: qué pide y sobre qué (el tema y los filtros). */
export type Intencion = {
  /**
   * Qué se pide: artículos (lo normal); la lista de proveedores, productos, marcas, hojas de negociación, tipos de
   * inventario, regiones o subregiones (unidades operativas); o cifras generales.
   */
  pide: 'articulos' | 'proveedores' | 'productos' | 'marcas' | 'hojas' | 'inventarios' | 'regiones' | 'subregiones' | 'resumen';
  /** Número de hoja de negociación nombrada («hoja 1099»). */
  hoja?: string;
  /** Solo lo que ya venció. */
  vencidas?: boolean;
  /** Palabras a buscar en los artículos. */
  clave: string[];
  /** Primera palabra del producto nombrado («aceite»). */
  producto?: string;
  proveedor?: { cve: string; nombre: string };
  marca?: string;
  region?: string;
  /** Estado o unidad operativa nombrada, si no se llama igual que su región («Tlaxcala» → región Puebla). */
  lugar?: string;
  inventario?: string;
  orden?: 'menor' | 'mayor';
  vence?: number;
  /** Costo unitario mínimo y máximo («menos de $30», «entre 20 y 50 pesos»). */
  precioMin?: number;
  precioMax?: number;
  /** Lo que no se quiere («galletas que no sean de Cuétara»). */
  excluir?: { marca?: string; proveedor?: { cve: string; nombre: string }; producto?: string };
  /** Pregunta con varios temas («aceites y frijoles», «compara Patrona con Cristal»): uno por parte. */
  partes?: Intencion[];
  comparar?: boolean;
  /** Temas de más que ya no se consultaron (ver MAX_PARTES). */
  omitidos?: number;
};

/** Proveedor, producto, hoja, tipo de inventario o región con cuántos artículos tiene, para las tarjetas del chat. */
export type Grupo = { clave: string; nombre: string; articulos: number; detalle?: string };

export type Consulta = {
  /** Datos del catálogo para el modelo (vacío si la pregunta no trata del catálogo). */
  datos: string;
  /**
   * La respuesta ya redactada, para las listas y cuentas que se contestan sin el modelo (ver respuestaDirecta): lo
   * importante primero, en negritas, unas pocas viñetas y qué hacer después.
   */
  respuesta?: string;
  /**
   * El porqué, calculado por la app («por litro conviene más…», «Patrona incluye también El Faro»). Va después de
   * la respuesta del modelo: así la explicación siempre es exacta, aunque el modelo redacte mal.
   */
  nota?: string;
  /** Tarjetas, según lo que se pidió. */
  articulos: Articulo[];
  proveedores: Grupo[];
  productos: Grupo[];
  hojas: Grupo[];
  inventarios: Grupo[];
  regiones: Grupo[];
};

export const tieneTema = (i: Intencion) => !!(i.clave.length || i.producto || i.proveedor || i.marca || i.hoja);
export const tieneFiltros = (i: Intencion) =>
  !!(i.region || i.inventario || i.orden || i.vence !== undefined || i.vencidas || i.precioMin !== undefined || i.precioMax !== undefined || i.excluir);

/** Claves de hoja por número sin ceros ni letras («GA01099/26» → «1099»), para reconocerlas en la pregunta. */
const clavesHoja = new WeakMap<Articulo[], Map<string, string>>();
function hojaPorNumero(arts: Articulo[]) {
  let m = clavesHoja.get(arts);
  if (!m) {
    m = new Map();
    for (const a of arts) {
      const n = a.negociacion.match(/\d+/)?.[0].replace(/^0+/, '');
      if (n && !m.has(n)) m.set(n, a.negociacion);
    }
    clavesHoja.set(arts, m);
  }
  return m;
}

/** Hoja nombrada en la pregunta: «hoja 1099», «negociación GA01099/26», «GA-1099». */
function hojaDe(q: string, arts: Articulo[]): { clave: string; texto: string } | undefined {
  const m = q.match(/\b(?:hojas?|negociacion(?:es)?)(?:\s+de\s+negociacion)?\s*(?:no\.?|num(?:ero)?\.?|#)?\s*(?:ga[-\s]?)?0*(\d{1,6})(?:\/\d{2})?\b/)
    ?? q.match(/\bga[-\s]?0*(\d{1,6})(?:\/\d{2})?\b/);
  const clave = m ? hojaPorNumero(arts).get(m[1]) : undefined;
  return clave ? { clave, texto: m![0] } : undefined;
}

/** Tipo de inventario nombrado: Oferta, PAR u otro del catálogo («leche 301», «inventario 75»). */
function inventarioDe(q: string, arts: Articulo[]): string | undefined {
  if (/\boferta|promocion/.test(q)) return 'Oferta';
  if (/\bpar\b/.test(q)) return 'PAR';
  for (const inv of new Set(arts.map((a) => a.inventario))) {
    if (inv === 'PAR' || inv === 'Oferta' || inv === 'Sin dato') continue;
    const ps = palabras(inv);
    if (ps.length > 1 && q.includes(ps.join(' '))) return inv;
    const num = ps.find((p) => /^\d+$/.test(p));
    if (num && (new RegExp(String.raw`\b${ps[0]}\b\D{0,25}\b${num}\b`).test(q)
      || new RegExp(String.raw`\b(inventario|tipo)\s+(de\s+inventario\s+)?${num}\b`).test(q))) return inv;
  }
  return undefined;
}

/** Qué lista se pide; si nombra varias, la primera que aparece («¿en qué regiones hay productos de…?» → regiones). */
const PIDE: [Exclude<Intencion['pide'], 'articulos' | 'resumen'>, RegExp][] = [
  ['proveedores', /\bproveedor(es)?\b|\bempresas?\b|\bquien(es)?\b.*\b(vende|venden|surte|surten|maneja|manejan|ofrece|ofrecen|trae|traen)\b/],
  ['marcas', /\bmarcas?\b/],
  ['productos', /\bproductos?\b|\bcategorias?\b/],
  ['hojas', /\bhojas?\b|\bnegociacion(es)?\b|\bacuerdos?\b/],
  ['subregiones', /\bsubregiones\b|\bunidades operativas\b|\bpor (subregion|unidad operativa)\b|\b(que|cuales?|cuantas|en que|a que)\s+(subregion|unidad operativa)\b/],
  ['regiones', /\bregiones\b|\bgerencias\b|\bzonas\b|\bpor (region|gerencia|zona)\b|\b(que|cuales?|cuantas|en que|a que)\s+(region|gerencia|zona)\b/],
  // (o PAR y Oferta en la misma pregunta: «¿cuántos PAR y cuántos en oferta?»)
  ['inventarios', /\btipos? de inventario|\binventarios\b|\bpor (tipo|inventario)\b|\bpar\b.*\bofertas?\b|\bofertas?\b.*\bpar\b/],
];

/** Rango de precio de la pregunta: «menos de $30», «hasta 50 pesos», «más de 100», «entre 20 y 40». */
function rangoPrecio(q: string): { precioMin?: number; precioMax?: number } {
  const n = String.raw`\$?\s*(\d+(?:[.,]\d+)?)(?![\d.,]|\s*(?:dias?|ml|g|gr|kg|l|lt|pzas?|piezas?|x)\b)`;
  const num = (s: string) => Number(s.replace(',', '.'));
  const entre = q.match(new RegExp(String.raw`\bentre\s+${n}\s+(?:y|a)\s+${n}`));
  if (entre) return { precioMin: Math.min(num(entre[1]), num(entre[2])), precioMax: Math.max(num(entre[1]), num(entre[2])) };
  const max = q.match(new RegExp(String.raw`\b(?:menos de|menor(?:es)? (?:a|de|que)|por debajo de|debajo de|abajo de|hasta|maximo|no mas de|inferior(?:es)? a)\s+${n}`));
  const min = q.match(new RegExp(String.raw`\b(?:mas de|mayor(?:es)? (?:a|de|que)|por encima de|arriba de|encima de|minimo|desde|superior(?:es)? a)\s+${n}`));
  return { precioMax: max ? num(max[1]) : undefined, precioMin: min ? num(min[1]) : undefined };
}

/** Parte de la pregunta con lo que no se quiere: «que no sean de Cuétara», «excepto Patrona». */
const EXCLUSION = /\b(?:que no sea(?:n)?(?: de)?|excepto|salvo|sin contar|quitando|exceptuando|pero no(?: de)?|no de|distint[oa]s? (?:a|de)|diferentes? (?:a|de))\s+(?:la |el |los |las )?(?:marca |proveedor |empresa )?(.+?)(?=$|[,;?.!]|\s(?:y|en|con|que|de menos|de mas|entre|hasta)\s)/;

/**
 * Entiende la pregunta sin IA: qué pide (artículos, proveedores, productos, marcas o cifras generales) y sobre qué
 * (producto, proveedor, marca, región, oferta, vigencia, orden por costo). Así un modelo pequeño no tiene que
 * decidir qué buscar: solo redacta con datos reales.
 */
export function entender(pregunta: string, arts: Articulo[]): Intencion {
  // Lo que no se quiere («que no sean de Cuétara») se entiende aparte y se quita de la pregunta
  const q = sinAcentos(pregunta);
  const ex = q.match(EXCLUSION);
  if (ex) {
    const fuera = entenderParte(ex[1], arts);
    const excluir = { marca: fuera.marca, proveedor: fuera.proveedor, producto: fuera.marca || fuera.proveedor ? undefined : fuera.producto };
    if (excluir.marca || excluir.proveedor || excluir.producto) return { ...entenderParte(q.replace(ex[0], ' '), arts), excluir };
  }
  return entenderParte(q, arts);
}

/** «Oficina Central Xalapa» → «Xalapa», como la gente le dice. */
const sinOficina = (l: string) => l.replace(/^Oficina Central /, '');

/** Otras formas de nombrar una unidad operativa. */
const ALIAS_LUGAR: Record<string, string> = { jalapa: 'Xalapa', tuxtla: 'Tuxtla Gutiérrez', edomex: 'Estado de México' };

/**
 * Región que nombra la pregunta: por su sigla, su nombre, un estado o una subregión (unidad operativa). Gana el nombre
 * más largo: «Norte Centro», no «Norte». `lugar` es el estado o la subregión, si no se llama igual que la región.
 */
function regionEn(q: string, ps: string[]): { region: string; lugar?: string; texto: string } | undefined {
  const frase = ` ${palabras(q).join(' ')} `;
  const nombres = SIGLAS.flatMap((s) => {
    const { nombre, estados, unidades } = REGIONES[s];
    const lugares = [...estados, ...unidades.map(sinOficina)];
    return [
      { region: s, texto: nombre, lugar: undefined as string | undefined },
      ...lugares.map((l) => ({ region: s, texto: l, lugar: l === nombre ? undefined : l })),
      ...Object.entries(ALIAS_LUGAR).filter(([, l]) => lugares.includes(l)).map(([texto, lugar]) => ({ region: s, texto, lugar })),
    ];
  }).map((n) => ({ ...n, texto: palabras(n.texto).join(' ') }));
  // («la región Golfo» gana a un estado que también se nombre)
  const nombrada = nombres.filter((n) => !n.lugar && new RegExp(`\\b(region|gerencia|zona) (de |del )?(la |el )?${n.texto}\\b`).test(frase));
  const largo = (xs: typeof nombres) => xs.filter((n) => n.texto && frase.includes(` ${n.texto} `)).sort((x, y) => y.texto.length - x.texto.length)[0];
  const hallada = largo(nombrada) ?? largo(nombres);
  if (hallada) return hallada;
  const s = SIGLAS.find((x) => x.length > 2 && ps.includes(sinAcentos(x)));
  return s ? { region: s, texto: sinAcentos(s) } : undefined;
}

function entenderParte(pregunta: string, arts: Articulo[]): Intencion {
  const q = sinAcentos(pregunta);
  const ps = palabras(pregunta);

  // Si dice «barato» y «caro», gana lo que aparece primero
  const iMenor = q.search(/barat|economic|menor (precio|costo)|mas bajo/);
  const iMayor = q.search(/\bcar[oa]s?\b|mayor (precio|costo)|mas alto/);
  const orden = iMenor >= 0 && (iMayor < 0 || iMenor < iMayor) ? 'menor' : iMayor >= 0 ? 'mayor' : undefined;
  const inventario = inventarioDe(q, arts);
  const vencidas = /\bvencid[oa]s?\b|\bcaducad[oa]s?\b|\bya (vencio|vencieron|caduco|caducaron)\b/.test(q) || undefined;
  const vence = !vencidas && /venc|vigencia|caduc/.test(q)
    ? Number(q.match(/(\d+)\s*dias?/)?.[1] ?? (/\bsemana\b/.test(q) ? 7 : 30))
    : undefined;
  const hoja = hojaDe(q, arts);
  const donde = regionEn(q, ps);
  const usadas = new Set<string>();
  if (hoja) palabras(hoja.texto).forEach((w) => usadas.add(w));
  if (inventario && inventario !== 'PAR' && inventario !== 'Oferta') palabras(inventario).forEach((w) => usadas.add(w));
  if (donde) for (const l of [donde.region, REGIONES[donde.region].nombre, ...REGIONES[donde.region].estados, donde.texto]) palabras(l).forEach((w) => usadas.add(w));

  // Proveedor: el que más palabras propias de su nombre comparte con la pregunta. No cuentan las que también son
  // de un producto o de una región: «aceites» es el producto, no «Aceites Grasas y Derivados»; «Sureste» es la
  // región, no «Hari Masa del Sureste»
  const comunes = [...new Set([
    ...arts.flatMap((a) => palabras(a.producto)),
    ...SIGLAS.flatMap((s) => [REGIONES[s].nombre, ...REGIONES[s].estados, ...REGIONES[s].unidades.map(sinOficina)].flatMap((l) => palabras(l))),
  ])];
  let proveedor: { cve: string; nombre: string; puntos: number } | undefined;
  for (const c of contar(arts, (a) => a.cve, (a) => a.provCorto)) {
    const propias = palabras(c.etiqueta).filter((w) => w.length >= 4 && !GENERICAS_PROVEEDOR.has(w) && !aparece(comunes, w));
    // El nombre completo gana siempre («Sales del Istmo», aunque «sales» sea un producto e «Istmo» una subregión)
    const completo = palabras(c.etiqueta);
    const puntos = completo.length > 1 && ` ${ps.join(' ')} `.includes(` ${completo.join(' ')} `) ? 100 + completo.length
      : propias.filter((w) => aparece(ps, w)).length;
    if (puntos && (!proveedor || puntos > proveedor.puntos)) proveedor = { cve: c.clave, nombre: c.etiqueta, puntos };
  }
  if (proveedor) palabras(proveedor.nombre).forEach((w) => usadas.add(w));
  // «Sales del Istmo» completo es el proveedor, no la subregión Istmo
  const esNombre = !!proveedor && !!donde && ` ${palabras(proveedor.nombre).join(' ')} `.includes(` ${donde.texto} `)
    && ps.join(' ').includes(palabras(proveedor.nombre).join(' '));
  const { region, lugar } = (!esNombre && donde) || {};

  // Marca: el nombre completo aparece en la pregunta («Nuevo León» es el estado, no la marca León)
  const sinLugar = donde ? ` ${ps.join(' ')} `.replace(` ${donde.texto} `, ' | ').trim() : ps.join(' ');
  const marca = [...new Set(arts.map((a) => a.marca))]
    .filter((m) => m.length >= 4)
    .sort((x, y) => y.length - x.length)
    .find((m) => new RegExp(`(^|\\s)${sinAcentos(m).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(sinLugar));
  if (marca) palabras(marca).forEach((w) => usadas.add(w));

  const cortesia = (w: string) => CORTESIA.test(w) && !vocabulario(arts).includes(w);
  const clave = ps.filter((w) => !VACIAS.has(w) && !cortesia(w) && !usadas.has(w) && !/^\d+([.,]\d+)?$/.test(w) && w.length > 1);
  // Producto: la primera palabra de su nombre está en la pregunta («aceites» → Aceite vegetal comestible)
  const producto = clave
    .map((w) => arts.map((a) => palabras(a.producto)[0] ?? '').find((p) => p && aparece([w], p)))
    .find(Boolean);

  const i: Intencion = {
    pide: 'articulos', clave, producto, marca, region, lugar, inventario, orden, vence, vencidas, hoja: hoja?.clave, ...rangoPrecio(q),
    proveedor: proveedor && { cve: proveedor.cve, nombre: proveedor.nombre },
  };
  // Qué pide: «¿quién vende…?» y «proveedores» → proveedores; «marcas», «productos», «hojas de negociación»,
  // «regiones», «tipos de inventario» → esa lista. «¿Cuántos productos tenemos?» o «un dato interesante», sin tema ni
  // filtros, son cifras generales. «de ese proveedor», «de esa marca», «esa hoja» señalan algo ya dicho, no piden la
  // lista; tampoco «la hoja 1099», que pide sus artículos
  const sinReferencias = q
    .replace(/\b(de |del )?(ese|este|el mismo|dicho|su|esa|esta|la misma)\s+(proveedor|empresa|marca|producto|hoja|negociacion)\b/g, '')
    .replace(hoja?.texto ?? /$^/, '');
  const pedido = PIDE.map(([p, re]) => ({ p, en: sinReferencias.search(re) })).filter((x) => x.en >= 0).sort((x, y) => x.en - y.en)[0];
  if (pedido) i.pide = pedido.p;
  // Para comparar tipos de inventario no se filtra por uno («¿cuántos PAR y cuántos en oferta?»)
  if (i.pide === 'inventarios') i.inventario = undefined;
  // («¿cuántos proveedores hay?» sí pide la lista de proveedores, con su total)
  if (i.pide === 'articulos' && !tieneTema(i) && !tieneFiltros(i) && /cuant|total|resumen|interesante|general|catalogo|estadistic|cifra/.test(q)) i.pide = 'resumen';
  return i;
}

/** Palabras que señalan que la pregunta sigue con el tema anterior («¿y el más caro?», «¿quién los vende?»). */
// «la», «los»… solo cuentan como pronombre junto a un verbo («¿quién los vende?») o en «el más barato»; como
// artículo («artículos de la región Metropolitana») no señalan nada anterior
const SEGUIMIENTO = new RegExp([
  String.raw`^\s*¿?\s*y\b`,
  String.raw`\b(ahi|alli|alla)\b`,
  String.raw`\b(ese|esa|esos|esas|este|esta|estos|estas|eso|esto|ellos|ellas|mismo|misma|mismos|mismas|otro|otros|otra|otras)\b`,
  String.raw`\b(lo|los|la|las|le|les)\s+(vende|venden|vendes|surte|surten|tiene|tienen|tienes|maneja|manejan|ofrece|ofrecen|trae|traen|hay|consigo|encuentro|compro|pido|ordena|ordenas|muestra|muestras|da|das)\b`,
  String.raw`^\s*¿?\s*(cual(es)?\s+(es|son)\s+)?(el|la|los|las|lo)\s+(mas|menos)\b`,
  // Un verbo sin sujeto al final habla de lo anterior: «Sabormex» → «¿qué vende?», «¿cuántos artículos tiene?»
  String.raw`\b(vende|tiene|maneja|ofrece|surte|trae|cuesta|cuestan)\s*\??\s*$`,
].join('|'));

/**
 * Palabras que abren una búsqueda nueva sobre todo el catálogo: «artículos de la región Metropolitana»,
 * «¿qué proveedores tenemos?», «¿cuántos proveedores hay en Chiapas?».
 */
const GENERAL = /\b(articulos?|productos?|proveedor(es)?|empresas?|marcas?|hojas|negociaciones|regiones|gerencias|inventarios|catalogo|todo|todos|todas|cualquier|general|lista|listado|tenemos|total|cuant[oa]s)\b/;

/**
 * Une la pregunta con la anterior cuando no trae tema propio: «¿Qué aceites hay?» → «¿quién los vende?» busca
 * proveedores de aceite; «¿y en oferta?» repite la búsqueda con ese filtro. También «ese proveedor» o «esa marca».
 */
export function conContexto(actual: Intencion, previa: Intencion | null, pregunta: string): Intencion {
  if (!previa) return actual;
  const q = sinAcentos(pregunta);
  const i: Intencion = { ...actual };
  if (!i.proveedor && previa.proveedor && /\b(ese|este|el mismo|dicho|del mismo)\s+(proveedor|empresa)\b|\bellos\b/.test(q)) i.proveedor = previa.proveedor;
  // «¿qué aceites hay ahí?» después de preguntar por una región
  if (!i.region && previa.region && /\b(ahi|alli|alla)\b/.test(q)) Object.assign(i, { region: previa.region, lugar: previa.lugar });
  if (!i.marca && previa.marca && /\b(esa|esta|la misma|de la misma)\s+marca\b/.test(q)) i.marca = previa.marca;
  if (!i.hoja && previa.hoja && /\b(esa|esta|la misma|de la misma)\s+(hoja|negociacion)\b/.test(q)) i.hoja = previa.hoja;
  if (!i.producto && !i.clave.length && previa.clave.length && /\b(ese|este|el mismo)\s+(producto|articulo)\b/.test(q)) {
    i.clave = previa.clave;
    i.producto = previa.producto;
  }
  // «¿Y de La Costeña?» después de «frijoles en oferta»: agrega el proveedor sin perder los frijoles ni la oferta
  if (tieneTema(i) && /^\s*¿?\s*y\b/.test(q)) {
    const nuevoTema = i.clave.length > 0;
    return {
      ...i,
      ...filtrosDe(i, previa),
      clave: nuevoTema ? i.clave : previa.clave,
      producto: nuevoTema ? i.producto : previa.producto,
      proveedor: i.proveedor ?? (nuevoTema ? undefined : previa.proveedor),
      marca: i.marca ?? (nuevoTema ? undefined : previa.marca),
    };
  }
  // Sin tema propio sigue con el anterior si lo señala («¿quién los vende?», «¿y el más caro?») o si solo agrega
  // un filtro («en oferta», «¿quiénes en Chiapas?»). Si dice «artículos», «productos» o «todo» sin señalar nada,
  // es una búsqueda nueva en todo el catálogo
  const senala = SEGUIMIENTO.test(q);
  const sigue = !tieneTema(i) && (senala || (!GENERAL.test(q) && (tieneFiltros(actual) || actual.pide !== 'articulos')))
    && (actual.pide !== 'resumen' || senala);
  if (!sigue) return i;
  const pide = actual.pide === 'resumen' ? 'articulos' : actual.pide;
  const sigueCon = (p: Intencion): Intencion => ({
    ...i, ...filtrosDe(actual, p), pide, clave: p.clave, producto: p.producto, proveedor: p.proveedor, marca: p.marca,
  });
  // Después de una pregunta con varias partes («aceites y frijoles» → «¿y en oferta?»), sigue con todas
  return previa.partes ? { ...sigueCon(previa), partes: previa.partes.map(sigueCon), comparar: previa.comparar } : sigueCon(previa);
}

/** Filtros de la pregunta nueva; los que no trae, de la anterior. */
function filtrosDe(nueva: Intencion, previa: Intencion): Partial<Intencion> {
  return {
    region: nueva.region ?? previa.region,
    lugar: nueva.region ? nueva.lugar : previa.lugar,
    inventario: nueva.inventario ?? previa.inventario,
    hoja: nueva.hoja ?? previa.hoja,
    vence: nueva.vence ?? (nueva.vencidas ? undefined : previa.vence),
    vencidas: nueva.vencidas ?? (nueva.vence !== undefined ? undefined : previa.vencidas),
    orden: nueva.orden ?? previa.orden,
    precioMin: nueva.precioMin ?? previa.precioMin,
    precioMax: nueva.precioMax ?? previa.precioMax,
    excluir: nueva.excluir ?? previa.excluir,
  };
}

/** Temas por pregunta, como mucho: más ya no caben con sus datos en la memoria del modelo. */
const MAX_PARTES = 6;

/** Palabras que separan los temas de una pregunta compuesta («aceites y frijoles», «Patrona o Cristal»). */
const SEPARADORES = new Set(['y', 'e', 'o', 'u', 'vs', 'versus', 'contra']);
const COMPARAR = /\bcompar|\bdiferencia|\bvs\b|\bversus\b|\bcontra\b|\bconviene|\b(mas|menos) (barat|car|economic)\w*\b.*\bo\b|\bo\b.*\b(mas|menos) (barat|car|economic)|\bmejor\b.*\bo\b/;

/** Nombres con «y», «o» o «con» adentro («Detergentes y Jabones Sasil»): ahí no se parte la pregunta. */
const nombresCompuestos = new WeakMap<Articulo[], string[]>();
function compuestos(arts: Articulo[]) {
  let n = nombresCompuestos.get(arts);
  if (!n) {
    n = [...new Set(arts.flatMap((a) => [a.provCorto, a.marca, a.producto]).map((x) => palabras(x).join(' ')))]
      .filter((x) => /\s(y|e|o|u|con)\s/.test(x));
    nombresCompuestos.set(arts, n);
  }
  return n;
}

/**
 * Entiende la pregunta con su contexto. Si trae varios temas («¿qué aceites hay y quién vende frijoles?»,
 * «compara los aceites Patrona y Cristal») los separa en partes y cada una se consulta por su lado; los filtros
 * de la pregunta («en oferta», «menos de $30») y el producto en común valen para todas.
 */
export function planear(original: string, previa: Intencion | null, arts: Articulo[]): Intencion {
  const pregunta = conUsos(original, arts);
  const q = sinAcentos(pregunta);
  const toda = entender(pregunta, arts);
  const comparar = COMPARAR.test(q);
  const ps = q.replace(/[,;]/g, ' , ').split(/\s+/).filter(Boolean);
  const nombres = compuestos(arts);
  const pedazos: string[][] = [[]];
  ps.forEach((w, k) => {
    const limpio = palabras(w).join(' ');
    const [antes, despues] = [palabras(ps[k - 1] ?? '').join(' '), palabras(ps[k + 1] ?? '').join(' ')];
    const separa = w === ',' || ((SEPARADORES.has(limpio) || (comparar && limpio === 'con'))
      // No dentro de un nombre ni de un rango de precio («entre 20 y 50»)
      && !nombres.some((n) => n.includes(`${antes} ${limpio} ${despues}`))
      && !(/^\d/.test(antes) && /^\d/.test(despues)));
    if (separa) pedazos.push([]);
    else pedazos[pedazos.length - 1].push(w);
  });
  const segmentos = pedazos.map((p) => p.join(' ')).filter((p) => p.trim());
  const intenciones = segmentos.map((s) => entender(s, arts));
  const conTema = intenciones.filter(tieneTema);
  const partes = conTema.slice(0, MAX_PARTES);
  // «aceites en Puebla y Oaxaca», «compara el Golfo con el Sureste»: el mismo tema en cada región
  const regiones = unicos(intenciones.filter((i) => i.region), (i) => i.region!).slice(0, MAX_PARTES);
  if (partes.length < 2 && regiones.length > 1 && !['regiones', 'subregiones'].includes(toda.pide)) {
    const base = conContexto({ ...toda, ...(partes[0] ?? { clave: [], producto: undefined }), ...filtrosDe(partes[0] ?? toda, toda), pide: toda.pide }, previa, pregunta);
    const { partes: _, ...una } = base;
    return { ...una, comparar, partes: regiones.map(({ region, lugar }): Intencion => ({ ...una, region, lugar })) };
  }
  if (partes.length < 2) return conContexto(toda, previa, pregunta);

  // Lo que pide una parte sin tema («…, ¿quién los vende?») vale para todas; si no, lo que pide una parte vale
  // también para las que le siguen («¿quién vende aceite y frijol?»)
  const pideComun = intenciones.find((i) => !tieneTema(i) && i.pide !== 'articulos' && i.pide !== 'resumen')?.pide;
  const conProducto = partes.find((p) => p.clave.length || p.producto);
  let pide: Intencion['pide'] = 'articulos';
  const unidas = partes.map((p): Intencion => {
    if (p.pide !== 'articulos' && p.pide !== 'resumen') pide = p.pide;
    // «aceites de Patrona y Cristal»: la segunda parte también es de aceites
    const comun = !p.clave.length && !p.producto && conProducto && conProducto !== p
      ? { clave: conProducto.clave.filter((w) => !p.marca || !palabras(p.marca).includes(w)), producto: conProducto.producto }
      : {};
    return { ...p, ...comun, ...filtrosDe(p, toda), pide: pideComun ?? (p.pide === 'resumen' ? 'articulos' : p.pide !== 'articulos' ? p.pide : pide) };
  });
  return { ...toda, pide: unidas[0].pide, partes: unidas, comparar, omitidos: conTema.length - partes.length || undefined };
}

/** Consulta el catálogo según lo que se entendió de la pregunta, con las mismas herramientas. */
/** De más a menos detalle: artículos por parte y si van los resúmenes del producto o proveedor. */
const DETALLE = [
  [8, true], [6, true], [5, true], [4, true], [3, true], [2, true], [3, false], [2, false], [1, false], [0, false],
] as const;

/**
 * Consulta el catálogo y arma los datos para el modelo con todo el detalle que quepa en `presupuesto`
 * (caracteres, ver presupuestoDatos): primero con 8 artículos por tema, y si no cabe, con menos. Las tarjetas
 * siempre traen todo lo encontrado.
 */
export function consultarCatalogo(i: Intencion, arts: Articulo[], presupuesto = Infinity, maxArticulos = MAX_ARTICULOS): Consulta {
  // La comparación se calcula una vez, con todos los artículos de cada lado y el mejor precio de cada uno
  const conjuntos = i.partes?.length && i.comparar
    ? i.partes.map((p) => conMejorPrecio(consultarParte({ ...p, pide: 'articulos' }, arts, 1, false).articulos, arts, p))
    : null;
  const lados = conjuntos ? comparacion(i.partes!, conjuntos) : '';
  const notaComparar = conjuntos ? notaComparacion(i.partes!, conjuntos) : undefined;
  let consulta: Consulta | null = null;
  for (const [limite, resumen] of DETALLE) {
    consulta = armar(i, arts, Math.min(limite, maxArticulos), resumen, lados);
    if (consulta.datos.length + lados.length <= presupuesto) break;
  }
  const aviso = i.omitidos
    ? `(La pregunta trae ${i.partes!.length + i.omitidos} temas; aquí están los primeros ${i.partes!.length}. Pide el resto en otra pregunta.)`
    : '';
  // Los datos solo dicen la región: sin esto, el modelo contesta que en Tlaxcala no se surte nada
  const donde = i.region && i.lugar && !sinResultados(consulta!.datos)
    ? `${i.lugar} pertenece a la región ${REGIONES[i.region].nombre}: todo lo que sigue sí se surte en ${i.lugar}.`
    : '';
  // El aviso va primero: si hubiera que recortar, se corta el final
  const datos = [aviso, donde, lados, consulta!.datos].filter(Boolean).join('\n\n');
  // Ni con lo mínimo cabe (muchos temas en un teléfono con poca memoria): se corta en un renglón completo
  return {
    ...consulta!,
    datos: datos.length > presupuesto ? recortar(datos, presupuesto) : datos,
    ...(notaComparar ? { nota: notaComparar } : {}),
  };
}

function recortar(texto: string, max: number) {
  const corte = texto.lastIndexOf('\n', max - 40);
  return `${texto.slice(0, corte > 0 ? corte : max - 40)}\n(Hay más datos en las tarjetas de abajo.)`;
}

function armar(i: Intencion, arts: Articulo[], limite: number, resumen: boolean, lados: string): Consulta {
  if (!i.partes?.length) return consultarParte(i, arts, limite, resumen);
  // (en una comparación, sin los resúmenes: contarían todo el producto, no solo ese lado)
  const resultados = i.partes.map((p) => consultarParte(p, arts, limite, resumen && !lados));
  // En una comparación, después de las cifras de cada lado, sus artículos
  const datos = resultados
    .map((r, k) => `${lados ? 'Detalle de' : `Parte ${k + 1}, sobre`} ${describir(i.partes![k]) || 'el catálogo'}:\n${r.datos || 'Sin datos.'}`)
    .join('\n\n');
  return {
    datos,
    // Las respuestas redactadas de cada parte, si todas la tienen («¿quién vende aceite y frijol?»)
    // («Toca un proveedor abajo…» solo al final, no en cada parte)
    respuesta: resultados.every((r) => r.respuesta)
      ? resultados.map((r, k) => (k < resultados.length - 1 ? r.respuesta!.replace(/\n(Toca .*|Abajo están .*)$/, '') : r.respuesta)).join('\n\n')
      : undefined,
    // Las tarjetas se intercalan para que se vean todas las partes
    articulos: unicos(intercalar(resultados.map((r) => r.articulos)), (a) => a.artId),
    proveedores: unicos(intercalar(resultados.map((r) => r.proveedores)), (g) => g.clave).slice(0, 6),
    productos: unicos(intercalar(resultados.map((r) => r.productos)), (g) => g.clave).slice(0, 6),
    hojas: unicos(intercalar(resultados.map((r) => r.hojas)), (g) => g.clave).slice(0, 6),
    inventarios: unicos(intercalar(resultados.map((r) => r.inventarios)), (g) => g.clave).slice(0, 6),
    regiones: unicos(intercalar(resultados.map((r) => r.regiones)), (g) => g.clave).slice(0, 6),
  };
}

function unicos<T>(xs: T[], clave: (x: T) => string) {
  const vistos = new Set<string>();
  return xs.filter((x) => !vistos.has(clave(x)) && vistos.add(clave(x)));
}

function intercalar<T>(listas: T[][]): T[] {
  const todo: T[] = [];
  for (let k = 0; k < Math.max(0, ...listas.map((l) => l.length)); k++) for (const l of listas) if (k < l.length) todo.push(l[k]);
  return todo;
}

/**
 * Comparación ya resuelta: cifras de cada lado y la conclusión. El modelo solo la cuenta; no tiene que comparar
 * precios, que es donde un modelo pequeño se equivoca.
 */
function comparacion(partes: Intencion[], conjuntos: Articulo[][]) {
  const lados = partes.map((p, k) => {
    const con = conjuntos[k].filter((a): a is Articulo & { costoUnit: number } => a.costoUnit !== null);
    const barato = con.length ? con.reduce((x, y) => (y.costoUnit < x.costoUnit ? y : x)) : null;
    const promedio = con.length ? con.reduce((s, a) => s + a.costoUnit, 0) / con.length : null;
    return { nombre: `«${describir({ ...p, pide: 'articulos', orden: undefined }) || 'catálogo'}»`, n: conjuntos[k].length, barato, promedio };
  });
  const renglones = lados.map((l) => !l.n
    ? `- ${l.nombre}: no hay artículos.`
    : `- ${l.nombre}: ${l.n} ${l.n === 1 ? 'artículo' : 'artículos'}; promedio ${dinero(l.promedio)} por pieza; `
      + (l.barato ? `el más barato es ${l.barato.articulo} (${l.barato.marca}, ${l.barato.presentacion}) a ${dinero(l.barato.costoUnit)}${deOferta(l.barato)}.` : 'sin precio.'));
  const conPrecio = lados.filter((l) => l.barato && l.promedio !== null);
  const conclusion: string[] = [];
  // Si los lados se miden igual (litros o kilos), se comparan por litro o kilo: es lo justo con presentaciones
  // distintas. Si no (uno por piezas, otro por kilo), por pieza y con el aviso
  const unidad = (['litro', 'kilo'] as const).find((u) => conjuntos.every((c) => c.length && c.every((a) => porMedida(a)?.unidad === u)));
  if (unidad) {
    const porLado = lados.map((l, k) => {
      const pms = conjuntos[k].map((a) => ({ a, precio: porMedida(a)!.precio }));
      return { ...l, mejor: pms.reduce((x, y) => (y.precio < x.precio ? y : x)), medio: pms.reduce((s, x) => s + x.precio, 0) / pms.length };
    });
    renglones.splice(0, renglones.length, ...porLado.map((l) =>
      `- ${l.nombre}: ${l.n} ${l.n === 1 ? 'artículo' : 'artículos'}; promedio ${dinero(l.medio)} el ${unidad}; `
      + `el que sale más barato es ${l.mejor.a.articulo} (${l.mejor.a.marca}, ${l.mejor.a.presentacion}) a ${dinero(l.mejor.precio)} el ${unidad} `
      + `(${dinero(l.mejor.a.costoUnit)} por pieza${deOferta(l.mejor.a)}).`));
    const menor = porLado.reduce((x, y) => (y.mejor.precio < x.mejor.precio ? y : x));
    const prom = porLado.reduce((x, y) => (y.medio < x.medio ? y : x));
    conclusion.push(`Comparando por ${unidad}, lo más barato es de ${menor.nombre}: ${menor.mejor.a.articulo} a ${dinero(menor.mejor.precio)} el ${unidad}${deOferta(menor.mejor.a)}.`);
    conclusion.push(`En promedio por ${unidad} es más barato ${prom.nombre} (${dinero(prom.medio)} el ${unidad}).`);
  } else if (conPrecio.length >= 2) {
    const menor = conPrecio.reduce((x, y) => (y.barato!.costoUnit < x.barato!.costoUnit ? y : x));
    const prom = conPrecio.reduce((x, y) => (y.promedio! < x.promedio! ? y : x));
    conclusion.push(`El artículo más barato de todos es de ${menor.nombre}: ${menor.barato!.articulo} a ${dinero(menor.barato!.costoUnit)}.`);
    conclusion.push(`En promedio por pieza es más barato ${prom.nombre} (${dinero(prom.promedio)}); se venden en medidas distintas, así que compara también la presentación.`);
  }
  const mas = lados.reduce((x, y) => (y.n > x.n ? y : x));
  if (lados.filter((l) => l.n === mas.n).length === 1) conclusion.push(`${mas.nombre} tiene más artículos (${mas.n}).`);
  return [
    'Comparación:', ...renglones,
    conclusion.length ? `Conclusión: ${conclusion.join(' ')}` : '',
  ].filter(Boolean).join('\n');
}

const deOferta = (a: Articulo) => (a.inventario === 'Oferta' ? ', precio de Oferta' : '');

/**
 * Un artículo puede estar en varias hojas (p. ej. PAR y Oferta) con precios distintos. Para comparar se toma su mejor
 * precio, de cualquier hoja que cumpla lo pedido (si se pidió un tipo de inventario o una región, solo de esas).
 */
function conMejorPrecio(arts: Articulo[], todos: Articulo[], i: Intencion): Articulo[] {
  if (i.inventario) return arts;
  const ids = new Set(arts.map((a) => a.artId));
  const mejor = new Map<string, Articulo>();
  for (const f of todos) {
    if (!ids.has(f.artId) || f.costoUnit === null) continue;
    if (i.region && f.alcance !== 'Nacional' && !f.regiones.includes(i.region)) continue;
    const m = mejor.get(f.artId);
    if (!m || f.costoUnit < m.costoUnit!) mejor.set(f.artId, f);
  }
  return arts.map((a) => mejor.get(a.artId) ?? a);
}

/** El porqué de una comparación: qué incluye cada lado y que se usó el mejor precio de cada artículo. */
function notaComparacion(partes: Intencion[], conjuntos: Articulo[][]): string | undefined {
  const notas: string[] = [];
  partes.forEach((p, k) => {
    // «Patrona» se entendió como el proveedor Industrial Patrona: también trae sus otras marcas (El Faro)
    if (!p.proveedor) return;
    const marcas = [...new Set(conjuntos[k].map((a) => a.marca))];
    const propias = palabras(p.proveedor.nombre);
    const otras = marcas.filter((m) => m !== p.marca && !palabras(m).some((w) => propias.includes(w)));
    if (otras.length) {
      notas.push(`💡 Del lado de **${p.marca ?? p.proveedor.nombre}** entra todo lo que vende ${p.proveedor.nombre}, `
        + `también ${otras.length === 1 ? 'la marca' : 'las marcas'} ${enumerar(otras.slice(0, 3).map((m) => `**${m}**`))}. `
        + 'Si quieres solo una marca, pregunta por ejemplo «aceites marca …».');
    }
  });
  if (conjuntos.some((c) => c.some((a) => a.inventario === 'Oferta'))) {
    notas.push('Se comparó con el mejor precio de cada artículo, sea de PAR o de Oferta.');
  }
  return notas.join('\n') || undefined;
}

function excluido(a: Articulo, ex: Intencion['excluir']) {
  if (!ex) return false;
  return a.marca === ex.marca || a.cve === ex.proveedor?.cve || (!!ex.producto && sinAcentos(a.producto).startsWith(ex.producto));
}

function consultarParte(i: Intencion, todos: Articulo[], limite: number, resumen = true): Consulta {
  // Fuera de la consulta lo excluido y lo que sale del rango de precio; y si se nombró un producto con una
  // marca o proveedor («aceites Cristal»), solo ese producto: si no, la búsqueda de la marca trae también su manteca
  // (o que lo diga su nombre: «ATUN DOLORES ENSALADA» está registrado en otro producto, pero es atún)
  const raiz = i.producto?.replace(/e?s$/, '') ?? '';
  const delProducto = (a: Articulo) => !i.producto || !(i.marca || i.proveedor)
    || palabras(a.producto)[0] === i.producto || palabras(a.articulo).some((w) => w.startsWith(raiz));
  const arts = i.excluir || i.hoja || i.precioMin !== undefined || i.precioMax !== undefined || (i.producto && (i.marca || i.proveedor))
    ? todos.filter((a) => !excluido(a, i.excluir) && delProducto(a)
      && (!i.hoja || a.negociacion === i.hoja)
      && (i.precioMin === undefined || (a.costoUnit !== null && a.costoUnit >= i.precioMin))
      && (i.precioMax === undefined || (a.costoUnit !== null && a.costoUnit <= i.precioMax)))
    : todos;
  let ultimos: Articulo[] = [];
  let ultimasFilas: Articulo[] = [];
  const [buscar, proveedorH, productoH, resumenH] = crearHerramientas(() => arts, (a, filas) => {
    ultimos = a;
    ultimasFilas = filas ?? a;
  }, () => todos);
  const vacia: Consulta = { datos: '', articulos: [], proveedores: [], productos: [], hojas: [], inventarios: [], regiones: [] };
  if (i.pide === 'resumen') return { ...vacia, datos: resumenH.execute({}), respuesta: resumenRedactado(arts) };

  const filtros = {
    inventario: i.inventario, region: i.region, orden: i.orden, vence_en_dias: i.vence, vencidos: i.vencidas,
    proveedor: i.proveedor?.nombre, limite,
  };
  const hayFiltros = arts !== todos || Object.entries(filtros).some(([k, v]) => k !== 'limite' && v !== undefined);
  const texto = [i.marca, ...i.clave].filter(Boolean).join(' ');

  // Artículos del tema; si con todas las palabras no hay nada, con cada una, y luego solo con marca y filtros
  let busqueda = '';
  let subconjunto: Articulo[] | null = null;
  let filas: Articulo[] | null = null;
  if (texto || hayFiltros) {
    const sinNada = (r: string) => r.startsWith('No se encontraron');
    busqueda = buscar.execute({ ...filtros, texto });
    for (const w of i.clave) {
      if (!sinNada(busqueda)) break;
      // Solo palabras que sí están en el catálogo: si no, «mal» (de «me siento mal») encuentra las Malvinas
      if (!aparece(vocabulario(todos), w)) continue;
      busqueda = buscar.execute({ ...filtros, texto: [i.marca, w].filter(Boolean).join(' ') });
    }
    // (solo si queda una marca o un proveedor: con solo filtros saldría todo, p. ej. todas las ofertas, y no el tema)
    if (sinNada(busqueda) && i.clave.length && (i.marca || i.proveedor)) busqueda = buscar.execute({ ...filtros, texto: i.marca ?? '' });
    subconjunto = ultimos;
    filas = ultimasFilas;
  }

  const tema = [
    texto && `«${texto}»`,
    i.proveedor && !texto && `de ${i.proveedor.nombre}`,
    i.hoja && `de la hoja ${i.hoja}`,
    i.region && (i.lugar ? `en ${i.lugar} (región ${REGIONES[i.region].nombre})` : `en la región ${REGIONES[i.region].nombre}`),
    i.inventario && `en ${i.inventario}`,
    i.vence !== undefined && `que vencen en ${i.vence} días o menos`,
    i.vencidas && 'con la vigencia vencida',
    textoPrecio(i),
    i.excluir && `sin ${nombreExcluido(i.excluir)}`,
  ].filter(Boolean).join(' ');

  if (i.pide === 'hojas' || i.pide === 'inventarios' || i.pide === 'regiones' || i.pide === 'subregiones') {
    // Por renglón, no por artículo: un artículo cuenta en cada hoja o tipo de inventario en que está
    const base = filas ?? arts;
    if (!base.length) return { ...vacia, datos: `No encontré artículos ${tema}.` };
    const n = limite >= MAX_ARTICULOS ? 12 : limite + 4;
    if (i.pide === 'hojas') return { ...vacia, ...porHoja(base, i, tema, n) };
    if (i.pide === 'inventarios') return { ...vacia, ...porInventario(base, tema) };
    if (i.pide === 'subregiones' || (i.region && !tieneTema(i))) return { ...vacia, ...porSubregion(base, i) };
    return { ...vacia, ...porRegion(base, tema) };
  }

  if (i.pide === 'proveedores' || i.pide === 'productos' || i.pide === 'marcas') {
    const base = subconjunto ?? arts;
    if (!base.length) return { ...vacia, datos: `No encontré artículos ${tema}.` };
    const deGrupo = (a: Articulo) => (i.pide === 'proveedores' ? a.cve : i.pide === 'productos' ? a.prod : a.marca);
    const grupos = i.pide === 'proveedores'
      ? contar(base, (a) => a.cve, (a) => a.provCorto)
      : i.pide === 'productos' ? contar(base, (a) => a.prod, (a) => a.producto) : contar(base, (a) => a.marca);
    // «¿Cuál es el proveedor más barato de atún?»: por su artículo más barato (o el más caro), no por cantidad
    if (i.orden) {
      const extremo = new Map(grupos.map((g) => {
        const costos = base.filter((a) => deGrupo(a) === g.clave && a.costoUnit !== null).map((a) => a.costoUnit!);
        return [g.clave, costos.length ? (i.orden === 'menor' ? Math.min(...costos) : Math.max(...costos)) : null];
      }));
      const valor = (c: string) => extremo.get(c) ?? (i.orden === 'menor' ? Infinity : -Infinity);
      grupos.sort((x, y) => (i.orden === 'menor' ? valor(x.clave) - valor(y.clave) : valor(y.clave) - valor(x.clave)));
    }
    const nombre = { proveedores: 'proveedores', productos: 'productos', marcas: 'marcas' }[i.pide];
    const filas = limite >= MAX_ARTICULOS ? 12 : limite + 4;
    const renglones = grupos.slice(0, filas).map((g) => {
      const suyos = base.filter((a) => deGrupo(a) === g.clave);
      const id = i.pide === 'proveedores' ? ` (CVE ${g.clave})` : i.pide === 'productos' ? ` (PROD. ${g.clave})` : '';
      return `- ${g.etiqueta}${id}: ${g.valor} ${g.valor === 1 ? 'artículo' : 'artículos'}, costo unitario ${rango(suyos)}`;
    });
    // Si el proveedor quedó claro («datos de La Costeña»), también su resumen completo
    const extra = resumen && i.pide === 'proveedores' && grupos.length === 1 && i.proveedor ? proveedorH.execute({ nombre: i.proveedor.nombre }) : '';
    const datos = [
      `${grupos.length} ${grupos.length === 1 ? nombre.replace(/e?s$/, '') : nombre}${tema ? ` con artículos ${tema}` : ' en el catálogo'}${i.orden ? `, ordenados del de precio ${i.orden === 'menor' ? 'más bajo al más alto' : 'más alto al más bajo'}` : ''}${grupos.length > filas ? `; estos son los primeros ${filas}` : ''}:`,
      ...renglones,
      extra,
    ].filter(Boolean).join('\n');
    const tarjetas = grupos.slice(0, 8).map((g) => ({ clave: g.clave, nombre: g.etiqueta, articulos: g.valor }));
    const uno = { proveedores: 'proveedor', productos: 'producto', marcas: 'marca' }[i.pide];
    const respuesta = [
      `**Hay ${cantidad(grupos.length, uno, nombre)}${tema ? (i.pide === 'proveedores' ? ` que venden ${sinComillas(tema)}` : ` con ${articulosDe(tema)}`) : ' en el catálogo'}.**`,
      grupos.length > 1 ? (i.orden ? `Del de precio más ${i.orden === 'menor' ? 'bajo' : 'alto'}:` : 'Los que tienen más artículos:') : '',
      ...grupos.slice(0, 3).map((g) => `• **${g.etiqueta}**: ${cantidad(g.valor, 'artículo')}, ${rango(base.filter((a) => deGrupo(a) === g.clave))}`),
      grupos.length > 3 ? `Y ${cantidad(grupos.length - 3, uno, nombre)} más.` : '',
      notaRango(base) ? `\n${notaRango(base)}` : '',
      i.pide === 'proveedores' ? 'Toca un proveedor abajo para ver sus artículos.' : i.pide === 'productos' ? 'Toca un producto abajo para ver su ficha.' : 'Abajo están sus artículos.',
    ].filter(Boolean).join('\n');
    return {
      ...vacia,
      datos,
      respuesta,
      // Si se nombró al proveedor («¿qué productos vende Cuétara?»), también su tarjeta
      proveedores: i.pide === 'proveedores' ? tarjetas : i.proveedor ? tarjetasProveedores(base, i.proveedor.cve) : [],
      productos: i.pide === 'productos' ? tarjetas : [],
      articulos: i.pide === 'marcas' ? filtrarArticulos(base, {}) : [],
    };
  }

  // Artículos: resumen del proveedor o del producto nombrado, y la búsqueda
  const partes: string[] = [];
  let tarjetas: Articulo[] = subconjunto ?? [];
  // Con filtros (oferta, región, precio…) el resumen contaría todo el producto y confundiría al modelo: basta la
  // búsqueda, que ya trae el total filtrado
  const acotada = !resumen || (!!busqueda && (arts !== todos || !!i.region || !!i.inventario || i.vence !== undefined));
  if (!acotada && i.proveedor) {
    partes.push(proveedorH.execute({ nombre: i.proveedor.nombre }));
    if (!subconjunto) tarjetas = ultimos;
  } else if (!acotada && i.producto) {
    partes.push(productoH.execute({ nombre: i.producto }));
    if (!subconjunto) tarjetas = ultimos;
  }
  // La hoja nombrada («hoja 1099»): primero sus datos generales
  const hoja = i.hoja ? hojasNegociacion(arts)[0] : undefined;
  if (hoja) partes.unshift(`Hoja de negociación ${hoja.clave}: ${renglonHoja(hoja)}`);
  if (busqueda) partes.push(busqueda);
  const vistos = new Set<string>();
  const articulos = tarjetas.filter((a) => !vistos.has(a.artId) && vistos.add(a.artId));
  // Bajo los artículos, quién los vende: el proveedor nombrado o los que más artículos tienen de lo encontrado
  // (el nombrado sale aunque la búsqueda no encuentre nada). Y la hoja, el tipo de inventario o la región nombrados
  const conFilas = filas ?? arts;
  return {
    ...vacia,
    datos: partes.join('\n\n'),
    // Una región sin tema («¿qué artículos hay en Tlaxcala?») son cientos: van las cifras exactas, sin el modelo, que
    // solo ve los primeros y dice que no hay más
    respuesta: i.region && !texto && !i.proveedor && !i.hoja && !i.orden && !i.excluir && articulos.length
      ? articulosDeRegion(i, i.region, conFilas) : undefined,
    nota: notaArticulos(articulos, conFilas, i),
    articulos,
    proveedores: tarjetasProveedores(i.proveedor ? arts : articulos, i.proveedor?.cve),
    hojas: hoja ? [tarjetaHoja(hoja)] : [],
    inventarios: i.inventario ? porInventario(conFilas.filter((a) => a.inventario === i.inventario), '').inventarios : [],
    regiones: i.region ? porRegion(conFilas, '').regiones.filter((g) => g.clave === i.region) : [],
  };
}

/** «1 proveedor», «3 proveedores». */
const cuenta = (n: number, uno: string, varios = /[aeiou]$/.test(uno) ? `${uno}s` : `${uno}es`) => `${n} ${n === 1 ? uno : varios}`;

// ──────────────────────────────────────────────────────────────
// Respuestas redactadas por la app (listas y cuentas) y el porqué de las del modelo
// ──────────────────────────────────────────────────────────────

/** «16 proveedores», «1,453 artículos»: con separador de miles. */
const cantidad = (n: number, uno: string, varios = /[aeiou]$/.test(uno) ? `${uno}s` : `${uno}es`) => `${entero(n)} ${n === 1 ? uno : varios}`;

/** «a, b y c». */
const enumerar = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);

/** El tema para una frase: «Harinas» → harinas (las comillas son para el modelo, no para la persona). */
const sinComillas = (tema: string) => tema.replace(/«([^»]+)»/g, (_, t: string) => t.toLowerCase());

/** «artículos de harinas», «artículos en la región Sureste», «artículos que vencen en 30 días o menos». */
const articulosDe = (tema: string) => `artículos ${tema.startsWith('«') ? 'de ' : ''}${sinComillas(tema)}`;

/**
 * Si los precios van de muy poco a mucho (10 veces o más) y hay presentaciones distintas, por qué: no es que uno
 * sea caro, es que se vende en bultos más grandes.
 */
function notaRango(arts: Articulo[]): string | undefined {
  const costos = arts.map((a) => a.costoUnit).filter((c): c is number => c !== null);
  if (costos.length < 2) return undefined;
  const [min, max] = [Math.min(...costos), Math.max(...costos)];
  if (max < min * 10 || new Set(arts.map((a) => a.presentacion)).size < 2) return undefined;
  return `💡 Los precios van de **${dinero(min)}** a **${dinero(max)}** por pieza porque hay presentaciones de distinto tamaño; `
    + 'para comparar, fíjate en la presentación o pregunta por el precio por kilo o por litro.';
}

/**
 * El porqué de una búsqueda de artículos: si el más barato por pieza no es el que más conviene por litro o kilo, y
 * cuántos están también en Oferta con otro precio.
 */
function notaArticulos(arts: Articulo[], filas: Articulo[], i: Intencion): string | undefined {
  const notas: string[] = [];
  const con = arts.filter((a): a is Articulo & { costoUnit: number } => a.costoUnit !== null);
  if (con.length >= 2) {
    const barato = con.reduce((x, y) => (y.costoUnit < x.costoUnit ? y : x));
    const pmBarato = porMedida(barato);
    const medidos = pmBarato ? con.map((a) => ({ a, pm: porMedida(a) })).filter((m) => m.pm?.unidad === pmBarato.unidad) : [];
    const mejor = medidos.length >= 2 ? medidos.reduce((x, y) => (y.pm!.precio < x.pm!.precio ? y : x)) : null;
    // (solo si la diferencia se nota: 5 % o más)
    if (pmBarato && mejor && mejor.a.artId !== barato.artId && mejor.pm!.precio <= pmBarato.precio * 0.95) {
      const u = pmBarato.unidad;
      notas.push(`💡 Por pieza el más barato es **${barato.articulo}** (${barato.presentacion}) a ${dinero(barato.costoUnit)}, pero por ${u} `
        + `conviene más **${mejor.a.articulo}** (${mejor.a.presentacion}): ${dinero(mejor.pm!.precio)} el ${u}, contra ${dinero(pmBarato.precio)} el ${u}. `
        + 'Las presentaciones son de distinto tamaño, por eso conviene comparar por ' + u + '.');
    }
  }
  // (si ya se pidió un tipo de inventario, no aplica)
  if (!i.inventario) {
    const ids = new Set(arts.map((a) => a.artId));
    const tipos = new Map<string, Set<string>>();
    for (const f of filas) if (ids.has(f.artId)) (tipos.get(f.artId) ?? tipos.set(f.artId, new Set()).get(f.artId)!).add(f.inventario);
    const enAmbos = [...tipos.values()].filter((t) => t.has('Oferta') && t.size > 1).length;
    if (enAmbos) notas.push(`${enAmbos === 1 ? 'Uno de estos artículos también está' : `${entero(enAmbos)} de estos artículos también están`} en **Oferta**, con otro precio.`);
  }
  return notas.join('\n') || undefined;
}

/** Respuesta con cifras exactas a «¿qué artículos hay en Tlaxcala?», con o sin oferta, vigencia o precio. */
function articulosDeRegion(i: Intencion, region: string, arts: Articulo[]): string {
  const { nombre } = REGIONES[region];
  const productos = contar(arts, (a) => a.prod, (a) => a.producto);
  const filtros = [
    i.inventario && (i.inventario === 'Oferta' ? 'en oferta' : `en ${i.inventario}`),
    i.vence !== undefined && `que vencen en ${i.vence} días o menos`,
    i.vencidas && 'con la vigencia vencida',
    textoPrecio(i),
  ].filter(Boolean).map((f) => ` ${f}`).join('');
  const total = nArt(arts);
  return [
    `**Hay ${cantidad(total, 'artículo')}${filtros} que se ${total === 1 ? 'surte' : 'surten'} en ${i.lugar ?? `la región ${nombre}`}**${i.lugar ? ` (región ${nombre})` : ''}, de ${cantidad(new Set(arts.map((a) => a.cve)).size, 'proveedor')}.`,
    productos.length > 1 ? 'Los productos con más artículos:' : '',
    ...productos.slice(0, 3).map((g) => `• **${g.etiqueta}**: ${cantidad(g.valor, 'artículo')}`),
    total > 1 ? `\nPara ver algo en especial, pregunta por el producto; por ejemplo: «¿qué aceites hay en ${i.lugar ?? nombre}?».` : '',
  ].filter(Boolean).join('\n');
}

/** Cifras generales del catálogo, redactadas. */
function resumenRedactado(arts: Articulo[]): string {
  const hoy = hoyISO();
  const dias = arts.map((a) => diasVigencia(a, hoy));
  const vencidos = nArt(arts.filter((_, k) => dias[k] !== null && dias[k]! < 0));
  const pronto = nArt(arts.filter((_, k) => dias[k] !== null && dias[k]! >= 0 && dias[k]! <= 30));
  const total = nArt(arts);
  const tipos = contar(arts, (a) => a.inventario);
  const productos = contar(arts, (a) => a.producto).slice(0, 3).map((p) => `${p.etiqueta.toLowerCase()} (${entero(p.valor)})`);
  const alertas = [vencidos && `**${cantidad(vencidos, 'artículo')} ya ${vencidos === 1 ? 'venció' : 'vencieron'}**`,
    pronto && `**${cantidad(pronto, 'artículo')} ${pronto === 1 ? 'vence' : 'vencen'} en los próximos 30 días**`].filter(Boolean) as string[];
  return [
    `**El catálogo tiene ${cantidad(total, 'artículo')}** de ${cantidad(new Set(arts.map((a) => a.cve)).size, 'proveedor')}, `
      + `en ${cantidad(new Set(arts.map((a) => a.prod)).size, 'producto')} y ${cantidad(new Set(arts.map((a) => a.marca)).size, 'marca')}.`,
    `• Por tipo de inventario: ${enumerar(tipos.map((c) => `**${c.etiqueta}** ${entero(c.valor)}`))}.`,
    `• Lo que más hay: ${enumerar(productos)}.`,
    alertas.length ? `• ⚠️ ${enumerar(alertas)}.` : '',
    tipos.reduce((s, c) => s + c.valor, 0) > total
      ? '\n💡 Un artículo puede estar en más de un tipo de inventario (por ejemplo, en PAR y en Oferta, con otro precio); por eso esas cifras suman más que el total.'
      : '',
  ].filter(Boolean).join('\n');
}

/** Cuándo vence una hoja, en palabras. */
function cuandoVence(h: Hoja) {
  const d = diasHasta(h.vigencia);
  if (d === null) return 'sin fecha de vigencia';
  if (d < 0) return `venció el ${fechaCorta(h.vigencia!)}`;
  if (d === 0) return 'vence hoy';
  return `vence el ${fechaCorta(h.vigencia!)} (en ${d} ${d === 1 ? 'día' : 'días'})`;
}

const renglonHoja = (h: Hoja) =>
  `proveedor ${h.proveedor}; ${h.articulos} ${h.articulos === 1 ? 'artículo' : 'artículos'}; inventario ${h.inventario}; `
  + `cobertura ${h.alcance === 'Nacional' ? 'nacional' : h.alcance === 'Regional' ? 'regional' : 'sin dato'}; ${cuandoVence(h)}.`;

const tarjetaHoja = (h: Hoja): Grupo => ({
  clave: h.clave, nombre: `Hoja ${h.clave} · ${h.proveedor}`, articulos: h.articulos,
  detalle: `${h.inventario} · ${h.alcance} · ${cuandoVence(h)}`,
});

/** Hojas de negociación de unos artículos: las que vencen primero si se preguntó por vigencia; si no, las más grandes. */
function porHoja(base: Articulo[], i: Intencion, tema: string, n: number): Pick<Consulta, 'datos' | 'respuesta' | 'hojas'> {
  const hojas = hojasNegociacion(base);
  const dias = (h: Hoja) => diasHasta(h.vigencia) ?? Infinity;
  hojas.sort(i.vence !== undefined || i.vencidas ? (x, y) => dias(x) - dias(y) : (x, y) => y.articulos - x.articulos);
  const porTipo = new Map<string, number>();
  for (const h of hojas) porTipo.set(h.inventario, (porTipo.get(h.inventario) ?? 0) + 1);
  const tipos = [...porTipo].map(([etiqueta, valor]) => ({ etiqueta, valor })).sort((x, y) => y.valor - x.valor);
  return {
    datos: [
      `${hojas.length} ${hojas.length === 1 ? 'hoja de negociación' : 'hojas de negociación'}${tema ? ` con artículos ${tema}` : ' en el catálogo'}`
        + `${hojas.length > n ? `; estas son las primeras ${n}` : ''}.`,
      `Hojas por tipo de inventario: ${lista(tipos, 8)}.`,
      ...hojas.slice(0, n).map((h) => `- Hoja ${h.clave}: ${renglonHoja(h)}`),
    ].join('\n'),
    respuesta: [
      `**Hay ${cantidad(hojas.length, 'hoja de negociación', 'hojas de negociación')}${tema ? ` con ${articulosDe(tema)}` : ' en el catálogo'}.**`,
      hojas.length > 1 ? (i.vence !== undefined || i.vencidas ? 'Las que vencen primero:' : 'Las que tienen más artículos:') : '',
      ...hojas.slice(0, 3).map((h) => `• **Hoja ${h.clave}** de ${h.proveedor}: ${cantidad(h.articulos, 'artículo')}, ${h.inventario}, ${cuandoVence(h)}.`),
      hojas.length > 3 ? `Y ${cantidad(hojas.length - 3, 'hoja', 'hojas')} más.` : '',
      '\n💡 Una hoja de negociación es el acuerdo con un proveedor: fija los artículos, sus precios, el tipo de inventario, dónde se surten y hasta cuándo.',
      'Toca una hoja abajo para ver sus artículos.',
    ].filter(Boolean).join('\n'),
    hojas: hojas.slice(0, 8).map(tarjetaHoja),
  };
}

/** Tipos de inventario (PAR, Oferta y los demás) con sus artículos, hojas y proveedores. */
function porInventario(base: Articulo[], tema: string): Pick<Consulta, 'datos' | 'respuesta' | 'inventarios'> {
  const tipos = contar(base, (a) => a.inventario).map((c) => {
    const suyos = base.filter((a) => a.inventario === c.clave);
    return {
      ...c, suyos,
      hojas: new Set(suyos.map((a) => a.negociacion).filter(Boolean)).size,
      proveedores: new Set(suyos.map((a) => a.cve)).size,
    };
  });
  return {
    datos: [
      `${tipos.length} ${tipos.length === 1 ? 'tipo de inventario' : 'tipos de inventario'}${tema ? ` con artículos ${tema}` : ' en el catálogo'}; `
        + `${nArt(base)} artículos en total (un artículo puede estar en más de un tipo, por eso la suma puede ser mayor):`,
      ...tipos.map((c) => `- ${c.etiqueta}: ${cuenta(c.valor, 'artículo')}, ${cuenta(c.hojas, 'hoja de negociación', 'hojas de negociación')}, `
        + `${cuenta(c.proveedores, 'proveedor')}, costo unitario ${rango(c.suyos)}.`),
    ].join('\n'),
    respuesta: [
      `**Hay ${cantidad(tipos.length, 'tipo de inventario', 'tipos de inventario')}${tema ? ` con ${articulosDe(tema)}` : ' en el catálogo'}**, `
        + `con ${cantidad(nArt(base), 'artículo')} en total.`,
      ...tipos.slice(0, 5).map((c) => `• **${c.etiqueta}**: ${cantidad(c.valor, 'artículo')} de ${cantidad(c.proveedores, 'proveedor')}, `
        + `en ${cantidad(c.hojas, 'hoja', 'hojas')}.`),
      tipos.length > 5 ? `Y ${cantidad(tipos.length - 5, 'tipo', 'tipos')} más.` : '',
      tipos.reduce((s, c) => s + c.valor, 0) > nArt(base)
        ? '\n💡 Un artículo puede estar en más de un tipo (por ejemplo, en PAR y en Oferta, con otro precio); por eso la suma es mayor que el total.'
        : '',
      'Toca un tipo abajo para ver sus artículos.',
    ].filter(Boolean).join('\n'),
    inventarios: tipos.map((c) => ({
      clave: c.clave, nombre: c.etiqueta, articulos: c.valor,
      detalle: `${cuenta(c.hojas, 'hoja')} · ${cuenta(c.proveedores, 'proveedor')}`,
    })),
  };
}

/** Gerencias regionales a las que llegan unos artículos (los de cobertura nacional llegan a todas). */
function porRegion(base: Articulo[], tema: string): Pick<Consulta, 'datos' | 'respuesta' | 'regiones'> {
  const nacionales = nArt(base.filter((a) => a.alcance === 'Nacional'));
  const regiones = SIGLAS.map((s) => {
    const suyos = base.filter((a) => a.regiones.includes(s));
    return {
      s, n: nArt(suyos), solo: nArt(suyos.filter((a) => a.alcance !== 'Nacional')), proveedores: new Set(suyos.map((a) => a.cve)).size,
    };
  }).filter((r) => r.n).sort((x, y) => y.n - x.n || x.s.localeCompare(y.s));
  if (!regiones.length) {
    const sin = `Los artículos ${tema} no tienen cobertura registrada.`;
    return { datos: sin, respuesta: sin, regiones: [] };
  }
  return {
    datos: [
      `${regiones.length} de ${SIGLAS.length} gerencias regionales reciben artículos${tema ? ` ${tema}` : ' del catálogo'}. `
        + `Son ${nArt(base)} artículos; ${nacionales} tienen cobertura nacional y llegan a todas.`,
      ...regiones.map((r) => `- ${REGIONES[r.s].nombre} (${r.s}): ${cuenta(r.n, 'artículo')} (${r.solo} solo regionales), ${cuenta(r.proveedores, 'proveedor')}.`),
    ].join('\n'),
    respuesta: [
      `**${regiones.length === SIGLAS.length ? `Las ${SIGLAS.length}` : `${regiones.length} de ${SIGLAS.length}`} gerencias regionales reciben `
        + `${tema ? articulosDe(tema) : 'artículos del catálogo'}.**`,
      regiones.length > 1 ? 'Las que reciben más:' : '',
      ...regiones.slice(0, 4).map((r) => `• **${REGIONES[r.s].nombre}**: ${cantidad(r.n, 'artículo')} de ${cantidad(r.proveedores, 'proveedor')}.`),
      nacionales
        ? `\n💡 ${nacionales === nArt(base) ? 'Todos' : `${entero(nacionales)} de los ${entero(nArt(base))}`} tienen cobertura nacional: llegan a todas las regiones.`
        : '',
      'Toca una región abajo para ver sus artículos.',
    ].filter(Boolean).join('\n'),
    regiones: regiones.slice(0, 6).map((r) => ({
      clave: r.s, nombre: `Región ${REGIONES[r.s].nombre}`, articulos: r.n,
      detalle: `${r.s} · ${cuenta(r.proveedores, 'proveedor')} · ${r.solo} regionales`,
    })),
  };
}

/**
 * Subregiones (unidades operativas) de una región o de todas, y a qué región pertenece un lugar. El catálogo registra
 * la cobertura por región, así que todas las subregiones de una región reciben lo mismo.
 */
function porSubregion(base: Articulo[], i: Intencion): Pick<Consulta, 'datos' | 'respuesta' | 'regiones'> {
  const siglas = (i.region ? [i.region] : SIGLAS).filter((s) => base.some((a) => a.regiones.includes(s)));
  const tarjetas = porRegion(base, '').regiones.filter((g) => siglas.includes(g.clave));
  const unidades = (s: string) => REGIONES[s].unidades.map(sinOficina);
  const total = siglas.reduce((n, s) => n + unidades(s).length, 0);
  const tema = [i.marca, ...i.clave].filter(Boolean).join(' ') || (i.proveedor && i.proveedor.nombre) || '';
  const cifras = (s: string) => {
    const suyos = base.filter((a) => a.regiones.includes(s));
    return `${cantidad(nArt(suyos), 'artículo')} de ${cantidad(new Set(suyos.map((a) => a.cve)).size, 'proveedor')}`;
  };
  let respuesta: string;
  if (!siglas.length) respuesta = `No encontré subregiones que reciban ${tema ? `«${tema}»` : 'esos artículos'}.`;
  else if (i.region) {
    const { nombre } = REGIONES[i.region];
    respuesta = [
      i.lugar ? `**${i.lugar} pertenece a la región ${nombre}.**` : '',
      `${i.lugar ? 'La región' : '**La región'} ${nombre} tiene ${cantidad(total, 'subregión', 'subregiones')}:${i.lugar ? '' : '**'}`,
      ...unidades(i.region).map((u) => `• ${u}`),
      `\nLa región recibe ${cifras(i.region)}${tema ? ` de «${tema}»` : ''}. La cobertura se registra por región, así que es la misma en sus subregiones.`,
    ].filter(Boolean).join('\n');
  } else {
    respuesta = [
      `**${tema ? `«${tema}» llega a` : 'Hay'} ${cantidad(total, 'subregión', 'subregiones')} (unidades operativas) ${tema ? 'de' : 'en'} ${cantidad(siglas.length, 'región', 'regiones')}:**`,
      ...siglas.map((s) => `• **${REGIONES[s].nombre}**: ${unidades(s).join(', ')}`),
    ].join('\n');
  }
  return { datos: respuesta.replace(/\*\*/g, ''), respuesta, regiones: tarjetas };
}

function textoPrecio(i: Intencion) {
  if (i.precioMin !== undefined && i.precioMax !== undefined) return `de ${dinero(i.precioMin)} a ${dinero(i.precioMax)}`;
  if (i.precioMax !== undefined) return `de ${dinero(i.precioMax)} o menos`;
  if (i.precioMin !== undefined) return `de ${dinero(i.precioMin)} o más`;
  return '';
}

const nombreExcluido = (ex: NonNullable<Intencion['excluir']>) => ex.marca ?? ex.proveedor?.nombre ?? ex.producto ?? '';

/** Tarjetas de proveedores de unos artículos: solo el indicado, o los 3 con más artículos. */
function tarjetasProveedores(arts: Articulo[], cve?: string): Grupo[] {
  const grupos = contar(arts, (a) => a.cve, (a) => a.provCorto).map((g) => ({ clave: g.clave, nombre: g.etiqueta, articulos: g.valor }));
  return cve ? grupos.filter((g) => g.clave === cve) : grupos.slice(0, 3);
}

/** Lo que se buscó en palabras («Proveedores · vinagre · región Metropolitana»); vacío si fue una pregunta general. */
export function describir(i: Intencion): string {
  if (i.partes?.length) return i.partes.map((p) => describir(p)).join(i.comparar ? '  vs  ' : '  +  ');
  if (i.pide === 'resumen') return '';
  const partes = [
    {
      proveedores: 'Proveedores', productos: 'Productos', marcas: 'Marcas', hojas: 'Hojas de negociación',
      inventarios: 'Tipos de inventario', regiones: 'Regiones', subregiones: 'Subregiones', articulos: '',
    }[i.pide],
    [...i.clave, i.marca].filter(Boolean).join(' '),
    i.proveedor && `de ${i.proveedor.nombre}`,
    i.hoja && `hoja ${i.hoja}`,
    i.region && (i.lugar ? `${i.lugar} (región ${REGIONES[i.region].nombre})` : `región ${REGIONES[i.region].nombre}`),
    i.inventario === 'Oferta' ? 'en oferta' : i.inventario && `inventario ${i.inventario}`,
    i.vence !== undefined && `vencen en ${i.vence} días o menos`,
    i.vencidas && 'vencidos',
    textoPrecio(i),
    i.excluir && `sin ${nombreExcluido(i.excluir)}`,
    i.orden && (i.orden === 'menor' ? 'más baratos primero' : 'más caros primero'),
  ].filter(Boolean);
  return partes.length ? partes.join(' · ') : '';
}

/** Mensaje para el modelo: los datos consultados y la pregunta. */
export function mensajeConDatos(pregunta: string, datos: string) {
  return datos
    ? `Datos del catálogo:\n${datos}\n\nPregunta: ${pregunta}\n\nResponde usando solo estos datos, en frases sencillas y sin copiar las claves.`
    : `Pregunta: ${pregunta}\n\n(No hay datos del catálogo para esta pregunta.)`;
}

const SIN_DATOS = 'No encontré datos del catálogo para responder eso. Pregunta por un artículo, producto, marca o proveedor; por ejemplo: «¿qué aceites hay?».';

/**
 * Red de seguridad para un modelo pequeño, que a veces responde de memoria: los precios y claves ART. de la
 * respuesta tienen que estar en los datos consultados.
 * - Si no hubo datos y aun así da cifras, la respuesta se descarta (serían inventadas).
 * - Si menciona un precio o una clave que no está en lo consultado, se muestra con una advertencia.
 */
export function revisarRespuesta(original: string, datos: string): { texto: string; aviso?: string } {
  const respuesta = pulir(original);
  // Un modelo pequeño a veces se pasa a otro idioma (Qwen, al chino) o se queda repitiendo: mejor no mostrarlo
  if (/[぀-ヿ一-鿿가-힯]/.test(respuesta) || !respuesta) {
    return { texto: respuestaSinModelo(datos) };
  }
  const cifras = respuesta.match(/\$?\s?\d[\d,]*\.\d{2}|ART\.?\s*\d+/gi) ?? [];
  if (!datos) return cifras.length || /\$\s?\d/.test(respuesta) ? { texto: SIN_DATOS } : { texto: respuesta };
  const consultado = datos.replace(/,/g, '');
  const dudosas = cifras.filter((c) => {
    const n = c.replace(/[$,\s]/g, '').replace(/^ART\.?/i, '');
    return !consultado.includes(/^\d+$/.test(n) ? `ART. ${n}` : n);
  });
  // Un precio o una cuenta que no está en los datos es inventado («12 proveedores» cuando son 99): en vez de la
  // respuesta del modelo, las cifras de la consulta tal cual
  return dudosas.length || cuentasDudosas(respuesta, datos) ? { texto: respuestaSinModelo(datos) } : { texto: respuesta };
}

const CONTABLES = 'articul|proveedor|product|marca|hoja|tipo|region|gerencia';

/** ¿Dice «N artículos», «N proveedores»… con un número que no está así en los datos? */
function cuentasDudosas(respuesta: string, datos: string) {
  const d = sinAcentos(datos).replace(/(\d),(\d)/g, '$1$2');
  const cuentas = sinAcentos(respuesta).replace(/(\d),(\d)/g, '$1$2')
    .matchAll(new RegExp(`\\b(\\d+)\\s+(?:[a-zñ]+\\s+){0,2}?(${CONTABLES})`, 'g'));
  return [...cuentas].some(([, n, raiz]) => ![
    `\\b${n}\\s+(?:[a-zñ.]+\\s+){0,2}${raiz}`, // «99 proveedores», «4 tipos de inventario»
    `${raiz}[a-z]*:\\s*${n}\\b`, // «Proveedores: 99»
    `\\(${n}\\)`, // «Galletas diversas (104)»
  ].some((re) => new RegExp(re).test(d)));
}

/** Datos de una consulta que no encontró nada («No encontré artículos «tienes lavar».»). */
function sinResultados(datos: string) {
  const lineas = datos.split('\n').map((l) => l.trim()).filter((l) => l && !l.endsWith(':'));
  return lineas.length > 0 && lineas.every((l) => /^(No encontr|No se encontraron|No reconozco|Sin datos)/.test(l));
}

const SIN_VENTAS = 'El catálogo no tiene datos de ventas, así que no puedo decir qué se vende más. Sí puedo decirte qué productos tienen más artículos, '
  + 'cuáles son los más baratos o quién los vende; por ejemplo: «¿qué productos tienen más artículos?».';
const SALUDO = '¡Hola! Puedo ayudarte con el catálogo de Abasto Rural: artículos, precios, proveedores, hojas de negociación y regiones. '
  + 'Por ejemplo: «¿qué aceites hay y cuál es el más barato?».';
const GRACIAS = '¡Con gusto! Si necesitas algo más del catálogo, pregúntame.';

/**
 * Lo que se responde al instante con los datos tal cual, sin el modelo: listas y cuentas (proveedores, productos,
 * marcas, hojas, tipos de inventario, regiones y el resumen del catálogo). Ya son la respuesta exacta; el modelo
 * solo tardaría en repetirlas y podría equivocarse al hacerlo.
 */
const DIRECTAS = new Set<Intencion['pide']>(['proveedores', 'productos', 'marcas', 'hojas', 'inventarios', 'regiones', 'subregiones', 'resumen']);

/**
 * Respuesta sin pasar por el modelo, cuando no hay nada que redactar: preguntas de ventas (el catálogo no las
 * tiene), saludos, preguntas que no son del catálogo, búsquedas sin resultados y listas o cuentas (DIRECTAS). Ahí es
 * donde un modelo pequeño inventa, y así no se espera. null si la pregunta sí va al modelo.
 */
export function respuestaDirecta(pregunta: string, consulta: Pick<Consulta, 'datos' | 'respuesta'>, i?: Intencion): string | null {
  const { datos, respuesta } = consulta;
  const q = sinAcentos(pregunta);
  if (/\b(mas|menos) (vendid|comprad|pedid|solicitad)|\bventas?\b|\bmas se vende/.test(q)) return SIN_VENTAS;
  if (!datos) {
    if (/^\W*(hola|buen[oa]s|que tal|hey|saludos)\b/.test(q)) return SALUDO;
    return /\bgracias\b/.test(q) ? GRACIAS : SIN_DATOS;
  }
  if (sinResultados(datos)) return respuestaSinModelo(datos);
  // (una comparación sí va al modelo, aunque compare proveedores: ahí redactar la conclusión ayuda)
  return i && (DIRECTAS.has(i.pide) || respuesta) && !i.comparar ? respuesta ?? respuestaSinModelo(datos) : null;
}

/**
 * Respuesta sin el modelo, cuando no pudo responder (plan C): las cifras ya calculadas de la consulta (cuántos hay,
 * el más barato, el más caro, la comparación…) tal cual. Los renglones de cada artículo se quitan: ya están en las
 * tarjetas de abajo.
 */
export function respuestaSinModelo(datos: string): string {
  if (!datos) return SIN_DATOS;
  if (sinResultados(datos)) {
    return `${pulir(datos)}\n\nPrueba con el nombre de un producto, una marca o un proveedor; por ejemplo: «detergente», «aceite» o «La Costeña».`;
  }
  const texto = pulir(datos
    .split('\n')
    .filter((l) => !/\(ART\. \d+\)\s*$/.test(l) && !/^(Son|El primero|Los primeros \d+):$/.test(l.trim()))
    .join('\n'))
    .replace(/\n{3,}/g, '\n\n');
  return texto || 'Esto es lo que encontré en el catálogo:';
}

/** Quita prefijos como «Respuesta:» y las líneas repetidas seguidas (los modelos pequeños a veces se ciclan). */
function pulir(texto: string) {
  const lineas = texto
    .replace(/^\s*(respuesta|asistente)\s*:\s*/i, '')
    // Claves internas que el modelo a veces copia: para el usuario no dicen nada (están en las tarjetas)
    .replace(/\s*\(?\b(ART|CVE|PROD)\.?\s*\d+\)?/g, '')
    .replace(/\bc\/u\b/gi, 'por pieza')
    .split('\n');
  return lineas.filter((l, i) => !l.trim() || l.trim() !== lineas[i - 1]?.trim()).join('\n').trim();
}

/** Texto para mostrar: sin el bloque de razonamiento ni marcas del modelo. */
export function limpiarRespuesta(salida: string) {
  return salida
    .replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
    .replace(/<\|[^|]*\|>/g, '')
    .trim();
}
