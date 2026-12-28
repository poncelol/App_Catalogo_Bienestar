import { useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import Svg, { G, Path, Text as SvgText } from 'react-native-svg';

import { ESTADO_REGION, REGIONES, SIGLAS } from '@/data/abasto';
import { NAL } from '@/data/abasto-context';
import { ESTADOS, MAPA_ALTO, MAPA_ANCHO } from '@/data/mapa-mexico';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';

// Un color por gerencia regional (en oscuro, más claros para que contrasten)
const PALETA = {
  light: ['#9B2247', '#1E5B4F', '#A57F2C', '#2E6B9E', '#3E8E7E', '#611232', '#7A5C1E', '#B5547A', '#002F2A', '#4C7A3A', '#7B4F9E', '#C06A2B'],
  dark: ['#D9708F', '#5FAE9C', '#CFB579', '#6AA6DE', '#8FD3C2', '#C77D93', '#B8955A', '#E59AB3', '#94A3B8', '#8CC26E', '#B58BD9', '#E8955A'],
};
const NEGRO = '#111111';

export function useColoresRegion(): Record<string, string> {
  const oscuro = useColorScheme() === 'dark';
  return useMemo(() => Object.fromEntries(SIGLAS.map((s, i) => [s, PALETA[oscuro ? 'dark' : 'light'][i]])), [oscuro]);
}

// Centro aproximado de cada región (promedio de los centros de sus estados), para poner la sigla
const CENTROS = Object.fromEntries(
  SIGLAS.map((sig) => {
    const es = ESTADOS.filter((e) => REGIONES[sig].estados.includes(e.nombre));
    return [sig, [es.reduce((a, e) => a + e.cx, 0) / es.length, es.reduce((a, e) => a + e.cy, 0) / es.length]];
  }),
);

/**
 * Mapa de México con los estados coloreados por gerencia regional.
 * - Con `seleccion` = sigla, las demás regiones quedan en gris; con `seleccion` = NAL, todo el país va en negro.
 * - Con `resaltadas` (varias siglas, p. ej. las regiones donde se surte un artículo), solo esas van en su color.
 * - Con `onElegir`, al tocar un estado se elige su región; sin él, el mapa solo se muestra.
 */
export function MapaRegiones({ seleccion = null, resaltadas, onElegir, descripcion }: {
  seleccion?: string | null;
  resaltadas?: readonly string[];
  onElegir?: (sig: string) => void;
  /** Lo que dice el mapa, para el lector de pantalla. */
  descripcion?: string;
}) {
  const t = useTheme();
  const colores = useColoresRegion();
  const nacional = seleccion === NAL;
  const apagada = (sig: string) => (resaltadas ? !resaltadas.includes(sig) : !!seleccion && !nacional && sig !== seleccion);
  const color = (sig: string | undefined) => {
    if (nacional) return NEGRO;
    if (!sig) return t.backgroundSelected;   // Ciudad de México: sin unidad operativa
    return apagada(sig) ? t.border : colores[sig];
  };
  return (
    <View style={{ width: '100%', aspectRatio: MAPA_ANCHO / MAPA_ALTO }}
      accessible={!!descripcion} accessibilityRole={descripcion ? 'image' : undefined} accessibilityLabel={descripcion}>
      <Svg width="100%" height="100%" viewBox={`0 0 ${MAPA_ANCHO} ${MAPA_ALTO}`}>
        <G>
          {ESTADOS.map((e) => {
            const sig = ESTADO_REGION[e.nombre];
            return (
              <Path key={e.nombre} d={e.d} fill={color(sig)} stroke={t.backgroundElement} strokeWidth={1.5}
                onPress={sig && onElegir ? () => onElegir(sig) : undefined} />
            );
          })}
        </G>
        {SIGLAS.map((sig) => (
          <SvgText key={sig} x={CENTROS[sig][0]} y={CENTROS[sig][1] + 7} fontSize={22} fontWeight="bold" textAnchor="middle"
            fill={apagada(sig) ? t.muted : '#ffffff'} onPress={onElegir ? () => onElegir(sig) : undefined}>
            {sig}
          </SvgText>
        ))}
      </Svg>
    </View>
  );
}

type Caja = { x0: number; y0: number; x1: number; y1: number };
type Punto = [number, number];

// Contorno (uno por isla o pedazo) y límites de cada estado, sacados de su trazo. Se calculan una sola vez, al usarse
let formas: Record<string, { partes: Punto[][]; caja: Caja }> | null = null;
function formasEstados() {
  formas ??= Object.fromEntries(ESTADOS.map((e) => {
    const partes = e.d.split('M').filter(Boolean)
      .map((parte) => [...parte.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m): Punto => [Number(m[1]), Number(m[2])]));
    const caja: Caja = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const [x, y] of partes.flat()) {
      caja.x0 = Math.min(caja.x0, x); caja.x1 = Math.max(caja.x1, x);
      caja.y0 = Math.min(caja.y0, y); caja.y1 = Math.max(caja.y1, y);
    }
    return [e.nombre, { partes, caja }];
  }));
  return formas;
}

