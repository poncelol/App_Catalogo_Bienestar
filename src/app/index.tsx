import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/components/texto';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Circle, G } from 'react-native-svg';

import { Aparecer, BarraAnimada, Desplegar, Entrada, NumeroAnimado, Sonar } from '@/components/abasto/animaciones';
import { agruparProductos } from '@/components/abasto/catalogo';
import { MapaRegiones, MapaZoomRegion, mezclar, useColoresRegion } from '@/components/abasto/mapa';
import { SelectorTema } from '@/components/abasto/selector-tema';
import { Chip, EstadoDatos, Icono, s as ui } from '@/components/abasto/ui';
import { BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import {
  REGIONES, SIGLAS, contar, diasHasta, diasVigencia, dinero, entero, fechaCorta, fechaLarga, hojasNegociacion, hoyISO, isoLocal, nArt,
  type Articulo, type Conteo, type Hoja,
} from '@/data/abasto';
import { useAbasto, type FiltrosArticulos } from '@/data/abasto-context';
import type { ArticuloNovedad, Novedades } from '@/data/novedades';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';

const DORADO = '#CFB579';

// Colores de la gráfica de tipo de inventario: guinda, oro, verde y azul de la paleta institucional, ajustados para
// distinguirse entre sí (también con daltonismo) y contra el fondo de cada tema. Los tipos que aparezcan después
// toman los de EXTRAS, siempre en el mismo orden
const INVENTARIO = {
  light: { PAR: '#9b2247', Oferta: '#a57f2c', leche: '#1f8a70', maiz: '#4a6fd0' },
  dark: { PAR: '#d0587f', Oferta: '#ac8836', leche: '#35a08a', maiz: '#6c84e0' },
};
const EXTRAS = ['#7A5C1E', '#B5547A', '#5F6B6D'];

/** Color de cada tipo de inventario. El catálogo los nombra «LECHE BIENESTAR 301» y «MAÍZ P/TODOS 75». */
function coloresInventario(tipos: Conteo[], esquema: 'light' | 'dark') {
  const c = INVENTARIO[esquema];
  let extra = 0;
  return Object.fromEntries(tipos.map(({ clave }) => [clave,
    clave === 'PAR' ? c.PAR : clave === 'Oferta' ? c.Oferta
      : /301/.test(clave) ? c.leche : /\b75\b/.test(clave) ? c.maiz : EXTRAS[extra++ % EXTRAS.length]]));
}

const distintos = <T,>(xs: T[]) => new Set(xs).size;

/**
 * Inicio: resumen ejecutivo del catálogo. Cada sección muestra lo esencial, se despliega con «Ver detalle»
 * y lleva a su pestaña para consultar todo.
 */
export default function Inicio() {
  const t = useTheme();
  const esquema = useColorScheme();
  const { datos, cargando, actualizar, novedades, setFiltrosArticulos, setRegion, pedirBusqueda } = useAbasto();

  const r = useMemo(() => {
    const arts = datos?.articulos ?? [];
    const hoy = hoyISO();
    // Un artículo puede estar en varias negociaciones con distinta vigencia: cuenta una vez, con la que vence al
    // último (hasta entonces se puede surtir)
    const dias = new Map<string, number | null>();
    for (const a of arts) {
      const d = diasVigencia(a, hoy);
      const previo = dias.get(a.artId);
      dias.set(a.artId, previo === undefined || previo === null ? d : d === null ? previo : Math.max(previo, d));
    }
    const vig = { vencidos: 0, pronto: 0, vigentes: 0, sinFecha: 0 };
    for (const d of dias.values()) vig[d === null ? 'sinFecha' : d < 0 ? 'vencidos' : d <= 30 ? 'pronto' : 'vigentes']++;
    // Para el aviso: artículos con alguna negociación (p. ej. su oferta) que termina pronto, aunque sigan en otra
    const negPronto = new Set(arts.filter((a) => { const d = diasVigencia(a, hoy); return d !== null && d >= 0 && d <= 30; })
      .map((a) => a.artId));
    // Regionales: los que no tienen cobertura nacional en ninguna negociación (así coinciden con «Cobertura regional»)
    const nacionales = new Set(arts.filter((a) => a.alcance === 'Nacional').map((a) => a.artId));
    const regional = arts.filter((a) => a.alcance === 'Regional' && !nacionales.has(a.artId));
    const inventario = contar(arts, (a) => a.inventario);
    const proveedores = contar(arts, (a) => a.cve, (a) => a.provCorto);
    const productos = agruparProductos(arts);
    const marcas = contar(arts, (a) => a.marca);

    // Hojas de negociación por tipo de inventario y cobertura: como en el tablero, PAR arriba y Oferta abajo
    const hojas = (['PAR', 'Oferta'] as const).flatMap((inv) => (['Nacional', 'Regional'] as const).map((alc) => {
      const d = arts.filter((a) => a.inventario === inv && a.alcance === alc);
      return {
        clave: `${inv}-${alc}`, inventario: inv, alcance: alc, hojas: distintos(d.map((a) => a.negociacion)),
        articulos: nArt(d), proveedores: distintos(d.map((a) => a.cve)),
        lista: [...new Set(d.map((a) => `${a.negociacion} · ${a.provCorto}`))].sort(),
      };
    }));

    // Cada proveedor cuenta una vez: con algún artículo nacional va en Nacional, aunque también tenga regionales
    const cveNacional = new Set(arts.filter((a) => a.alcance === 'Nacional').map((a) => a.cve));
    const cveRegional = new Set(arts.filter((a) => a.alcance === 'Regional' && !cveNacional.has(a.cve)).map((a) => a.cve));
    const notasProveedor = Object.fromEntries(proveedores.map(({ clave }) => {
      const suyos = arts.filter((a) => a.cve === clave);
      const tipos = contar(suyos, (a) => a.inventario).map((c) => `${c.etiqueta} ${entero(c.valor)}`).join(' · ');
      return [clave, `${tipos} · ${cveNacional.has(clave) ? 'Nacional' : 'Regional'}`];
    }));
    // Proveedores de cada gerencia regional (y así de sus unidades operativas): los que le llevan algún artículo, de
    // cobertura nacional o regional de esa gerencia. La cobertura del catálogo viene por gerencia, no por UO
    const porGerencia = Object.fromEntries(SIGLAS.map((sig) => {
      const llegan = arts.filter((a) => a.alcance === 'Nacional' || a.regiones.includes(sig));
      return [sig, { proveedores: contar(llegan, (a) => a.cve, (a) => a.provCorto), articulos: nArt(llegan) }];
    }));
    const coberturaProveedor = Object.fromEntries(proveedores.map(({ clave }) => [clave, cveNacional.has(clave) ? 'Cobertura nacional' : 'Cobertura regional']));
    const detalleInventario = Object.fromEntries(inventario.map(({ clave }) => {
      const suyos = arts.filter((a) => a.inventario === clave);
      const n = distintos(suyos.map((a) => a.negociacion));
      return [clave, `${entero(distintos(suyos.map((a) => a.cve)))} prov. · ${entero(n)} ${n === 1 ? 'hoja' : 'hojas'} neg.`];
    }));

    // Avisos por hoja de negociación: cada hoja con la fecha más lejana de sus renglones
    const conDias = hojasNegociacion(arts).map((h) => ({ ...h, dias: diasHasta(h.vigencia, hoy) }))
      .sort((x, y) => (x.dias ?? Infinity) - (y.dias ?? Infinity));
    const avisos = {
      vencidas: conDias.filter((h) => h.dias !== null && h.dias < 0),
      pronto: conDias.filter((h) => h.dias !== null && h.dias >= 0 && h.dias <= 30),
      semana: conDias.filter((h) => h.dias !== null && h.dias >= 0 && h.dias <= 7),
      porHoja: Object.fromEntries(conDias.map((h) => [h.clave, itemHoja(h)])),
    };

    return {
      avisos,
      total: nArt(arts),
      proveedores,
      productos,
      ofertas: nArt(arts.filter((a) => { const d = diasVigencia(a, hoy); return a.inventario === 'Oferta' && (d === null || d >= 0); })),
      hojas,
      detalleInventario,
      notasProveedor,
      porGerencia,
      coberturaProveedor,
      coberturaProveedores: [
        { clave: 'Nacional', proveedores: cveNacional.size, articulos: nArt(arts.filter((a) => cveNacional.has(a.cve))) },
        { clave: 'Regional', proveedores: cveRegional.size, articulos: nArt(arts.filter((a) => cveRegional.has(a.cve))) },
      ],
      marcas: marcas.length,
      // Por tipo de inventario como en el tablero: artículos distintos de cada tipo (un artículo PAR que también tiene
      // una negociación en oferta cuenta en los dos). Se muestran sin porcentajes
      inventario,
      // Cobertura: cada artículo una vez; si tiene cobertura nacional en alguna negociación, cuenta como Nacional
      alcance: contarUnico(arts, (a) => a.alcance, ['Nacional', 'Regional']),
      regiones: contar(regional, (a) => a.regiones).map((c) => ({ ...c, etiqueta: `${c.clave} · ${REGIONES[c.clave].nombre}` })),
      totalRegional: nArt(regional),
      ...vig,
      negPronto: negPronto.size,
    };
  }, [datos]);

  const verArticulos = (f: FiltrosArticulos) => {
    setFiltrosArticulos(f);
    router.navigate('/articulos');
  };
  const colorInv = coloresInventario(r.inventario, esquema);
  const unidades = Object.values(REGIONES).reduce((n, g) => n + g.unidades.length, 0);

  return (
    <View style={{ flex: 1, backgroundColor: t.background }}>
      <ScrollView
        contentContainerStyle={{ paddingBottom: BottomTabInset + Spacing.five }}
        refreshControl={<RefreshControl refreshing={cargando} onRefresh={actualizar} tintColor={t.accent} colors={[t.accent]} />}>
        <EncabezadoInstitucional />

        <View style={styles.cuerpo}>
          {/* Parece una caja de texto, pero abre el buscador de Artículos con el teclado listo */}
          <Pressable onPress={() => { pedirBusqueda(); router.navigate('/articulos'); }} accessibilityRole="search"
            style={({ pressed }) => [styles.buscar, { backgroundColor: t.backgroundElement, borderColor: t.border }, pressed && ui.presionado]}>
            <Icono nombre="buscar" color={t.muted} tam={18} />
            <Text style={[styles.buscarTexto, { color: t.muted }]}>Consultar un artículo, marca o código de barras</Text>
          </Pressable>

          <EstadoDatos />

          {datos ? (
            <>
              <PanelCifras
                cifras={[
                  { etiqueta: 'Proveedores', icono: 'proveedor', valor: r.proveedores.length, onPress: () => router.navigate('/proveedores') },
                  { etiqueta: 'Productos', icono: 'producto', valor: r.productos.length, onPress: () => router.navigate('/productos') },
                  { etiqueta: 'Artículos', icono: 'articulo', valor: r.total, onPress: () => verArticulos({}) },
                  { etiqueta: 'Ofertas', icono: 'estrella', valor: r.ofertas, onPress: () => verArticulos({ inventario: 'Oferta' }) },
                ]}
                pie={`${entero(r.marcas)} marcas registradas`}
              />

              <PanelNovedades novedades={novedades} semana={r.avisos.semana} hojas={r.avisos.porHoja}
                onArticulo={(artId) => verArticulos({ texto: artId })} onHoja={(h) => verArticulos({ negociacion: h })} />

              {r.vencidos || r.negPronto ? (
                <Aparecer orden={2} style={[styles.aviso, { backgroundColor: t.backgroundElement, borderColor: t.border, borderLeftColor: t.danger }]}>
                  <Text style={[styles.avisoEtq, { color: t.danger }]}>AVISO DE VIGENCIA</Text>
                  <Text style={[styles.avisoTexto, { color: t.text }]}>
                    {r.vencidos ? `${entero(r.vencidos)} ${r.vencidos === 1 ? 'artículo tiene' : 'artículos tienen'} la vigencia vencida` : ''}
                    {r.vencidos && r.negPronto ? ' y ' : ''}
                    {r.negPronto
                      ? `${entero(r.negPronto)} ${r.negPronto === 1 ? 'artículo tiene una negociación' : 'artículos tienen una negociación'} que vence en los próximos 30 días` +
                        (r.pronto < r.negPronto ? ' (siguen en el catálogo por otra negociación vigente)' : '')
                      : ''}.
                  </Text>
                  <Desplegable color={t.gold} texto={`${entero(r.avisos.pronto.length)} ${r.avisos.pronto.length === 1 ? 'hoja vence' : 'hojas vencen'} en 30 días o menos`}
                    items={r.avisos.pronto.map((h) => itemHoja(h))} onPress={(h) => verArticulos({ negociacion: h })} />
                  <Desplegable color={t.danger} texto={`${entero(r.avisos.vencidas.length)} ${r.avisos.vencidas.length === 1 ? 'hoja con vigencia vencida' : 'hojas con vigencia vencida'}`}
                    items={r.avisos.vencidas.map((h) => itemHoja(h))} onPress={(h) => verArticulos({ negociacion: h })} />
                </Aparecer>
              ) : null}

              <SeccionResumen
                orden={3}
                icono="articulo"
                titulo="Artículos"
                descripcion="Composición del catálogo por tipo de inventario y estado de vigencia."
                accion="Consultar el catálogo de artículos"
                onAccion={() => verArticulos({})}
                resumen={
                  <>
                    <Dona items={r.inventario} colores={colorInv} otro={t.muted} centro={r.total} />
                    <Leyenda items={r.inventario} total={r.total} colores={colorInv} otro={t.muted} sinPorcentaje detalle={r.detalleInventario}
                      onPress={(c) => verArticulos({ inventario: c.clave })} />
                  </>
                }
                detalle={
                  <Tabla filas={[
                    ['Vigentes (más de 30 días)', r.vigentes, t.ok],
                    ['Vencen en 30 días o menos', r.pronto, t.gold],
                    ['Vigencia vencida', r.vencidos, t.danger],
                    ['Sin fecha de vigencia', r.sinFecha, t.muted],
                  ]} total={r.total} titulo="Estado de vigencia" />
                }
              />

              <SeccionResumen
                orden={4}
                icono="lista"
                titulo="Hojas de negociación"
                descripcion="PAR y Oferta, por cobertura nacional y regional. Toque un recuadro para ver sus hojas."
                resumen={<HojasNegociacion grupos={r.hojas} />}
              />

              <SeccionResumen
                orden={5}
                icono="producto"
                titulo="Productos"
                descripcion={`${entero(r.productos.length)} productos agrupan los artículos del catálogo.`}
                accion={`Ver los ${entero(r.productos.length)} productos`}
                onAccion={() => router.navigate('/productos')}
                textoDetalle={`Mostrar todos (${entero(r.productos.length)})`}
                resumen={<Ranking items={r.productos.slice(0, 3).map((p) => ({ clave: p.prod, etiqueta: p.nombre, valor: p.articulos }))} total={r.total} />}
                detalle={<Ranking continuaDe={r.productos[0]?.articulos} items={r.productos.slice(3).map((p) => ({ clave: p.prod, etiqueta: p.nombre, valor: p.articulos }))} total={r.total} />}
              />

              <SeccionResumen
                orden={6}
                icono="ubicacion"
                titulo="Cobertura regional"
                descripcion={`${Object.keys(REGIONES).length} gerencias regionales y ${unidades} unidades operativas. Toque una región del mapa para consultarla.`}
                accion="Ver regiones y unidades operativas"
                onAccion={() => router.navigate('/regiones')}
                resumen={
                  <>
                    <MapaRegiones seleccion={null} onElegir={(sig) => { setRegion(sig); router.navigate('/regiones'); }} />
                    <Tabla filas={r.alcance.map((c) => [c.clave === 'Nacional' ? 'Cobertura nacional' : `Cobertura ${c.clave.toLowerCase()}`, c.valor,
                      c.clave === 'Nacional' ? t.green : c.clave === 'Regional' ? t.gold : t.muted])} total={r.total} />
                  </>
                }
                detalle={
                  <>
                    <Ranking items={r.regiones} total={r.totalRegional} titulo="Artículos regionales por gerencia" />
                    <Text style={[styles.nota, { color: t.muted }]}>
                      % de los {entero(r.totalRegional)} artículos regionales que llegan a cada gerencia. Un artículo
                      puede llegar a varias, por eso no suman 100 %.
                    </Text>
                  </>
                }
              />

              <SeccionResumen
                orden={7}
                icono="proveedor"
                titulo="Proveedores"
                descripcion={`${entero(r.proveedores.length)} proveedores con artículos vigentes.`}
                accion={`Ver los ${entero(r.proveedores.length)} proveedores`}
                onAccion={() => router.navigate('/proveedores')}
                textoDetalle={`Mostrar todos (${entero(r.proveedores.length)})`}
                resumen={
                  <>
                    <View style={styles.recuadros}>
                      {r.coberturaProveedores.map((c) => (
                        <View key={c.clave} style={[styles.recuadro, { backgroundColor: t.background, borderLeftColor: c.clave === 'Nacional' ? t.green : t.gold }]}>
                          <Text style={[styles.recuadroEtq, { color: t.textSecondary }]}>Cobertura {c.clave.toLowerCase()}</Text>
                          <NumeroAnimado valor={c.proveedores} style={[styles.recuadroValor, { color: t.text }]} />
                          <Text style={[styles.recuadroSub, { color: t.textSecondary }]}>{entero(c.articulos)} artículos</Text>
                        </View>
                      ))}
                    </View>
                    <Ranking items={r.proveedores.slice(0, 3)} total={r.total} notas={r.notasProveedor} onPress={(c) => verArticulos({ proveedor: c.clave })} />
                    <ProveedoresPorUO porGerencia={r.porGerencia} notas={r.coberturaProveedor}
                      onProveedor={(cve) => verArticulos({ proveedor: cve })} />
                  </>
                }
                detalle={<Ranking continuaDe={r.proveedores[0]?.valor} items={r.proveedores.slice(3)} total={r.total} notas={r.notasProveedor} onPress={(c) => verArticulos({ proveedor: c.clave })} />}
              />
            </>
          ) : null}

          <View style={styles.pie}>
            <View style={[styles.pieLinea, { backgroundColor: DORADO }]} />
            <Text style={[styles.pieTexto, { color: t.muted }]}>Programa de Abasto Rural 2026</Text>
            <Text style={[styles.pieTexto, { color: t.muted }]}>Alimentación para el Bienestar · Gobierno de México</Text>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

/** Hora local (13:05) de una fecha ISO. */
const hora = (iso: string) => {
  const d = new Date(iso);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function EncabezadoInstitucional() {
  const t = useTheme();
  const { datos } = useAbasto();
  return (
    <View style={{ backgroundColor: t.banner }}>
      <SafeAreaView edges={['top']} style={styles.encabezado}>
        <View style={styles.institucion}>
          <Image source={require('@/assets/images/emblema-bienestar.png')} style={styles.emblema} contentFit="contain"
            accessibilityLabel="Alimentación para el Bienestar" />
          <View style={styles.separador} />
          <Text style={styles.gobierno} numberOfLines={2}>Alimentación para el Bienestar</Text>
          <View style={{ marginLeft: 'auto' }}>
            <SelectorTema />
          </View>
        </View>
        {/* De la dirección al área, uno debajo del otro */}
        <Text style={styles.titulo}>Dirección Comercial</Text>
        <Text style={styles.dependencia}>Gerencia de Abasto de Granos y Abarrotes</Text>
        <Text style={styles.area}>Subgerencia de Abarrotes</Text>
        <Text style={styles.fecha}>
          Información al {fechaLarga(hoyISO())}{datos ? ` · ${datos.origen === 'red' ? 'OneDrive' : 'copia guardada'} · ${hora(datos.descargado)}` : ''}
        </Text>
      </SafeAreaView>
      <View style={styles.franja} />
    </View>
  );
}

/** Renglón de una lista desplegable: `clave` es lo que se abre al tocarlo; `id`, si la clave se repite. */
type Item = { id?: string; clave: string; texto: string; sub?: string };

/**
 * Proveedores por unidad operativa: se elige la gerencia regional y se ven sus UO y los proveedores que les surten,
 * los 5 con más artículos y, al desplegar, el resto en la misma lista (como en Productos). Las gerencias van de la que
 * tiene más proveedores a la que tiene menos; si empatan, primero la que recibe más artículos. La cobertura del catálogo viene por gerencia (columna COBERTURA),
 * así que todas las UO de una gerencia tienen los mismos proveedores.
 */
function ProveedoresPorUO({ porGerencia, notas, onProveedor }: {
  porGerencia: Record<string, { proveedores: Conteo[]; articulos: number }>;
  notas: Record<string, string>;
  onProveedor: (cve: string) => void;
}) {
  const t = useTheme();
  const colores = useColoresRegion();
  const orden = useMemo(() => {
    const n = (s: string) => porGerencia[s]?.proveedores.length ?? 0;
    return [...SIGLAS].sort((a, b) => n(b) - n(a) || (porGerencia[b]?.articulos ?? 0) - (porGerencia[a]?.articulos ?? 0));
  }, [porGerencia]);
  const [elegida, setElegida] = useState<string | null>(null);
  const [todos, setTodos] = useState(false);
  const sig = elegida ?? orden[0];
  const { proveedores, articulos } = porGerencia[sig] ?? { proveedores: [], articulos: 0 };
  const unidades = REGIONES[sig].unidades;
  // Tono del mapa: fuerte en la gerencia con más proveedores y ligero en la que tiene menos
  const cuantos = SIGLAS.map((s) => porGerencia[s]?.proveedores.length ?? 0);
  const mayor = Math.max(...cuantos), menor = Math.min(...cuantos);
  const nivel = mayor > menor ? (proveedores.length - menor) / (mayor - menor) : 1;
  const lugar = 1 + cuantos.filter((n) => n > proveedores.length).length;
  const empatadas = cuantos.filter((n) => n === proveedores.length).length > 1;
  const tono = (n: number) => mezclar(colores[sig], t.background, 0.3 + 0.7 * n);
  const posicion = `${empatadas ? 'Empatada en el lugar' : 'Lugar'} ${lugar} de ${SIGLAS.length} por número de proveedores`;
  const chips = orden.map((s) => (
    <Chip key={s} texto={`${s} · ${REGIONES[s].nombre}`} color={colores[s]} activo={s === sig} onPress={() => setElegida(s)} />
  ));
  return (
    <View style={styles.porUO}>
      <Text style={[styles.tablaTitulo, { color: t.muted }]}>PROVEEDORES POR UNIDAD OPERATIVA</Text>
      {/* En web, en varias filas: con mouse no se puede arrastrar una fila horizontal. En el teléfono, una fila que se desliza */}
      {Platform.OS === 'web' ? (
        <View style={[styles.porUOChips, styles.porUOChipsWeb]}>{chips}</View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.porUOChips}>{chips}</ScrollView>
      )}
      <View style={[styles.aviso, { borderColor: t.border, borderLeftColor: colores[sig], backgroundColor: t.background }]}>
        <View style={styles.porUOCuerpo}>
          <View style={styles.porUOTexto}>
            <Text style={[styles.despTexto, styles.porUOTitulo, { color: t.text }]}>
              {plural(proveedores.length, 'proveedor surte', 'proveedores surten')} a {plural(unidades.length, 'unidad operativa', 'unidades operativas')}
            </Text>
            <Text style={[styles.nota, { color: t.textSecondary }]}>UO: {unidades.join(', ')}</Text>
            <Text style={[styles.nota, { color: t.textSecondary }]}>{posicion}</Text>
            {/* Escala del tono: de la gerencia con menos proveedores a la que tiene más, con la elegida marcada */}
            <View style={styles.porUOEscala}>
              <Text style={[styles.nota, { color: t.muted }]}>{entero(menor)}</Text>
              <View style={styles.porUOTonos}>
                {[0, 0.25, 0.5, 0.75, 1].map((n) => (
                  <View key={n} style={[styles.porUOTono, { backgroundColor: tono(n) }]} />
                ))}
                <View style={[styles.porUOMarca, { left: `${nivel * 100}%`, backgroundColor: t.text, borderColor: t.background }]} />
              </View>
              <Text style={[styles.nota, { color: t.muted }]}>{entero(mayor)}</Text>
            </View>
          </View>
          <View style={[styles.porUOMapa, { borderColor: t.border, backgroundColor: t.backgroundElement }]}>
            <MapaZoomRegion sig={sig} color={tono(nivel)}
              descripcion={`Mapa de la región ${REGIONES[sig].nombre}: ${REGIONES[sig].estados.join(', ')}. ${posicion}.`} />
          </View>
        </View>
      </View>
      <Ranking items={proveedores.slice(0, 5)} total={articulos} notas={notas} onPress={(c) => onProveedor(c.clave)} />
      {proveedores.length > 5 ? (
        <>
          {/* La clave hace que la lista vuelva a entrar al cambiar de región */}
          {todos ? (
            <Desplegar key={sig}>
              <Ranking continuaDe={proveedores[0].valor} items={proveedores.slice(5)} total={articulos} notas={notas} onPress={(c) => onProveedor(c.clave)} />
            </Desplegar>
          ) : null}
          <Pressable onPress={() => setTodos(!todos)} hitSlop={8} accessibilityRole="button" accessibilityState={{ expanded: todos }}
            style={({ pressed }) => [styles.porUOTodos, { borderTopColor: t.border }, pressed && ui.presionado]}>
            <Text style={[styles.enlace, { color: t.textSecondary }]}>{todos ? 'Mostrar menos' : `Mostrar los otros ${plural(proveedores.length - 5, 'proveedor', 'proveedores')}`}</Text>
          </Pressable>
        </>
      ) : null}
      <Text style={[styles.nota, { color: t.muted }]}>
        % de los {entero(articulos)} artículos que llegan a {REGIONES[sig].nombre}. La cobertura del catálogo es por gerencia
        regional, por eso todas sus unidades operativas tienen los mismos proveedores.
      </Text>
    </View>
  );
}

const plural = (n: number, uno: string, varios: string) => `${entero(n)} ${n === 1 ? uno : varios}`;

/** Hoja de negociación como renglón de aviso: proveedor, tipo, cobertura y cuándo vence. */
function itemHoja(h: Hoja & { dias: number | null }): Item {
  const cuando = h.dias === null ? 'sin fecha de vigencia'
    : h.dias < 0 ? `venció el ${fechaCorta(h.vigencia!)}`
    : h.dias === 0 ? 'vence hoy'
    : h.dias === 1 ? 'vence mañana'
    : `vence el ${fechaCorta(h.vigencia!)} (en ${h.dias} días)`;
  return { clave: h.clave, texto: `Hoja ${h.clave} · ${h.proveedor}`, sub: `${h.inventario} · ${h.alcance} · ${plural(h.articulos, 'artículo', 'artículos')} · ${cuando}` };
}

/**
 * Novedades del Excel: qué cambió desde la versión anterior (artículos nuevos, de baja, con otro precio, hojas nuevas)
 * y las hojas que vencen esta semana. Cada cifra despliega su lista; al tocar un renglón se abre en Artículos.
 */
function PanelNovedades({ novedades: n, semana, hojas, onArticulo, onHoja }: {
  novedades: Novedades | null; semana: (Hoja & { dias: number | null })[]; hojas: Record<string, Item>;
  onArticulo: (artId: string) => void; onHoja: (hoja: string) => void;
}) {
  const t = useTheme();
  const fecha = (iso: string) => fechaLarga(isoLocal(new Date(iso)));
  const art = (x: ArticuloNovedad): Item => ({ clave: x.artId, texto: x.articulo, sub: `${x.marca} · ${x.proveedor} · hoja ${x.negociacion}` });
  const hoja = (h: string): Item => hojas[h] ?? { clave: h, texto: `Hoja ${h}` };
  return (
    <Aparecer orden={1} style={[styles.aviso, { backgroundColor: t.backgroundElement, borderColor: t.border, borderLeftColor: t.accent }]}>
      <View style={styles.avisoH}>
        {/* La campana suena una vez si hay algo que ver */}
        <Sonar activa={!!n || semana.length > 0} style={styles.campana}>
          <Icono nombre="novedad" color={t.accent} tam={15} />
        </Sonar>
        <Text style={[styles.avisoEtq, { color: t.accent }]}>NOVEDADES</Text>
      </View>
      <Text style={[styles.avisoTexto, { color: t.text }]}>
        {n
          ? `Cambios en el Excel detectados el ${fecha(n.detectado)} a las ${hora(n.detectado)}, comparado con la versión del ${fecha(n.anterior)}.`
          : 'Sin cambios registrados todavía. Cada vez que se actualice el Excel, aquí verás qué artículos son nuevos, cuáles cambiaron de precio y cuáles se dieron de baja.'}
      </Text>
      {n ? (
        <>
          <Desplegable color={t.ok} texto={plural(n.nuevos.total, 'artículo nuevo', 'artículos nuevos')}
            items={n.nuevos.lista.map(art)} total={n.nuevos.total} onPress={onArticulo} />
          <Desplegable color={t.gold} texto={plural(n.precios.total, 'artículo cambió de precio', 'artículos cambiaron de precio')}
            items={n.precios.lista.map((p) => ({
              id: `${p.negociacion}|${p.artId}`, clave: p.artId, texto: p.articulo,
              sub: `${dinero(p.antes)} → ${dinero(p.despues)} · ${p.marca} · hoja ${p.negociacion}`,
            }))} onPress={onArticulo} />
          <Desplegable color={t.danger} texto={plural(n.bajas.total, 'artículo se dio de baja', 'artículos se dieron de baja')}
            items={n.bajas.lista.map(art)} total={n.bajas.total} />
          <Desplegable color={t.accent} texto={plural(n.hojasNuevas.length, 'hoja de negociación nueva', 'hojas de negociación nuevas')}
            items={n.hojasNuevas.map(hoja)} onPress={onHoja} />
          <Desplegable color={t.muted} texto={plural(n.hojasBaja.length, 'hoja de negociación ya no aparece', 'hojas de negociación ya no aparecen')}
            items={n.hojasBaja.map((h) => ({ clave: h, texto: `Hoja ${h}` }))} />
        </>
      ) : null}
      <Desplegable color={t.danger} texto={plural(semana.length, 'hoja de negociación vence esta semana', 'hojas de negociación vencen esta semana')}
        items={semana.map(itemHoja)} onPress={onHoja} />
    </Aparecer>
  );
}

/** Cifra que, al tocarla, despliega su lista. No se muestra si la lista está vacía. */
function Desplegable({ texto, color, items, total, onPress }: {
  texto: string; color: string; items: Item[]; total?: number; onPress?: (clave: string) => void;
}) {
  const t = useTheme();
  const [abierto, setAbierto] = useState(false);
  if (!items.length) return null;
  const faltan = (total ?? items.length) - items.length;
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: abierto }} onPress={() => setAbierto(!abierto)}
        style={({ pressed }) => [styles.despH, pressed && ui.presionado]}>
        <View style={[styles.punto, { backgroundColor: color }]} />
        <Text style={[styles.despTexto, { color: t.text }]}>{texto}</Text>
        <Text style={[styles.enlace, { color: t.accent }]}>{abierto ? 'Ocultar' : 'Ver cuáles'}</Text>
      </Pressable>
      {abierto ? (
        <Desplegar style={[styles.hojas, { borderColor: t.border }]}>
          <ScrollView nestedScrollEnabled>
            {items.map((it) => (
              <Pressable key={it.id ?? it.clave} disabled={!onPress} onPress={() => onPress?.(it.clave)}
                style={({ pressed }) => [styles.despItem, { borderBottomColor: t.border }, pressed && ui.presionado]}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.despItemTexto, { color: t.text }]}>{it.texto}</Text>
                  {it.sub ? <Text style={[styles.recuadroSub, { color: t.textSecondary }]}>{it.sub}</Text> : null}
                </View>
                {onPress ? <Icono nombre="flecha" color={t.muted} tam={12} /> : null}
              </Pressable>
            ))}
            {faltan > 0 ? <Text style={[styles.hoja, { color: t.muted }]}>y {entero(faltan)} más</Text> : null}
          </ScrollView>
        </Desplegar>
      ) : null}
    </View>
  );
}

