import { create } from 'zustand'
import type { Exercise } from '@/types/catalog'
import type { Routine, Slot } from '@/types/routine'
import { routineSchema, withoutSlot, withSlotAfter, withSlotMoved } from '@/types/routine'
import type {
  BodyMetric,
  BodyMetricKey,
  Cycle,
  Session,
  SetLog,
  Settings,
  WeekOverride,
} from '@/types/logs'
import { DEFAULT_SETTINGS } from '@/types/logs'
import { CATALOG, CATALOG_BY_ID } from '@/data/catalog'
import { defaultLadder } from '@/lib/increments'
import seedRoutine from '@/data/routines/ul-ppl-5d.json'
import * as db from '@/lib/db'
import { sync, type SyncResult } from '@/lib/sync'
import { mondayOfCurrentWeek, toISODate, weekOf } from '@/lib/date'

/* ============================================================================
 *  Estado de la aplicacion
 * ----------------------------------------------------------------------------
 *  Todo se carga de IndexedDB al arrancar y se mantiene en memoria: el volumen
 *  de datos de un usuario unico es pequeno y asi las vistas de analitica son
 *  instantaneas y funcionan sin red.
 * ========================================================================== */

/** Punto donde el usuario dejo la pantalla de entrenar, para no perderlo al
 * cambiar de pestana y volver (el componente se desmonta con la ruta). */
interface TrainPos {
  cycleId: string
  week: number
  dayIdx: number
  exIdx: number
}

/** Campos de un ejercicio de la rutina que se pueden editar de forma permanente. */
export type SlotPatch = Partial<Pick<Slot, 'exerciseId' | 'sets' | 'repRange' | 'metric' | 'restSec' | 'notes'>>

function withCustomExercise(routine: Routine, exercise?: Exercise): Routine {
  if (!exercise || routine.customExercises.some((e) => e.id === exercise.id)) return routine
  return { ...routine, customExercises: [...routine.customExercises, exercise] }
}

function applySlotPatch(
  routine: Routine,
  slotId: string,
  patch: SlotPatch,
  customExercise?: Exercise,
): Routine {
  const hasCustom = customExercise && routine.customExercises.some((e) => e.id === customExercise.id)
  return {
    ...routine,
    customExercises:
      customExercise && !hasCustom
        ? [...routine.customExercises, customExercise]
        : routine.customExercises,
    days: routine.days.map((d) => ({
      ...d,
      blocks: d.blocks.map((b) => ({
        ...b,
        exercises: b.exercises.map((s) => {
          if (s.slotId !== slotId) return s
          const next: Slot = { ...s, ...patch }
          // Si el nuevo ejercicio era una alternativa, deja de ser alternativa de si mismo.
          if (patch.exerciseId && patch.exerciseId !== s.exerciseId) {
            next.substitutions = s.substitutions.filter((id) => id !== patch.exerciseId)
          }
          return next
        }),
      })),
    })),
  }
}

interface AppState {
  ready: boolean
  settings: Settings
  routines: Routine[]
  cycle: Cycle | null
  cycles: Cycle[]
  sessions: Session[]
  setLogs: SetLog[]
  overrides: WeekOverride[]
  metrics: BodyMetric[]
  syncResult: SyncResult | null

  trainPos: TrainPos | null
  setTrainPos: (pos: TrainPos) => void

  // El descanso se guarda como instante final absoluto (no segundos restantes)
  // para que siga corriendo aunque la pantalla de entrenar se desmonte.
  restEndAt: number | null
  restTotalSeconds: number
  startRest: (seconds: number) => void
  extendRest: (extraSeconds: number) => void
  clearRest: () => void

  init: () => Promise<void>
  refresh: () => Promise<void>
  runSync: () => Promise<void>

  updateSettings: (patch: Partial<Settings>) => Promise<void>

  importRoutine: (raw: unknown) => Promise<{ ok: true; routine: Routine } | { ok: false; errors: string[] }>
  removeRoutine: (id: string) => Promise<void>
  startCycle: (routineId: string, startDate?: string, weeks?: number) => Promise<void>
  finishCycle: (status: 'completed' | 'abandoned') => Promise<void>
  removeCycle: (cycleId: string) => Promise<void>