/** ¿El punto cae dentro del estado? (cuenta los cruces de una línea horizontal con el contorno) */
function dentro(partes: Punto[][], x: number, y: number) {
  let si = false;
  for (const p of partes) {
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [xi, yi] = p[i], [xj, yj] = p[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) si = !si;
    }
  }
  return si;
}

const chocan = (a: Caja, b: Caja) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

type Etiqueta = { nombre: string; lineas: string[]; x: number; y: number };

/** Nombre largo en dos renglones parejos: «Baja California Sur» → «Baja» / «California Sur». */
function renglones(nombre: string) {
  const palabras = nombre.split(' ');
  if (palabras.length < 2) return [nombre];
  const cortes = palabras.slice(1).map((_, i) => [palabras.slice(0, i + 1).join(' '), palabras.slice(i + 1).join(' ')]);
  const largo = (lineas: string[]) => Math.max(...lineas.map((l) => l.length));
  return cortes.reduce((a, b) => (largo(b) < largo(a) ? b : a));
}

/**
 * Acomoda los nombres según el ancho real del mapa en pantalla (`pantalla`, en pixeles) sin que se encimen ni se salgan:
 * cada uno en el lugar libre más cercano al centro de su estado, de preferencia dentro de él. Primero los estados
 * chicos, que tienen menos espacio. La letra crece con el mapa y, si algún nombre no cabe, se achica.
 */
function acomodar(nombres: string[], marco: Caja, pantalla: number): { letra: number; etiquetas: Etiqueta[] } {
  const f = formasEstados();
  const area = ({ x0, x1, y0, y1 }: Caja) => (x1 - x0) * (y1 - y0);
  const orden = ESTADOS.filter((e) => nombres.includes(e.nombre)).sort((a, b) => area(f[a.nombre].caja) - area(f[b.nombre].caja));
  const escala = (marco.x1 - marco.x0) / pantalla;   // unidades del mapa por pixel
  let etiquetas: Etiqueta[] = [];
  let letra = 0;
  for (let px = Math.min(16, Math.max(10, Math.round(pantalla / 24))); px >= 7; px--) {
    letra = px * escala;
    etiquetas = [];
    const puestas: Caja[] = [];
    for (const e of orden) {
      const lineas = renglones(e.nombre);
      const w = Math.max(...lineas.map((l) => l.length)) * letra * 0.62 + letra * 0.4;
      const h = lineas.length * letra * 1.15 + letra * 0.2;
      const cajaEn = (x: number, y: number): Caja => ({ x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 });
      let mejor: { x: number; y: number; costo: number } | null = null;
      for (let i = -12; i <= 12; i++) {
        for (let j = -12; j <= 12; j++) {
          const x = e.cx + (i * letra) / 2, y = e.cy + (j * letra) / 2;
          const costo = Math.hypot(i, j) + (dentro(f[e.nombre].partes, x, y) ? 0 : 6);
          if (mejor && costo >= mejor.costo) continue;
          const caja = cajaEn(x, y);
          if (caja.x0 < marco.x0 || caja.x1 > marco.x1 || caja.y0 < marco.y0 || caja.y1 > marco.y1) continue;
          if (puestas.some((b) => chocan(caja, b))) continue;
          mejor = { x, y, costo };
        }
      }
      if (!mejor) break;
      puestas.push(cajaEn(mejor.x, mejor.y));
      etiquetas.push({ nombre: e.nombre, lineas, x: mejor.x, y: mejor.y });
    }
    if (etiquetas.length === orden.length) break;
  }
  return { letra, etiquetas };
}

