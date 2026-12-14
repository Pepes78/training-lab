import { useMemo, useState } from 'react'
import { useApp, useCatalog, useCatalogList } from '@/store/useApp'
import type { Slot } from '@/types/routine'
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
  const [repMin, setRepMin] = useState<number | ''>(slot.repRange[0])
  const [repMax, setRepMax] = useState<number | ''>(slot.repRange[1])
  const [rest, setRest] = useState<number | ''>(slot.restSec ?? '')
  const [notes, setNotes] = useState(slot.notes ?? '')
  const [saving, setSaving] = useState(false)

  const original = catalog[slot.exerciseId]
  const chosen = catalog[exerciseId]

  const options = useMemo(() => {
    const q = normalize(query.trim())
    if (q) {
      return catalogList
        .filter((e) => normalize(`${e.name.es} ${e.name.en}`).includes(q))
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
        repRange: [repMin, repMax],
        restSec: rest === '' ? undefined : Math.min(600, rest),
        notes: notes.trim() === '' ? undefined : notes.trim(),
      },
      fromWeek,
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

          {picking && (
            <div className="mt-2">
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
                      setExerciseId(exercise.id)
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
          <NumberField label="Reps min" value={repMin} onChange={setRepMin} min={1} />
          <NumberField label="Reps max" value={repMax} onChange={setRepMax} min={1} />
        </div>
        {repMin !== '' && repMax !== '' && repMin > repMax && (
          <p className="text-[11px] text-[#a72c2c]">
            El minimo de reps no puede superar al maximo.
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
