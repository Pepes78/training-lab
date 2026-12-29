import type { RoutineInput } from '@/types/routine'
import hyroxPpl from './routines/hyrox-ppl-2027.json'

/**
 * Rutinas incluidas que se ofrecen en Rutinas. Solo se anaden si el usuario lo
 * pide: nunca se insertan solas ni tocan el ciclo activo.
 */
export const TEMPLATES = [hyroxPpl as RoutineInput]