/** Cifras generales en un solo panel con divisiones. */
function PanelCifras({ cifras, pie }: {
  cifras: { etiqueta: string; icono: 'proveedor' | 'producto' | 'articulo' | 'estrella'; valor: number; onPress: () => void }[]; pie: string;
}) {
  const t = useTheme();
  return (
    <Aparecer style={[styles.panel, { backgroundColor: t.backgroundElement, borderColor: t.border }]}>
      <View style={styles.cifras}>
        {cifras.map((c, i) => (
          <Pressable key={c.etiqueta} onPress={c.onPress} accessibilityRole="button" accessibilityLabel={`${c.etiqueta}: ${c.valor}`}
            style={({ pressed }) => [styles.cifra, i > 0 && { borderLeftColor: t.border, borderLeftWidth: StyleSheet.hairlineWidth }, pressed && ui.presionado]}>
            <Icono nombre={c.icono} color={t.accent} tam={20} />
            <NumeroAnimado valor={c.valor} style={[styles.cifraValor, { color: t.text }]} numberOfLines={1} adjustsFontSizeToFit />
            <Text style={[styles.cifraEtq, { color: t.textSecondary }]} numberOfLines={1} adjustsFontSizeToFit>{c.etiqueta}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={[styles.panelPie, { color: t.muted, borderTopColor: t.border }]}>{pie}</Text>
    </Aparecer>
  );
}

type GrupoHojas = { clave: string; inventario: string; alcance: string; hojas: number; articulos: number; proveedores: number; lista: string[] };

/** Recuadros de hojas por tipo de inventario y cobertura; al tocar uno se despliegan sus hojas. */
function HojasNegociacion({ grupos }: { grupos: GrupoHojas[] }) {
  const t = useTheme();
  const [abierto, setAbierto] = useState<string | null>(null);
  const elegido = grupos.find((g) => g.clave === abierto);
  const color = (g: GrupoHojas) => (g.inventario === 'PAR' ? (g.alcance === 'Nacional' ? t.accent : t.banner) : g.alcance === 'Nacional' ? t.green : t.gold);
  return (
    <View style={{ gap: Spacing.two }}>
      <View style={styles.recuadros}>
        {grupos.map((g) => (
          <Pressable key={g.clave} onPress={() => setAbierto(abierto === g.clave ? null : g.clave)} accessibilityRole="button"
            accessibilityState={{ expanded: abierto === g.clave }}
            style={({ pressed }) => [styles.recuadro, { backgroundColor: abierto === g.clave ? t.backgroundSelected : t.background, borderLeftColor: color(g) }, pressed && ui.presionado]}>
            <Text style={[styles.recuadroEtq, { color: t.textSecondary }]}>Hojas {g.inventario} · {g.alcance}</Text>
            <NumeroAnimado valor={g.hojas} style={[styles.recuadroValor, { color: t.text }]} />
            <Text style={[styles.recuadroSub, { color: t.textSecondary }]}>{entero(g.articulos)} artículos · {entero(g.proveedores)} proveedores</Text>
          </Pressable>
        ))}
      </View>
      {elegido ? (
        // La clave hace que la lista vuelva a entrar al cambiar de recuadro
        <Desplegar key={elegido.clave} style={[styles.hojas, { borderColor: t.border }]}>
          <ScrollView nestedScrollEnabled>
            {elegido.lista.map((h) => <Text key={h} style={[styles.hoja, { color: t.text, borderBottomColor: t.border }]}>{h}</Text>)}
          </ScrollView>
        </Desplegar>
      ) : null}
    </View>
  );
}

/** Sección con resumen visible y detalle que se despliega en el mismo lugar. `orden`: turno en la entrada escalonada. */
function SeccionResumen({ orden, icono, titulo, descripcion, resumen, detalle, accion, onAccion, textoDetalle = 'Ver detalle' }: {
  orden: number;
  icono: 'articulo' | 'lista' | 'producto' | 'ubicacion' | 'proveedor';
  titulo: string;
  descripcion: string;
  resumen: ReactNode;
  detalle?: ReactNode;
  accion?: string;
  onAccion?: () => void;
  textoDetalle?: string;
}) {
  const t = useTheme();
  const [abierto, setAbierto] = useState(false);
  const alternar = () => setAbierto(!abierto);
  return (
    <Aparecer orden={orden} style={[styles.seccion, { backgroundColor: t.backgroundElement, borderColor: t.border }]}>
      <View style={styles.seccionH}>
        <View style={[styles.seccionIco, { backgroundColor: t.accentSoft }]}>
          <Icono nombre={icono} color={t.accent} tam={18} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.seccionTitulo, { color: t.text }]}>{titulo}</Text>
          <Text style={[styles.seccionDesc, { color: t.textSecondary }]}>{descripcion}</Text>
        </View>
      </View>
      <View style={[styles.regla, { backgroundColor: t.border }]} />
      <View style={styles.seccionCuerpo}>
        {resumen}
        {abierto && detalle ? <Desplegar style={{ marginTop: Spacing.three }}>{detalle}</Desplegar> : null}
      </View>
      {detalle || accion ? (
        <View style={[styles.seccionPie, { borderTopColor: t.border }]}>
          {detalle ? (
            <Pressable onPress={alternar} hitSlop={8} accessibilityState={{ expanded: abierto }} style={{ flexShrink: 1 }}>
              <Text style={[styles.enlace, { color: t.textSecondary }]}>{abierto ? 'Mostrar menos' : textoDetalle}</Text>
            </Pressable>
          ) : <View />}
          {accion ? (
            <Pressable onPress={onAccion} hitSlop={8} style={styles.ir}>
              <Text style={[styles.enlace, { color: t.accent }]} numberOfLines={1}>{accion}</Text>
              <Icono nombre="flecha" color={t.accent} tam={13} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </Aparecer>
  );
}

/**
 * Gráfica de pastel (dona) con el total al centro, como la del tablero. Cada sector es proporcional a su valor; los muy
 * chicos (p. ej. 1 artículo) se dibujan con un mínimo para que se vean.
 */
function Dona({ items, colores, otro, centro, tam = 176 }: {
  items: Conteo[]; colores: Record<string, string>; otro: string; centro: number; tam?: number;
}) {
  const t = useTheme();
  const grosor = 30;
  const radio = (tam - grosor) / 2;
  const circ = 2 * Math.PI * radio;
  const separacion = items.length > 1 ? 2 : 0;
  const minimo = 12 + separacion;
  const suma = items.reduce((n, c) => n + c.valor, 0) || 1;
  const crudos = items.map((c) => Math.max((c.valor / suma) * circ, minimo));
  const escala = circ / crudos.reduce((n, l) => n + l, 0);
  const largos = crudos.map((l) => l * escala);
  // Dónde empieza cada sector: la suma de los anteriores
  const inicios = largos.map((_, i) => largos.slice(0, i).reduce((n, l) => n + l, 0));
  return (
    <View style={[styles.dona, { width: tam, height: tam }]}>
      {/* Los sectores entran girando; el total del centro cuenta hasta su valor */}
      <Entrada efecto="girar" duracion={800}>
      <Svg width={tam} height={tam}>
        {/* Empieza arriba (las 12) y avanza en el sentido del reloj */}
        <G rotation={-90} origin={`${tam / 2}, ${tam / 2}`}>
          {items.map((c, i) => (
            <Circle key={c.clave} cx={tam / 2} cy={tam / 2} r={radio} fill="none" stroke={colores[c.clave] ?? otro}
              strokeWidth={grosor} strokeDasharray={`${Math.max(largos[i] - separacion, 0.5)} ${circ}`}
              strokeDashoffset={-inicios[i]} />
          ))}
        </G>
      </Svg>
      </Entrada>
      <View style={styles.donaCentro} pointerEvents="none">
        <NumeroAnimado valor={centro} style={[styles.donaValor, { color: t.text }]} />
        <Text style={[styles.donaEtq, { color: t.muted }]}>artículos</Text>
      </View>
    </View>
  );
}

function Leyenda({ items, total, colores, otro, onPress, sinPorcentaje = false, detalle }: {
  items: Conteo[]; total: number; colores: Record<string, string>; otro: string; onPress: (c: Conteo) => void;
  sinPorcentaje?: boolean; detalle?: Record<string, string>;
}) {
  const t = useTheme();
  return (
    <View style={styles.leyenda}>
      {items.map((c) => (
        <Pressable key={c.clave} onPress={() => onPress(c)} style={({ pressed }) => [styles.leyendaItem, pressed && ui.presionado]}>
          <View style={[styles.punto, { backgroundColor: colores[c.clave] ?? otro }]} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.leyendaNombre, { color: t.text }]}>{c.etiqueta}</Text>
            {detalle?.[c.clave] ? <Text style={[styles.recuadroSub, { color: t.textSecondary }]}>{detalle[c.clave]}</Text> : null}
          </View>
          <Text style={[styles.leyendaValor, { color: t.textSecondary }]}>
            {sinPorcentaje ? entero(c.valor) : `${entero(c.valor)} · ${porcentaje(c.valor, total)}`}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Tabla simple de concepto, cantidad y porcentaje. */
function Tabla({ filas, total, titulo }: { filas: [string, number, string][]; total: number; titulo?: string }) {
  const t = useTheme();
  return (
    <View style={{ marginTop: Spacing.two }}>
      {titulo ? <Text style={[styles.tablaTitulo, { color: t.muted }]}>{titulo.toUpperCase()}</Text> : null}
      {filas.map(([k, v, color], i) => (
        <View key={k} style={[styles.tablaFila, i > 0 && { borderTopColor: t.border, borderTopWidth: StyleSheet.hairlineWidth }]}>
          <View style={[styles.punto, { backgroundColor: color }]} />
          <Text style={[styles.tablaConcepto, { color: t.text }]}>{k}</Text>
          <Text style={[styles.tablaValor, { color: t.text }]}>{entero(v)}</Text>
          <Text style={[styles.tablaPct, { color: t.muted }]}>{porcentaje(v, total)}</Text>
        </View>
      ))}
    </View>
  );
}

/**
 * Los primeros lugares con cantidad y barra de proporción. `continuaDe`: sigue a otra lista ya mostrada, y es el valor
 * de su primer lugar; así las barras de las dos se miden igual.
 */
function Ranking({ items, total, continuaDe, titulo, onPress, notas }: {
  items: Conteo[]; total: number; continuaDe?: number; titulo?: string; onPress?: (c: Conteo) => void; notas?: Record<string, string>;
}) {
  const t = useTheme();
  const max = Math.max(...items.map((i) => i.valor), continuaDe ?? 1, 1);
  return (
    <View>
      {titulo ? <Text style={[styles.tablaTitulo, { color: t.muted }]}>{titulo.toUpperCase()}</Text> : null}
      {items.map((c, i) => (
        <Pressable key={c.clave} onPress={onPress ? () => onPress(c) : undefined} disabled={!onPress}
          style={({ pressed }) => [styles.rank, (i > 0 || continuaDe !== undefined) && { borderTopColor: t.border, borderTopWidth: StyleSheet.hairlineWidth }, pressed && ui.presionado]}>
          <View style={{ flex: 1, gap: 5 }}>
            <View style={styles.rankFila}>
              <Text style={[styles.rankNombre, { color: t.text }]} numberOfLines={1}>{c.etiqueta}</Text>
              <Text style={[styles.rankValor, { color: t.text }]}>{entero(c.valor)}</Text>
            </View>
            {notas?.[c.clave] ? <Text style={[styles.recuadroSub, { color: t.textSecondary }]}>{notas[c.clave]}</Text> : null}
            <View style={[styles.rankFondo, { backgroundColor: t.backgroundSelected }]}>
              <BarraAnimada fraccion={c.valor / max} color={t.accent} style={styles.rankBarra} retraso={Math.min(i, 10) * 50} />
            </View>
          </View>
          <Text style={[styles.tablaPct, { color: t.muted }]}>{porcentaje(c.valor, total)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * Artículos distintos por grupo, contando cada artículo una sola vez: si en sus negociaciones tiene varios valores,
 * cuenta en el primero de `prioridad` (los que no están en la lista, después, en orden alfabético).
 */
function contarUnico(arts: Articulo[], valor: (a: Articulo) => string, prioridad: string[]): Conteo[] {
  const rango = (v: string) => (prioridad.includes(v) ? prioridad.indexOf(v) : prioridad.length);
  const elegido = new Map<string, string>();
  for (const a of arts) {
    const v = valor(a);
    const previo = elegido.get(a.artId);
    if (previo === undefined || rango(v) < rango(previo) || (rango(v) === rango(previo) && v < previo)) elegido.set(a.artId, v);
  }
  const n = new Map<string, number>();
  for (const v of elegido.values()) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n].map(([clave, v]) => ({ clave, etiqueta: clave, valor: v })).sort((x, y) => y.valor - x.valor);
}

function porcentaje(v: number, total: number) {
  const p = total ? (v / total) * 100 : 0;
  return `${p > 0 && p < 1 ? '<1' : Math.round(p)}%`;
}

const styles = StyleSheet.create({
  encabezado: { paddingHorizontal: Spacing.four, paddingTop: Spacing.three, paddingBottom: Spacing.four, width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center' },
  institucion: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: Spacing.three },
  emblema: { width: 32, height: 34 },
  gobierno: { textTransform: 'none', flexShrink: 1, color: '#fff', fontSize: 20, fontWeight: '800', lineHeight: 25 },
  separador: { width: 1, alignSelf: 'stretch', backgroundColor: 'rgba(255,255,255,0.4)' },
  titulo: { textTransform: 'none', color: '#fff', fontSize: 27, fontWeight: '800', lineHeight: 32 },
  dependencia: { textTransform: 'none', color: 'rgba(255,255,255,0.92)', fontSize: 15, fontWeight: '600', marginTop: 4 },
  area: { textTransform: 'none', color: DORADO, fontSize: 13, fontWeight: '700', marginTop: 4 },
  fecha: { textTransform: 'none', color: 'rgba(255,255,255,0.7)', fontSize: 12, marginTop: Spacing.three },
  franja: { height: 4, backgroundColor: DORADO },
  cuerpo: { padding: Spacing.three, gap: Spacing.three, width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center' },
  buscar: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 13 },
  buscarTexto: { fontSize: 15, flexShrink: 1 },
  recuadros: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  recuadro: { flexBasis: '47%', flexGrow: 1, borderRadius: 8, borderLeftWidth: 4, padding: 12 },
  recuadroEtq: { fontSize: 12, fontWeight: '600' },
  recuadroValor: { fontSize: 24, fontWeight: '700', marginTop: 2 },
  recuadroSub: { fontSize: 12, lineHeight: 16 },
  hojas: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, maxHeight: 260, overflow: 'hidden' },
  hoja: { fontSize: 13, paddingHorizontal: Spacing.three, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  panel: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  cifras: { flexDirection: 'row', paddingVertical: Spacing.three },
  cifra: { flex: 1, alignItems: 'center', gap: 4, paddingHorizontal: 4 },
  cifraValor: { fontSize: 24, fontWeight: '700' },
  cifraEtq: { fontSize: 12, fontWeight: '600' },
  panelPie: { fontSize: 12, textAlign: 'center', paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth },
  seccionIco: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  aviso: { borderWidth: 1, borderLeftWidth: 4, borderRadius: 8, padding: Spacing.three, gap: 4 },
  avisoEtq: { fontSize: 11, fontWeight: '700', letterSpacing: 1.2 },
  avisoH: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  campana: { width: 15, height: 15, alignItems: 'center', justifyContent: 'center' },
  despH: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  despTexto: { flex: 1, fontSize: 14, fontWeight: '600' },
  despItem: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: Spacing.three, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  despItemTexto: { fontSize: 13, fontWeight: '500' },
  avisoTexto: { fontSize: 14, lineHeight: 20 },
  seccion: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  seccionH: { flexDirection: 'row', gap: Spacing.three, padding: Spacing.three, alignItems: 'center' },
  seccionTitulo: { textTransform: 'none', fontSize: 18, fontWeight: '700' },
  seccionDesc: { textTransform: 'none', fontSize: 13, marginTop: 2, lineHeight: 18 },
  regla: { height: StyleSheet.hairlineWidth, marginHorizontal: Spacing.three },
  seccionCuerpo: { padding: Spacing.three, gap: Spacing.three },
  seccionPie: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.three, paddingHorizontal: Spacing.three, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth },
  enlace: { fontSize: 13, fontWeight: '600' },
  ir: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 },
  dona: { alignSelf: 'center', marginVertical: Spacing.two },
  donaCentro: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  donaValor: { fontSize: 26, fontWeight: '700' },
  donaEtq: { fontSize: 12 },
  leyenda: { gap: 2 },
  leyendaItem: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  leyendaNombre: { fontSize: 14 },
  leyendaValor: { fontSize: 13 },
  nota: { fontSize: 12, lineHeight: 17 },
  punto: { width: 9, height: 9, borderRadius: 2 },
  tablaTitulo: { fontSize: 11, fontWeight: '700', letterSpacing: 1.1, marginBottom: 4 },
  tablaFila: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 9 },
  tablaConcepto: { flex: 1, fontSize: 14 },
  tablaValor: { fontSize: 14, fontWeight: '700', minWidth: 48, textAlign: 'right' },
  tablaPct: { fontSize: 12, minWidth: 36, textAlign: 'right' },
  rank: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingVertical: 10 },
  rankFila: { flexDirection: 'row', gap: Spacing.two },
  rankNombre: { flex: 1, fontSize: 14, fontWeight: '500' },
  rankValor: { fontSize: 14, fontWeight: '700' },
  rankFondo: { height: 4, borderRadius: 2, overflow: 'hidden' },
  rankBarra: { height: 4, borderRadius: 2 },
  pie: { alignItems: 'center', gap: 2, marginTop: Spacing.three },
  pieLinea: { width: 40, height: 2, marginBottom: Spacing.two },
  pieTexto: { fontSize: 11, letterSpacing: 0.3 },
  porUO: { gap: Spacing.two, marginTop: Spacing.three },
  porUOChips: { gap: 6, paddingVertical: 2 },
  porUOChipsWeb: { flexDirection: 'row', flexWrap: 'wrap' },
  // Texto y mapa lado a lado; en el teléfono, el mapa baja
  porUOCuerpo: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three },
  porUOTexto: { flexGrow: 1, flexShrink: 1, flexBasis: 220, gap: 4 },
  porUOTitulo: { flex: 0 },
  porUOTodos: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: Spacing.two },
  porUOMapa: { flexGrow: 1, flexShrink: 1, flexBasis: 230, maxWidth: 420, borderWidth: 1, borderRadius: 8, overflow: 'hidden' },
  porUOEscala: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  porUOTonos: { flexDirection: 'row', flexGrow: 1, maxWidth: 160, height: 8 },
  porUOTono: { flex: 1 },
  porUOMarca: { position: 'absolute', top: -4, width: 6, height: 16, marginLeft: -3, borderRadius: 3, borderWidth: 1 },
});
