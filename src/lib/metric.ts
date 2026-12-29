import type { Exercise, SetMetric } from '@/types/catalog'
import type { SetLog } from '@/types/logs'
import type { Slot } from '@/types/routine'
import { fmt } from './increments'

/* ============================================================================
 *  Metricas de una serie: repeticiones, segundos o metros
 * ----------------------------------------------------------------------------
 *  En una serie por distancia, `reps` queda a 0 (no es trabajo de hipertrofia),
 *  `seconds` guarda el tiempo empleado y la distancia recorrida va en `notes`
 *  como "1000 m". Asi el registro es fiel aunque despues se edite la rutina, y
 *  no hace falta migrar la base de datos de quien ya sincroniza.
 * ========================================================================== */

export function metricOf(slot: Slot, exercise?: Exercise): SetMetric {
  return slot.metric ?? exercise?.defaultMetric ?? 'reps'
}

/** Carrera, ergometros y desplazamientos con el propio cuerpo: no hay carga que elegir. */
export function hasNoLoad(exercise: Exercise, metric: SetMetric): boolean {
  return exercise.equipment === 'cardio' || (metric === 'meters' && exercise.equipment === 'bodyweight')
}

/** Un trabajo por tiempo de 5 minutos o mas se lee y se apunta en minutos. */
export const LONG_SECONDS = 300

export function metersNote(meters: number): string {
  return `${meters} m`
}

export function metersOf(log: SetLog): number | null {
  const match = log.notes?.match(/^(\d+) m$/)
  return match ? Number(match[1]) : null
}

export function fmtMeters(m: number): string {
  return m >= 1000 ? `${fmt(m / 1000)} km` : `${m} m`
}

/** 95 -> "1:35" */
export function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** Prescripcion legible: "6–10 reps", "20 m", "40–50 min". */
export function rangeLabel([min, max]: [number, number], metric: SetMetric): string {
  const span = (a: number, b: number) => (a === b ? fmt(a) : `${fmt(a)}–${fmt(b)}`)
  if (metric === 'meters') return min === max ? fmtMeters(min) : `${fmtMeters(min)}–${fmtMeters(max)}`
  if (metric === 'seconds') {
    return min >= LONG_SECONDS ? `${span(min / 60, max / 60)} min` : `${span(min, max)} s`
  }
  return `${span(min, max)} reps`
}

/** Serie registrada: "80×8", "PC×30s", "103×20 m · 0:25", "1 km · 4:50". */
export function setLabel(s: SetLog): string {
  const meters = metersOf(s)
  const load = s.weightKg > 0 ? `${fmt(s.weightKg)}×` : ''
  if (meters !== null) {
    return `${load}${fmtMeters(meters)}${s.seconds ? ` · ${clock(s.seconds)}` : ''}`
  }
  if (s.seconds && s.seconds >= LONG_SECONDS) return `${load}${clock(s.seconds)} min`
  return `${load || 'PC×'}${s.seconds ? `${s.seconds}s` : s.reps}`
}