  getOrCreateSession: (week: number, dayId: string, date?: string) => Promise<Session>
  updateSession: (s: Session) => Promise<void>

  logSet: (input: Omit<SetLog, 'id' | 'completedAt'> & { id?: string }) => Promise<void>
  removeSet: (id: string) => Promise<void>

  updateSlot: (
    routineId: string,
    slotId: string,
    patch: SlotPatch,
    fromWeek?: number,
    customExercise?: Exercise,
  ) => Promise<void>

  /** Anade un ejercicio despues de otro, en la plantilla y en el ciclo activo. */
  addSlot: (
    routineId: string,
    afterSlotId: string,
    slot: Omit<Slot, 'slotId'>,
    customExercise?: Exercise,
  ) => Promise<void>
  /** Quita un ejercicio de la plantilla y del ciclo activo. Las series registradas se conservan. */
  removeSlot: (routineId: string, slotId: string) => Promise<void>
  /** Sube (-1) o baja (1) un ejercicio dentro de su dia, en la plantilla y en el ciclo activo. */
  moveSlot: (routineId: string, slotId: string, dir: -1 | 1, week?: number) => Promise<void>

  setOverride: (week: number, slotId: string, exerciseId: string, reason?: string) => Promise<void>
  clearOverride: (week: number, slotId: string) => Promise<void>

