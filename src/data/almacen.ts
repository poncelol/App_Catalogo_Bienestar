/**
 * Guardar textos grandes (el catálogo ya leído, ~1 MB) en AsyncStorage.
 *
 * En Android, AsyncStorage guarda cada valor en una fila de SQLite y no puede leer una de más de ~2 MB («Row too big to
 * fit into CursorWindow»): si el catálogo creciera hasta ahí, guardar o leer la copia fallaría y la app se quedaría
 * sin copia para usarse sin internet. Por eso el texto se guarda en partes de a lo más 300,000 caracteres (aun con
 * acentos, menos de 1 MB cada una).
 *
 *   <clave>:partes  -> cuántas partes hay
 *   <clave>:0, <clave>:1, …
 *
 * Las copias guardadas por versiones anteriores de la app (todo en <clave>) se siguen leyendo, y se borran al guardar.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const TAMANO_PARTE = 300_000;

const clavePartes = (clave: string) => `${clave}:partes`;
const claveParte = (clave: string, k: number) => `${clave}:${k}`;

export async function guardarTexto(clave: string, texto: string): Promise<void> {
  const partes: [string, string][] = [];
  for (let k = 0; k * TAMANO_PARTE < texto.length; k++) partes.push([claveParte(clave, k), texto.slice(k * TAMANO_PARTE, (k + 1) * TAMANO_PARTE)]);
  const antes = Number(await AsyncStorage.getItem(clavePartes(clave)).catch(() => null)) || 0;
  // Primero las partes y al final cuántas son. Si la app se cierra a la mitad, la copia puede quedar mezclada: al
  // leerla no se puede convertir (JSON.parse falla), se descarta y se descarga el catálogo otra vez
  await AsyncStorage.multiSet(partes);
  await AsyncStorage.setItem(clavePartes(clave), String(partes.length));
  // Lo que sobra: partes de una copia anterior más larga, y la copia de una sola pieza de versiones anteriores
  const sobran = [clave, ...Array.from({ length: Math.max(0, antes - partes.length) }, (_, k) => claveParte(clave, partes.length + k))];
  await AsyncStorage.multiRemove(sobran).catch(() => undefined);
}

export async function leerTexto(clave: string): Promise<string | null> {
  const n = Number(await AsyncStorage.getItem(clavePartes(clave))) || 0;
  if (!n) return AsyncStorage.getItem(clave); // copia de una versión anterior de la app, en una sola pieza
  const partes = await AsyncStorage.multiGet(Array.from({ length: n }, (_, k) => claveParte(clave, k)));
  if (partes.some(([, v]) => v === null)) return null;
  return partes.map(([, v]) => v).join('');
}