/** Mezcla dos colores #rrggbb: con `parte` = 0 queda `fondo`; con 1, `color`. */
export function mezclar(color: string, fondo: string, parte: number) {
  const canal = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => Math.round(canal(fondo, i) + (canal(color, i) - canal(fondo, i)) * parte)
    .toString(16).padStart(2, '0')).join('')}`;
}

// En web, el texto de un SVG no toma la letra de la app si no se le indica
const LETRA_MAPA = Platform.OS === 'web' ? 'system-ui, sans-serif' : undefined;

// Proporción del recuadro y aire alrededor de la región
const ZOOM_PROPORCION = 1.5;
const ZOOM_MARGEN = 1.2;

/** Acercamiento a una región: sus estados en `color` y con su nombre; los vecinos que alcancen a verse, en gris. */
export function MapaZoomRegion({ sig, color, descripcion }: { sig: string; color: string; descripcion: string }) {
  const t = useTheme();
  const { estados } = REGIONES[sig];
  const { x, y, ancho, alto, visibles } = useMemo(() => {
    const f = formasEstados();
    const suyas = estados.map((e) => f[e].caja);
    const x0 = Math.min(...suyas.map((b) => b.x0)), x1 = Math.max(...suyas.map((b) => b.x1));
    const y0 = Math.min(...suyas.map((b) => b.y0)), y1 = Math.max(...suyas.map((b) => b.y1));
    const w = Math.max(x1 - x0, (y1 - y0) * ZOOM_PROPORCION) * ZOOM_MARGEN, h = w / ZOOM_PROPORCION;
    const vx = (x0 + x1 - w) / 2, vy = (y0 + y1 - h) / 2;
    return {
      x: vx, y: vy, ancho: w, alto: h,
      visibles: ESTADOS.filter(({ nombre }) => {
        const b = f[nombre].caja;
        return b.x1 > vx && b.x0 < vx + w && b.y1 > vy && b.y0 < vy + h;
      }),
    };
  }, [estados]);
  // Ancho real en este dispositivo: de él dependen el tamaño de la letra y dónde va cada nombre
  const [pantalla, setPantalla] = useState(280);
  const { letra, etiquetas } = useMemo(
    () => acomodar(estados, { x0: x, y0: y, x1: x + ancho, y1: y + alto }, pantalla),
    [estados, x, y, ancho, alto, pantalla],
  );
  return (
    <View style={{ width: '100%', aspectRatio: ZOOM_PROPORCION, overflow: 'hidden' }}
      onLayout={(ev) => setPantalla(Math.max(1, Math.round(ev.nativeEvent.layout.width)))}
      accessible accessibilityRole="image" accessibilityLabel={descripcion}>
      <Svg width="100%" height="100%" viewBox={`${x} ${y} ${ancho} ${alto}`}>
        {visibles.map((e) => (
          <Path key={e.nombre} d={e.d} fill={estados.includes(e.nombre) ? color : t.border}
            stroke={t.backgroundElement} strokeWidth={ancho * 0.004} />
        ))}
        {/* El nombre va dos veces: primero su contorno, para que se lea sobre cualquier tono */}
        {[true, false].map((contorno) => etiquetas.map((e) => e.lineas.map((linea, i) => (
          <SvgText key={`${e.nombre}-${i}-${contorno}`} x={e.x} y={e.y + (i - (e.lineas.length - 1) / 2) * letra * 1.15 + letra * 0.35}
            fontSize={letra} fontWeight="bold" fontFamily={LETRA_MAPA} textAnchor="middle"
            fill={contorno ? t.backgroundElement : t.text} stroke={contorno ? t.backgroundElement : 'none'}
            strokeWidth={contorno ? letra * 0.28 : 0} strokeLinejoin="round">
            {linea}
          </SvgText>
        ))))}
      </Svg>
    </View>
  );
}