  saveMetric: (date: string, metric: BodyMetricKey, value: number, note?: string) => Promise<void>
  removeMetric: (id: string) => Promise<void>
}

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  settings: DEFAULT_SETTINGS,
  routines: [],
  cycle: null,
  cycles: [],
  sessions: [],
  setLogs: [],
  overrides: [],
  metrics: [],
  syncResult: null,

  trainPos: null,
  setTrainPos(pos) {
    set({ trainPos: pos })
  },

  restEndAt: null,
  restTotalSeconds: 0,
  startRest(seconds) {
    set({ restEndAt: Date.now() + seconds * 1000, restTotalSeconds: seconds })
  },
  extendRest(extraSeconds) {
    const { restEndAt, restTotalSeconds } = get()
    if (restEndAt === null) return
    set({ restEndAt: restEndAt + extraSeconds * 1000, restTotalSeconds: restTotalSeconds + extraSeconds })
  },
  clearRest() {
    set({ restEndAt: null })
  },

  async init() {
    let settings = await db.loadSettings()

    /*
     * Migracion del formato anterior de saltos de carga.
     *
     * Antes solo se guardaba el salto y las cargas se contaban desde cero, que
     * es justo lo que descuadraba los numeros en una pila cuyo primer disco no
     * pesa cero. Al convertir se conserva el salto elegido y se le pone la
     * carga base del material, que es la correccion que faltaba. Solo toca
     * ajustes: ninguna serie registrada se modifica.
     */
    const legacy = settings.exerciseIncrements ?? {}
    if (Object.keys(legacy).length > 0) {
      const ladders = { ...settings.exerciseLadders }
      for (const [exerciseId, step] of Object.entries(legacy)) {
        if (ladders[exerciseId]) continue
        const ex = CATALOG_BY_ID[exerciseId]
        ladders[exerciseId] = { base: ex ? defaultLadder(ex).base : 0, step }
      }
      settings = { ...settings, exerciseLadders: ladders, exerciseIncrements: {} }
      await db.saveSettings(settings)
    }

    let routines = await db.listRoutines()

    // Primera ejecucion: sembramos la rutina de ejemplo para que la app no
    // arranque vacia y sirva de referencia del formato.
    if (routines.length === 0) {
      const parsed = routineSchema.safeParse(seedRoutine)
      if (parsed.success) {
        await db.saveRoutine(parsed.data)
        routines = [parsed.data]
      } else {
        console.error('La rutina semilla no valida contra el esquema:', parsed.error.issues)
      }
    }

    set({ settings, routines })
    await get().refresh()
    set({ ready: true })
    void get().runSync()
  },

  async refresh() {
    const cycles = await db.listCycles()
    const cycle = cycles.find((c) => c.status === 'active') ?? null
    const [sessions, setLogs, overrides, metrics, routines] = await Promise.all([
      db.listSessions(),
      db.listSetLogs(),
      db.listOverrides(),
      db.listBodyMetrics(),
      db.listRoutines(),
    ])
    set({ cycles, cycle, sessions, setLogs, overrides, metrics, routines })
  },

  async runSync() {
    const { settings } = get()
    const result = await sync(settings.supabaseUrl, settings.supabaseAnonKey)
    set({ syncResult: result })
    if (result.pulled > 0) await get().refresh()
  },

  async updateSettings(patch) {
    const next = { ...get().settings, ...patch }
    await db.saveSettings(next)
    set({ settings: next })
  },

  async importRoutine(raw) {
    const parsed = routineSchema.safeParse(raw)
    if (!parsed.success) {
      // Mensajes con ruta: "days.2.blocks.0.exercises.1.repRange: ..." para
      // poder corregir el JSON sin adivinar donde esta el fallo.
      const errors = parsed.error.issues.map((i) => {
        const path = i.path.join('.')
        return path ? `${path}: ${i.message}` : i.message
      })
      return { ok: false, errors }
    }
    await db.saveRoutine(parsed.data)
    await get().refresh()
    return { ok: true, routine: parsed.data }
  },

  async removeRoutine(id) {
    await db.deleteRoutine(id)
    await get().refresh()
  },

  async startCycle(routineId, startDate, weeks) {
    const routine = get().routines.find((r) => r.id === routineId)
    if (!routine) throw new Error(`Rutina no encontrada: ${routineId}`)

    // Solo puede haber un ciclo activo: cerramos el anterior.
    for (const c of get().cycles.filter((c) => c.status === 'active')) {
      await db.saveCycle({ ...c, status: 'completed' })
    }

    const cycle: Cycle = {
      id: db.newId(),
      routineId,
      routineSnapshot: routine,
      startDate: startDate ?? mondayOfCurrentWeek(),
      targetWeeks: weeks ?? routine.durationWeeks,
      status: 'active',
      createdAt: new Date().toISOString(),
    }
    await db.saveCycle(cycle)
    await get().refresh()
  },

  async finishCycle(status) {
    const { cycle } = get()
    if (!cycle) return
    await db.saveCycle({ ...cycle, status })
    await get().refresh()
  },

  async removeCycle(cycleId) {
    // Borrado en cascada: sin el, las series quedarian huerfanas y seguirian
    // contando en el volumen y en los records.
    await db.deleteCycle(cycleId)
    await get().refresh()
  },

  async getOrCreateSession(week, dayId, date) {
    const { cycle, sessions } = get()
    if (!cycle) throw new Error('No hay ciclo activo')

    const existing = sessions.find(
      (s) => s.cycleId === cycle.id && s.week === week && s.dayId === dayId,
    )
    if (existing) return existing

    const session: Session = {
      id: db.newId(),
      cycleId: cycle.id,
      week,
      dayId,
      date: date ?? toISODate(),
      status: 'in-progress',
      startedAt: new Date().toISOString(),
    }
    await db.saveSession(session)
    await get().refresh()
    return session
  },

  async updateSession(s) {
    await db.saveSession(s)
    await get().refresh()
  },

  async logSet(input) {
    const log: SetLog = {
      ...input,
      id: input.id ?? db.newId(),
      completedAt: new Date().toISOString(),
    }
    await db.saveSetLog(log)
    await get().refresh()
  },

  async removeSet(id) {
    await db.deleteSetLog(id)
    await get().refresh()
  },

  async updateSlot(routineId, slotId, patch, fromWeek = 1, customExercise) {
    const { routines, cycle, overrides } = get()

    // Plantilla: los ciclos futuros de esta rutina nacen ya con el cambio.
    const template = routines.find((r) => r.id === routineId)
    if (template) await db.saveRoutine(applySlotPatch(template, slotId, patch, customExercise))

    // Ciclo activo: guarda una copia congelada, asi que hay que tocarla tambien.
    // Los ciclos terminados no se tocan: su historial sigue siendo fiel.
    if (cycle && cycle.routineId === routineId) {
      await db.saveCycle({
        ...cycle,
        routineSnapshot: applySlotPatch(cycle.routineSnapshot, slotId, patch, customExercise),
      })
      // Una sustitucion de semana apuntaria al ejercicio viejo: ya no tiene sentido.
      if (patch.exerciseId) {
        for (const o of overrides) {
          if (o.cycleId === cycle.id && o.slotId === slotId && o.week >= fromWeek) {
            await db.deleteOverride(o.id)
          }
        }
      }
    }
    await get().refresh()
  },

  async addSlot(routineId, afterSlotId, input, customExercise) {
    const { routines, cycle } = get()
    // Id nuevo siempre: reutilizar el de un ejercicio quitado heredaria su historial
    const slot: Slot = { ...input, slotId: `slot-${db.newId()}` }
    const add = (r: Routine) => withCustomExercise(withSlotAfter(r, afterSlotId, slot), customExercise)

    const template = routines.find((r) => r.id === routineId)
    if (template) await db.saveRoutine(add(template))
    if (cycle && cycle.routineId === routineId) {
      await db.saveCycle({ ...cycle, routineSnapshot: add(cycle.routineSnapshot) })
    }
    await get().refresh()
  },

  async removeSlot(routineId, slotId) {
    const { routines, cycle } = get()
    const template = routines.find((r) => r.id === routineId)
    const nextTemplate = template && withoutSlot(template, slotId)
    if (nextTemplate) await db.saveRoutine(nextTemplate)
    if (cycle && cycle.routineId === routineId) {
      const next = withoutSlot(cycle.routineSnapshot, slotId)
      if (next) await db.saveCycle({ ...cycle, routineSnapshot: next })
    }
    await get().refresh()
  },

  async moveSlot(routineId, slotId, dir, week) {
    const { routines, cycle } = get()
    const template = routines.find((r) => r.id === routineId)
    const nextTemplate = template && withSlotMoved(template, slotId, dir, week)
    if (nextTemplate) await db.saveRoutine(nextTemplate)
    if (cycle && cycle.routineId === routineId) {
      const next = withSlotMoved(cycle.routineSnapshot, slotId, dir, week)
      if (next) await db.saveCycle({ ...cycle, routineSnapshot: next })
    }
    await get().refresh()
  },

  async setOverride(week, slotId, exerciseId, reason) {
    const { cycle, overrides } = get()
    if (!cycle) return

    // Un solo sustituto por hueco y semana: si ya existe, se reemplaza.
    const existing = overrides.find(
      (o) => o.cycleId === cycle.id && o.week === week && o.slotId === slotId,
    )
    const row: WeekOverride = {
      id: existing?.id ?? db.newId(),
      cycleId: cycle.id,
      week,
      slotId,
      replacementExerciseId: exerciseId,
      reason,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    }
    await db.saveOverride(row)
    await get().refresh()
  },

  async clearOverride(week, slotId) {
    const { cycle, overrides } = get()
    if (!cycle) return
    const existing = overrides.find(
      (o) => o.cycleId === cycle.id && o.week === week && o.slotId === slotId,
    )
    if (existing) {
      await db.deleteOverride(existing.id)
      await get().refresh()
    }
  },

  async saveMetric(date, metric, value, note) {
    // Una medida por metrica y dia: registrar dos veces sobrescribe.
    const existing = get().metrics.find((m) => m.date === date && m.metric === metric)
    const row: BodyMetric = {
      id: existing?.id ?? db.newId(),
      date,
      metric,
      value,
      note,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    }
    await db.saveBodyMetric(row)
    await get().refresh()
  },

  async removeMetric(id) {
    await db.deleteBodyMetric(id)
    await get().refresh()
  },
}))

