/**
 * Motor del asistente en línea: el modelo corre en el servidor de la app (Cloudflare Workers AI, plan gratuito), no
 * en el teléfono ni en el navegador. No se descarga nada ni hay que esperar a que cargue: está listo al abrir la hoja.
 * La versión que corre dentro del dispositivo sigue en motor-ia.ts / motor-ia.native.ts (ver ASISTENTE_EN_LINEA).
 *
 * El servidor responde palabra por palabra (text/event-stream: renglones «data: {"response": "…"}» y al final
 * «data: [DONE]»). Se usa el fetch de Expo porque el de React Native no deja leer la respuesta mientras llega.
 *
 * Si no hay internet, o se acabó la cuota gratuita del día, `enviar` falla y el chat responde con las cifras del
 * catálogo (la opción C); la persona no ve el error.
 */
import { fetch } from 'expo/fetch';
import { useRef } from 'react';

import { instrucciones, limpiarRespuesta, type Motor } from '@/data/asistente';
import { SERVIDOR } from '@/data/vinculos';

/** Lo que el servidor acepta por pregunta (MAX_CARACTERES en el Worker es 16,000): instrucciones, datos y pregunta. */
const MAX_DATOS = 6000;

/** Lo que trae un renglón «data: …» del servidor, o '' si no trae texto. */
function textoDe(dato: string): string {
  try {
    const j = JSON.parse(dato) as { response?: string; choices?: { delta?: { content?: string } }[] };
    return j.response ?? j.choices?.[0]?.delta?.content ?? '';
  } catch {
    return '';
  }
}

export function useMotorNube(): Motor {
  const control = useRef<AbortController | null>(null);

  const enviar: Motor['enviar'] = async (mensaje, onCrudo) => {
    control.current?.abort();
    const ac = new AbortController();
    control.current = ac;
    let salida = '';
    try {
      const r = await fetch(`${SERVIDOR}/api/asistente`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mensajes: [{ role: 'system', content: instrucciones() }, { role: 'user', content: mensaje }] }),
        signal: ac.signal,
      });
      if (!r.ok || !r.body) {
        const detalle = await r.json().then((j: { error?: string }) => j.error).catch(() => null);
        throw new Error(detalle ?? `El servidor respondió HTTP ${r.status}`);
      }
      const lector = r.body.getReader();
      const decodificador = new TextDecoder();
      let pendiente = '';
      for (;;) {
        const { value, done } = await lector.read();
        if (done) break;
        pendiente += decodificador.decode(value, { stream: true });
        // Los renglones pueden llegar partidos: el último, incompleto, espera al siguiente pedazo
        const renglones = pendiente.split('\n');
        pendiente = renglones.pop() ?? '';
        for (const renglon of renglones) {
          const r2 = renglon.trim();
          if (!r2.startsWith('data:')) continue;
          const dato = r2.slice(5).trim();
          if (dato === '[DONE]') continue;
          const parte = textoDe(dato);
          if (parte) {
            salida += parte;
            onCrudo(salida);
          }
        }
      }
    } catch (e) {
      // «Detener»: se queda lo que alcanzó a escribir
      if (ac.signal.aborted) return { texto: limpiarRespuesta(salida), cancelado: true };
      throw e;
    } finally {
      if (control.current === ac) control.current = null;
    }
    return { texto: limpiarRespuesta(salida), cancelado: false };
  };

  return {
    estado: { fase: 'listo' },
    enviar,
    detener: () => control.current?.abort(),
    // Llama 3.1 8B tiene memoria de sobra; lo que limita es el tamaño de la pregunta que acepta el servidor
    contexto: 8192,
    maxArticulos: 8,
    maxDatos: MAX_DATOS,
  };
}
