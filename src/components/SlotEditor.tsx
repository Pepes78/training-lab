import { useMemo, useState } from 'react'
import { useApp, useCatalog, useCatalogList } from '@/store/useApp'
import type { Slot } from '@/types/routine'
import {
  EQUIPMENT,
  EQUIPMENT_LABEL,
  MOVEMENT_PATTERNS,
  MUSCLES,
  MUSCLE_LABEL,
  PATTERN_LABEL,
  type Equipment,
  type Exercise,
  type MovementPattern,
  type Muscle,
  type SetMetric,
} from '@/types/catalog'
import { LONG_SECONDS, metricOf } from '@/lib/metric'
import { rankSubstitutions } from '@/lib/substitutions'
import { Button, NumberField, Sheet } from '@/components/ui'

/* ============================================================================
 *  Edicion permanente de un ejercicio de la rutina
 * ----------------------------------------------------------------------------
 *  A diferencia de la sustitucion de Entrenar (solo una semana), esto cambia la
 *  plantilla y el ciclo activo: el ejercicio queda cambiado de ahi en adelante.
 *  El slotId no cambia, asi que el historial del hueco se conserva.
 * ========================================================================== */

const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')

const selectClass =
  'h-11 w-full rounded-lg border border-hairline bg-white px-3 text-[14px] text-ink focus:border-accent focus:outline-none'

/** Rango de partida al pasar a un ejercicio que se mide de otra forma. */
const DEFAULT_RANGE: Record<SetMetric, [number, number]> = {
  reps: [8, 12],
  seconds: [30, 60],
  meters: [20, 20],
}