/* ── Selectores ────────────────────────────────────────────────────────── */

/**
 * Catalogo efectivo: los ejercicios de serie mas los que traiga la rutina en
 * customExercises. Asi una rutina generada fuera de la app puede usar
 * movimientos que aqui no existen sin romper la importacion.
 */
export function useCatalog(): Record<string, Exercise> {
  const routines = useApp((s) => s.routines)
  const cycle = useApp((s) => s.cycle)
  const map: Record<string, Exercise> = Object.fromEntries(CATALOG.map((e) => [e.id, e]))
  for (const r of routines) {
    for (const e of r.customExercises) map[e.id] = e
  }
  for (const e of cycle?.routineSnapshot.customExercises ?? []) map[e.id] ??= e
  return map
}

export function useCatalogList(): Exercise[] {
  return Object.values(useCatalog())
}

/** Semana en curso del ciclo activo, acotada al final del ciclo. */
export function useCurrentWeek(): number {
  const cycle = useApp((s) => s.cycle)
  if (!cycle) return 1
  const w = weekOf(cycle.startDate, toISODate())
  return Math.min(Math.max(1, w), cycle.targetWeeks)
}

/** Series de una semana concreta del ciclo activo. */
export function setsOfWeek(
  sessions: Session[],
  setLogs: SetLog[],
  cycleId: string,
  week: number,
): SetLog[] {
  const ids = new Set(
    sessions.filter((s) => s.cycleId === cycleId && s.week === week).map((s) => s.id),
  )
  return setLogs.filter((s) => ids.has(s.sessionId))
}

/**
 * Ultima sesion registrada de un slot, para calcular la sugerencia de carga.
 * Se devuelve tambien la semana de esa sesion: el objetivo de RIR con el que
 * se validan esas series es el de ENTONCES, no el de la semana actual (la
 * rampa de RIR baja semana a semana, asi que comparar contra el objetivo de
 * hoy rechazaria una progresion perfectamente valida de la semana pasada).
 */
export function lastSetsForSlot(
  sessions: Session[],
  setLogs: SetLog[],
  cycleId: string,
  slotId: string,
  beforeWeek: number,
  exerciseId?: string,
): { week: number; sets: SetLog[] } | null {
  const relevant = sessions
    .filter((s) => s.cycleId === cycleId && s.week < beforeWeek)
    .sort((a, b) => b.week - a.week || b.date.localeCompare(a.date))

  // Con `exerciseId`, solo cuentan las series de ese ejercicio: tras cambiar el
  // ejercicio del hueco, el peso del anterior no vale para el nuevo.
  for (const session of relevant) {
    const sets = setLogs.filter(
      (l) =>
        l.sessionId === session.id &&
        l.slotId === slotId &&
        !l.isWarmup &&
        (exerciseId === undefined || l.exerciseId === exerciseId),
    )
    if (sets.length > 0) return { week: session.week, sets: sets.sort((a, b) => a.setIndex - b.setIndex) }
  }
  return null
}

/**
 * Ultima sesion registrada de un ejercicio en CUALQUIER ciclo. El slotId ancla
 * el historial a una rutina y hueco concretos, asi que al empezar una rutina
 * nueva (o cambiar el ejercicio de un hueco) lastSetsForSlot da "primera vez"
 * aunque el ejercicio ya se haya entrenado: esto recupera el ultimo peso usado.
 *
 * `now` deja fuera lo que ya es de la semana en curso del ciclo activo (o
 * posterior), para no confundir lo registrado hoy con el punto de partida.
 */
export function lastSetsForExercise(
  sessions: Session[],
  setLogs: SetLog[],
  exerciseId: string,
  now?: { cycleId: string; week: number },
): { date: string; sets: SetLog[] } | null {
  const sessionById = new Map(sessions.map((s) => [s.id, s]))
  const byDate = new Map<string, SetLog[]>()
  for (const log of setLogs) {
    if (log.isWarmup || log.exerciseId !== exerciseId) continue
    const session = sessionById.get(log.sessionId)
    if (!session) continue
    if (now && session.cycleId === now.cycleId && session.week >= now.week) continue
    const list = byDate.get(session.date) ?? []
    list.push(log)
    byDate.set(session.date, list)
  }
  const lastDate = [...byDate.keys()].sort((a, b) => b.localeCompare(a))[0]
  if (!lastDate) return null
  return { date: lastDate, sets: byDate.get(lastDate)!.sort((a, b) => a.setIndex - b.setIndex) }
}