const slugify = (name: string) =>
  normalize(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'ejercicio'

export function SlotEditorSheet({
  routineId,
  slot,
  fromWeek,
  onClose,
}: {
  routineId: string
  slot: Slot | null
  /** Semana desde la que se retiran sustituciones temporales del hueco. */
  fromWeek?: number
  onClose: () => void
}) {
  if (!slot) return null
  return (
    <SlotEditorBody
      key={slot.slotId}
      routineId={routineId}
      slot={slot}
      fromWeek={fromWeek}
      onClose={onClose}
    />
  )
}

function SlotEditorBody({
  routineId,
  slot,
  fromWeek,
  onClose,
}: {
  routineId: string
  slot: Slot
  fromWeek?: number
  onClose: () => void
}) {
  const { updateSlot } = useApp()
  const catalog = useCatalog()
  const catalogList = useCatalogList()

  const [exerciseId, setExerciseId] = useState(slot.exerciseId)
  const [picking, setPicking] = useState(false)
  const [query, setQuery] = useState('')
  const [sets, setSets] = useState<number | ''>(slot.sets)
  const [metric, setMetric] = useState<SetMetric>(() => metricOf(slot, catalog[slot.exerciseId]))
  // Los trabajos largos por tiempo se editan en minutos, como se muestran
  const [inMinutes, setInMinutes] = useState(metric === 'seconds' && slot.repRange[0] >= LONG_SECONDS)
  const scale = inMinutes ? 60 : 1
  const [repMin, setRepMin] = useState<number | ''>(slot.repRange[0] / scale)
  const [repMax, setRepMax] = useState<number | ''>(slot.repRange[1] / scale)
  const [rest, setRest] = useState<number | ''>(slot.restSec ?? '')
  const [notes, setNotes] = useState(slot.notes ?? '')
  const [saving, setSaving] = useState(false)

  // Ejercicio propio creado en este editor: se guarda junto con el resto al pulsar Guardar.
  const [pending, setPending] = useState<Exercise | null>(null)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [newMuscle, setNewMuscle] = useState<Muscle>('chest')
  const [newEquipment, setNewEquipment] = useState<Equipment>('machine')
  const [newPattern, setNewPattern] = useState<MovementPattern>('other')
  const [newMetric, setNewMetric] = useState<SetMetric>('reps')

  const original = catalog[slot.exerciseId]
  const chosen = pending && pending.id === exerciseId ? pending : catalog[exerciseId]

  const unit = inMinutes ? 'Minutos' : { reps: 'Reps', seconds: 'Seg', meters: 'Metros' }[metric]
  const originalMetric = metricOf(slot, original)

  /**
   * Elige ejercicio y ajusta la medida: 1000 m no pueden pasar a ser 1000 reps.
   * Entre carrera y bici se respeta la del hueco (un rodaje sigue en minutos).
   */
  const choose = (ex: Exercise) => {
    setExerciseId(ex.id)
    const bothCardio = original?.equipment === 'cardio' && ex.equipment === 'cardio'
    const next =
      ex.id === slot.exerciseId || bothCardio ? originalMetric : ex.defaultMetric
    if (next === metric) return
    const back = next === originalMetric
    const long = back && next === 'seconds' && slot.repRange[0] >= LONG_SECONDS
    const [min, max] = back ? slot.repRange : DEFAULT_RANGE[next]
    setMetric(next)
    setInMinutes(long)
    setRepMin(min / (long ? 60 : 1))
    setRepMax(max / (long ? 60 : 1))
  }

  const createExercise = () => {
    const name = newName.trim()
    if (!name) return
    const base = slugify(name)
    let id = base
    for (let n = 2; catalog[id]; n++) id = `${base}-${n}`
    const created: Exercise = {
      id,
      name: { es: name },
      pattern: newPattern,
      equipment: newEquipment,
      primary: [{ muscle: newMuscle, factor: 1 }],
      secondary: [],
      isUnilateral: false,
      defaultMetric: newMetric,
      cues: [],
      aliases: [],
      isRegression: false,
      isCustom: true,
    }
    setPending(created)
    choose(created)
    setCreating(false)
    setPicking(false)
    setQuery('')
  }

  const options = useMemo(() => {
    const q = normalize(query.trim())
    if (q) {
      return catalogList
        .filter((e) => normalize(`${e.name.es} ${e.name.en ?? ''}`).includes(q))
        .slice(0, 40)
        .map((exercise) => ({ exercise, reason: '' }))
    }
    return original ? rankSubstitutions(original, slot, catalogList) : []
  }, [query, catalogList, original, slot])

  const repsOk = repMin !== '' && repMax !== '' && repMin >= 1 && repMin <= repMax
  const valid = sets !== '' && sets >= 1 && sets <= 20 && repsOk && Boolean(chosen)

  const save = async () => {
    if (!valid) return
    setSaving(true)
    await updateSlot(
      routineId,
      slot.slotId,
      {
        exerciseId,
        sets,
        repRange: [Math.round(repMin * scale), Math.round(repMax * scale)],
        metric: chosen && chosen.defaultMetric === metric ? undefined : metric,
        restSec: rest === '' ? undefined : Math.min(600, rest),
        notes: notes.trim() === '' ? undefined : notes.trim(),
      },
      fromWeek,
      pending && pending.id === exerciseId ? pending : undefined,
    )
    setSaving(false)
    onClose()
  }

  return (
    <Sheet open onClose={onClose} title="Editar ejercicio">
      <div className="space-y-4">
        <p className="text-[12px] leading-relaxed text-ink-secondary">
          Los cambios son <strong className="font-semibold text-ink">permanentes</strong>: se
          aplican a la rutina y a tu ciclo en curso. Lo que ya registraste no se toca.
        </p>

        <div>
          <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
            Ejercicio
          </span>
          <div className="flex items-center gap-2 rounded-lg border border-hairline bg-white px-3 py-2.5">
            <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">
              {chosen?.name.es ?? exerciseId}
            </span>
            <Button size="sm" onClick={() => setPicking((p) => !p)}>
              {picking ? 'Cerrar' : 'Cambiar'}
            </Button>
          </div>
          {exerciseId !== slot.exerciseId && (
            <p className="mt-1 text-[11px] text-[#8a6200]">
              Antes: {original?.name.es ?? slot.exerciseId}
            </p>
          )}

          {picking && creating && (
            <div className="mt-2 space-y-3 rounded-lg border border-hairline bg-surface-sunken/60 p-3">
              <h4 className="text-[13px] font-semibold text-ink">Ejercicio propio</h4>
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                  Nombre
                </span>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ej. Press en maquina convergente"
                  className={selectClass}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                  Musculo principal
                </span>
                <select
                  value={newMuscle}
                  onChange={(e) => setNewMuscle(e.target.value as Muscle)}
                  className={selectClass}
                >
                  {MUSCLES.map((m) => (
                    <option key={m} value={m}>
                      {MUSCLE_LABEL[m]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                  Material
                </span>
                <select
                  value={newEquipment}
                  onChange={(e) => setNewEquipment(e.target.value as Equipment)}
                  className={selectClass}
                >
                  {EQUIPMENT.map((q) => (
                    <option key={q} value={q}>
                      {EQUIPMENT_LABEL[q]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                  Tipo de movimiento
                </span>
                <select
                  value={newPattern}
                  onChange={(e) => setNewPattern(e.target.value as MovementPattern)}
                  className={selectClass}
                >
                  {MOVEMENT_PATTERNS.map((m) => (
                    <option key={m} value={m}>
                      {PATTERN_LABEL[m]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                  Se mide en
                </span>
                <select
                  value={newMetric}
                  onChange={(e) => setNewMetric(e.target.value as SetMetric)}
                  className={selectClass}
                >
                  <option value="reps">Repeticiones</option>
                  <option value="seconds">Segundos</option>
                  <option value="meters">Metros</option>
                </select>
              </label>
              <div className="flex gap-2">
                <Button className="flex-1" onClick={() => setCreating(false)}>
                  Volver
                </Button>
                <Button
                  variant="primary"
                  className="flex-1"
                  onClick={createExercise}
                  disabled={!newName.trim()}
                >
                  Usar este ejercicio
                </Button>
              </div>
            </div>
          )}

          {picking && !creating && (
            <div className="mt-2">
              <Button
                className="mb-2 w-full"
                onClick={() => {
                  setNewName(query.trim())
                  setCreating(true)
                }}
              >
                + Crear ejercicio propio{query.trim() ? `: "${query.trim()}"` : ''}
              </Button>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar en todo el catalogo"
                className="h-11 w-full rounded-lg border border-hairline bg-white px-3 text-[14px] text-ink focus:border-accent focus:outline-none"
              />
              <p className="mt-2 mb-1 text-[11px] text-ink-muted">
                {query.trim() ? 'Resultados' : 'Alternativas equivalentes'}
              </p>
              <div className="max-h-64 space-y-1.5 overflow-y-auto">
                {options.map(({ exercise, reason }) => (
                  <button
                    key={exercise.id}
                    onClick={() => {
                      choose(exercise)
                      setPicking(false)
                      setQuery('')
                    }}
                    className="flex w-full items-center gap-3 rounded-lg border border-hairline bg-white px-3 py-2.5 text-left hover:bg-surface-sunken"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14px] font-medium text-ink">
                        {exercise.name.es}
                      </div>
                      {reason && <div className="mt-0.5 text-[11px] text-ink-muted">{reason}</div>}
                    </div>
                  </button>
                ))}
                {options.length === 0 && (
                  <p className="text-[13px] text-ink-muted">Sin resultados.</p>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-3 gap-3">
          <NumberField label="Series" value={sets} onChange={setSets} min={1} />
          <NumberField label={`${unit} min`} value={repMin} onChange={setRepMin} min={1} />
          <NumberField label={`${unit} max`} value={repMax} onChange={setRepMax} min={1} />
        </div>
        {repMin !== '' && repMax !== '' && repMin > repMax && (
          <p className="text-[11px] text-[#a72c2c]">
            El minimo no puede superar al maximo.
          </p>
        )}

        <NumberField label="Descanso" value={rest} onChange={setRest} min={0} suffix="s" />

        <label className="block">
          <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
            Notas
          </span>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            className="w-full rounded-lg border border-hairline bg-white p-3 text-[13px] text-ink focus:border-accent focus:outline-none"
          />
        </label>

        <div className="flex gap-2">
          <Button className="flex-1" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button
            variant="primary"
            className="flex-1"
            onClick={() => void save()}
            disabled={!valid || saving}
          >
            {saving ? 'Guardando…' : 'Guardar'}
          </Button>
        </div>
      </div>
    </Sheet>
  )
}
