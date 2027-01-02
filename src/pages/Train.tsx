import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import {
  useApp,
  useCatalog,
  useCatalogList,
  useCurrentWeek,
  lastSetsForSlot,
  lastSetsForExercise,
} from '@/store/useApp'
import { blockInWeek, isDeloadWeek, prescribedSets, slotsOfDay, withSlotMoved, type Slot } from '@/types/routine'
import type { Exercise } from '@/types/catalog'
import type { Session, SetLog } from '@/types/logs'
import { formatDay, formatShort, toISODate } from '@/lib/date'
import { suggestNext } from '@/lib/progression'
import { rankSubstitutions } from '@/lib/substitutions'
import { estimate1RM } from '@/lib/e1rm'
import { summarizeSession } from '@/lib/milestones'
import { fmt, ladderFor, snapToLadder, type LoadLadder } from '@/lib/increments'
import {
  clock,
  fmtMeters,
  hasNoLoad,
  LONG_SECONDS,
  metersNote,
  metricOf,
  rangeLabel,
  setLabel,
} from '@/lib/metric'
import { FunFactList } from '@/components/FunFacts'
import { WeightPicker } from '@/components/WeightPicker'
import { RestBar } from '@/components/RestBar'
import { ChipSelect, rangeValues } from '@/components/ChipSelect'
import { MoveButtons } from '@/components/MoveButtons'
import { TimeField } from '@/components/TimeField'
import { ExerciseDemo } from '@/components/ExerciseDemo'
import { SlotAddSheet, SlotEditorSheet } from '@/components/SlotEditor'
import { Badge, Button, Card, EmptyState, Sheet } from '@/components/ui'

/* ============================================================================
 *  Pantalla de entrenamiento  ·  foco de serie
 * ----------------------------------------------------------------------------
 *  Un solo ejercicio ocupa la pantalla. El resto del dia queda en filas de una
 *  linea, y el descanso en una franja fina arriba.
 *
 *  El motivo es que esta pantalla se usa DENTRO del gimnasio, de pie y entre
 *  series: la lista completa de siete ejercicios obliga a buscar cada vez donde
 *  estabas. Con foco unico, lo que se mira siempre esta en el mismo sitio.
 *
 *  El orden de la tarjeta sigue el orden real de la accion: que toca, que
 *  llevas hecho, que carga pones, cuantas reps, y registrar.
 * ========================================================================== */

export default function Train() {
  const {
    cycle,
    sessions,
    setLogs,
    overrides,
    settings,
    trainPos,
    setTrainPos,
    restEndAt,
    restTotalSeconds,
    startRest,
    extendRest,
    clearRest,
    moveSlot,
  } = useApp()
  const currentWeek = useCurrentWeek()
  const catalog = useCatalog()
  const catalogList = useCatalogList()

  // La posicion (semana/dia/ejercicio) vive en el store, no en useState: asi
  // sobrevive a que el usuario cambie de pestana y vuelva a Entrenar, en vez
  // de recalcularse siempre a la semana "de hoy" y al primer ejercicio.
  const pos = trainPos && cycle && trainPos.cycleId === cycle.id ? trainPos : null
  const week = pos ? pos.week : currentWeek
  const dayIdx = pos ? pos.dayIdx : 0
  const updatePos = (patch: Partial<{ week: number; dayIdx: number; exIdx: number }>) => {
    if (!cycle) return
    setTrainPos({ cycleId: cycle.id, week, dayIdx, exIdx: pos ? pos.exIdx : 0, ...patch })
  }

  const [picker, setPicker] = useState(false)
  const [demo, setDemo] = useState<{ exercise: Exercise; note?: string } | null>(null)
  const [swapping, setSwapping] = useState<{ slot: Slot; exercise: Exercise } | null>(null)
  const [editing, setEditing] = useState<Slot | null>(null)
  const [addingAfter, setAddingAfter] = useState<string | null>(null)
  const [ordering, setOrdering] = useState(false)

  if (!cycle) {
    return (
      <EmptyState
        title="No hay ningun ciclo en marcha"
        body="Un ciclo es la ejecucion de una rutina con fechas reales. Empieza uno desde Rutinas para poder registrar entrenamientos."
        action={
          <Link to="/rutinas">
            <Button variant="primary">Ir a rutinas</Button>
          </Link>
        }
      />
    )
  }

  const routine = cycle.routineSnapshot
  const day = routine.days[Math.min(dayIdx, routine.days.length - 1)]
  const slots = slotsOfDay(day, week)
  // Acotado: al quitar el ultimo ejercicio, la posicion guardada se sale
  const exIdx = Math.min(pos ? pos.exIdx : 0, slots.length - 1)
  const slot = slots[exIdx]
  // En dias que alternan sesiones, cual toca esta semana
  const variant = day.blocks.find((b) => b.weeks && b.label && blockInWeek(b, week))?.label

  const session = sessions.find((s) => s.cycleId === cycle.id && s.week === week && s.dayId === day.id)
  const sessionSets = session ? setLogs.filter((l) => l.sessionId === session.id) : []
  const deload = isDeloadWeek(routine, week)

  const overrideFor = (slotId: string) =>
    overrides.find((o) => o.cycleId === cycle.id && o.week === week && o.slotId === slotId)

  const effectiveExercise = (s: Slot) =>
    catalog[overrideFor(s.slotId)?.replacementExerciseId ?? s.exerciseId]

  // El ejercicio en curso sigue siendo el mismo aunque cambie de sitio
  const move = async (slotId: string, dir: -1 | 1) => {
    const moved = withSlotMoved(routine, slotId, dir, week)
    if (!moved) return
    const order = slotsOfDay(moved.days.find((d) => d.id === day.id)!, week)
    await moveSlot(cycle.routineId, slotId, dir, week)
    updatePos({ exIdx: order.findIndex((s) => s.slotId === slot.slotId) })
  }

  const exercise = effectiveExercise(slot)
  const setsFor = (s: Slot) =>
    sessionSets.filter((l) => l.slotId === s.slotId && !l.isWarmup).sort((a, b) => a.setIndex - b.setIndex)

  const doneHere = setsFor(slot)
  const targetSets = prescribedSets(routine, slot, week)
  const last = lastSetsForSlot(sessions, setLogs, cycle.id, slot.slotId, week, slot.exerciseId)
  // Si este hueco no tiene historial de este ejercicio, mira si el ejercicio ya
  // se entreno en otra rutina (o antes de cambiarlo de sitio) para no arrancar de cero.
  const priorRoutine =
    last || !exercise
      ? null
      : lastSetsForExercise(sessions, setLogs, exercise.id, { cycleId: cycle.id, week })

  return (
    <div className="space-y-4">
      {/* ── Franja superior: contexto, o cuenta atras mientras descansas ── */}
      {restEndAt !== null ? (
        <RestBar
          endAt={restEndAt}
          totalSeconds={restTotalSeconds}
          sound={settings.restTimerSound}
          onDone={clearRest}
          onExtend={extendRest}
        />
      ) : (
        <div className="flex items-center gap-2">
          <button
            onClick={() => setPicker(true)}
            className="flex items-center gap-1.5 rounded-lg border border-hairline bg-white px-2.5 py-1.5 text-[13px] font-medium text-ink"
          >
            <span className="num">S{week}</span>
            <span className="text-ink-muted" aria-hidden>
              ▾
            </span>
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium text-ink">{day.name}</div>
            {variant && <div className="truncate text-[11px] text-accent-strong">{variant}</div>}
          </div>
          <span className="num shrink-0 text-[12px] text-ink-muted">
            {exIdx + 1} de {slots.length}
          </span>
        </div>
      )}

      {deload && (
        <div className="rounded-xl border border-[#f5e3b0] bg-[#fff8e6] px-3 py-2">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#8a6200]">
            <span aria-hidden>↓</span> Semana de descarga
          </div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-[#8a6200]">
            Series al {Math.round((routine.deload?.volumeMultiplier ?? 0.5) * 100)}% y carga al{' '}
            {Math.round((routine.deload?.intensityMultiplier ?? 0.9) * 100)}%. Deja 3-4 reps en
            reserva: el objetivo es disipar fatiga, no rendir.
          </p>
        </div>
      )}

      {day.notes && (
        <details className="card px-3 py-2" open={sessionSets.length === 0} key={`${day.id}-${week}`}>
          <summary className="cursor-pointer text-[12px] font-semibold text-ink">Notas del dia</summary>
          <p className="mt-1 text-[12px] leading-relaxed whitespace-pre-line text-ink-secondary">
            {day.notes}
          </p>
        </details>
      )}

      {/* ── Ejercicio en curso ── */}
      {exercise ? (
        <ExerciseFocus
          // El rango forma parte de la clave: al editarlo, las fichas parten de el
          key={`${day.id}-${slot.slotId}-${week}-${exercise.id}-${slot.repRange.join('-')}-${metricOf(slot, exercise)}`}
          slot={slot}
          exercise={exercise}
          originalExercise={catalog[slot.exerciseId]}
          isSwapped={Boolean(overrideFor(slot.slotId))}
          week={week}
          dayId={day.id}
          position={{ index: exIdx + 1, total: slots.length }}
          done={doneHere}
          targetSets={targetSets}
          lastSets={last?.sets ?? []}
          lastWeek={last?.week ?? null}
          priorRoutineSets={priorRoutine?.sets ?? []}
          minPlate={settings.minPlateIncrement}
          ladders={settings.exerciseLadders}
          onDemo={() => setDemo({ exercise, note: slot.notes })}
          onSwap={() => setSwapping({ slot, exercise })}
          onRest={(seconds) => startRest(seconds)}
          onNext={() => updatePos({ exIdx: Math.min(slots.length - 1, exIdx + 1) })}
          hasNext={exIdx < slots.length - 1}
        />
      ) : (
        <Card>
          <p className="text-[13px] text-ink-secondary">
            Este ejercicio no esta en el catalogo. Cambialo por otro desde la lista de abajo.
          </p>
        </Card>
      )}

      {/* ── Resto del dia ── */}
      <Card className="!p-0 overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-hairline px-4 py-1.5">
          <h3 className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Resto del dia
          </h3>
          {slots.length > 1 && (
            <Button size="sm" variant="ghost" onClick={() => setOrdering((o) => !o)}>
              {ordering ? 'Listo' : 'Ordenar'}
            </Button>
          )}
        </div>
        <div>
          {slots.map((s, i) => {
            const ex = effectiveExercise(s)
            const n = setsFor(s).length
            const target = prescribedSets(routine, s, week)
            const complete = n >= target
            const isCurrent = i === exIdx
            if (ordering && slots.length > 1) {
              const name = ex?.name.es ?? s.exerciseId
              return (
                <div
                  key={s.slotId}
                  className="flex items-center gap-3 border-b border-hairline px-4 py-1.5 last:border-0"
                >
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{name}</span>
                  <MoveButtons
                    name={name}
                    canUp={withSlotMoved(routine, s.slotId, -1, week) !== null}
                    canDown={withSlotMoved(routine, s.slotId, 1, week) !== null}
                    onMove={(dir) => void move(s.slotId, dir)}
                  />
                </div>
              )
            }
            return (
              <button
                key={s.slotId}
                onClick={() => updatePos({ exIdx: i })}
                className={clsx(
                  'flex w-full items-center gap-3 border-b border-hairline px-4 py-2.5 text-left last:border-0 transition-colors',
                  isCurrent ? 'bg-accent-soft' : 'hover:bg-surface-sunken',
                )}
              >
                <span
                  className={clsx(
                    'w-4 shrink-0 text-center text-[12px]',
                    complete ? 'text-[#0ca30c]' : 'text-ink-muted',
                  )}
                  aria-hidden
                >
                  {complete ? '✓' : isCurrent ? '▸' : '·'}
                </span>
                <span
                  className={clsx(
                    'min-w-0 flex-1 truncate text-[13px]',
                    isCurrent ? 'font-semibold text-accent-strong' : 'text-ink',
                  )}
                >
                  {ex?.name.es ?? s.exerciseId}
                </span>
                {overrideFor(s.slotId) && (
                  <span className="shrink-0 text-[11px] text-[#8a6200]" aria-hidden>
                    ⇄
                  </span>
                )}
                <span
                  className={clsx(
                    'num shrink-0 text-[12px]',
                    complete ? 'text-[#0a7a0a]' : 'text-ink-muted',
                  )}
                >
                  {n}/{target}
                </span>
              </button>
            )
          })}
        </div>
        <button
          onClick={() => setAddingAfter(slots[slots.length - 1].slotId)}
          className="w-full border-t border-hairline px-4 py-3 text-[13px] font-medium text-accent hover:bg-surface-sunken"
        >
          + Añadir ejercicio
        </button>
      </Card>

      {/* ── Cierre de sesion ── */}
      {session && sessionSets.length > 0 && (
        session.status === 'completed' ? (
          <SessionDone key={session.id} session={session} sets={sessionSets} />
        ) : (
          <FinishSession key={session.id} session={session} sets={sessionSets} />
        )
      )}

      <WeekDayPicker
        open={picker}
        onClose={() => setPicker(false)}
        weeks={cycle.targetWeeks}
        week={week}
        dayIdx={dayIdx}
        days={routine.days.map((d) => d.name)}
        doneOn={(w, i) =>
          sessions.find(
            (s) =>
              s.cycleId === cycle.id &&
              s.week === w &&
              s.dayId === routine.days[i].id &&
              s.status === 'completed',
          )?.date
        }
        deloadWeeks={Array.from({ length: cycle.targetWeeks }, (_, i) => i + 1).filter((w) =>
          isDeloadWeek(routine, w),
        )}
        onPick={(w, d) => {
          updatePos({ week: w, dayIdx: d, exIdx: 0 })
          setPicker(false)
        }}
      />

      <ExerciseDemo
        exercise={demo?.exercise ?? null}
        note={demo?.note}
        open={Boolean(demo)}
        onClose={() => setDemo(null)}
      />

      <SwapSheet
        state={swapping}
        catalogList={catalogList}
        week={week}
        onClose={() => setSwapping(null)}
        onEditPermanent={() => {
          if (swapping) setEditing(swapping.slot)
          setSwapping(null)
        }}
        currentOverrideId={swapping ? overrideFor(swapping.slot.slotId)?.replacementExerciseId : undefined}
      />

      <SlotEditorSheet
        routineId={cycle.routineId}
        slot={editing}
        fromWeek={week}
        onClose={() => setEditing(null)}
      />

      <SlotAddSheet
        routineId={cycle.routineId}
        afterSlotId={addingAfter}
        onAdded={() => updatePos({ exIdx: slots.length })}
        onClose={() => setAddingAfter(null)}
      />
    </div>
  )
}

/* ── Ejercicio en curso ───────────────────────────────────────────────── */

function ExerciseFocus({
  slot,
  exercise,
  originalExercise,
  isSwapped,
  week,
  dayId,
  position,
  done,
  targetSets,
  lastSets,
  lastWeek,
  priorRoutineSets,
  minPlate,
  ladders,
  onDemo,
  onSwap,
  onRest,
  onNext,
  hasNext,
}: {
  slot: Slot
  exercise: Exercise
  originalExercise?: Exercise
  isSwapped: boolean
  week: number
  dayId: string
  position: { index: number; total: number }
  done: SetLog[]
  targetSets: number
  lastSets: SetLog[]
  lastWeek: number | null
  priorRoutineSets: SetLog[]
  minPlate: number
  ladders: Record<string, LoadLadder>
  onDemo: () => void
  onSwap: () => void
  onRest: (seconds: number) => void
  onNext: () => void
  hasNext: boolean
}) {
  const { cycle, getOrCreateSession, logSet, removeSet, updateSettings } = useApp()
  const routine = cycle!.routineSnapshot

  const metric = metricOf(slot, exercise)
  const isSeconds = metric === 'seconds'
  const isMeters = metric === 'meters'
  const inMinutes = isSeconds && slot.repRange[0] >= LONG_SECONDS
  const noLoad = hasNoLoad(exercise, metric)

  // La escalera del aparato manda sobre el incremento global: sugerir 81,25 kg
  // en una polea cuyo primer disco son 5 y sube de 8 en 8 seria proponer una
  // carga que no existe.
  const ladder = ladderFor(exercise, ladders, minPlate)
  const suggestion = useMemo(() => {
    const raw = suggestNext(routine, slot, exercise, week, lastSets, ladder.step, lastWeek, priorRoutineSets)
    return raw.weightKg === null || isMeters
      ? raw
      : { ...raw, weightKg: snapToLadder(raw.weightKg, ladder) }
  }, [routine, slot, exercise, week, lastSets, ladder, lastWeek, priorRoutineSets, isMeters])

  const lastWeight = lastSets.length > 0 ? Math.max(...lastSets.map((s) => s.weightKg)) : undefined

  // Referencia de carga: lo movido hoy manda sobre la sugerencia previa
  // (salvo que esas series fueran de otro ejercicio, cambiado a media sesion)
  const doneSame = done.filter((s) => s.exerciseId === exercise.id)
  const pickerBase =
    doneSame.length > 0 ? doneSame[doneSame.length - 1].weightKg : suggestion.weightKg

  const [weight, setWeight] = useState<number | ''>('')
  const [reps, setReps] = useState<number | ''>('')
  const [rir, setRir] = useState<number | ''>('')
  /** Tiempo empleado en una serie por distancia. Opcional. */
  const [time, setTime] = useState<number | ''>('')

  // Al entrar, la prescripcion viene ya elegida: lo normal es aceptarla
  useEffect(() => {
    if (weight === '' && pickerBase !== null) setWeight(pickerBase)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickerBase])

  useEffect(() => {
    // En un rodaje largo se parte del minimo; en series, del tope del rango
    if (reps === '') setReps(slot.repRange[inMinutes ? 0 : 1])
    if (rir === '' && !noLoad && !isMeters && typeof suggestion.targetRIR === 'number') setRir(suggestion.targetRIR)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const complete = done.length >= targetSets
  const nextSetIndex = done.length + 1

  // En dominadas o flexiones la carga es el propio cuerpo: exigir un peso
  // impediria registrar la serie. En barra o maquina, en cambio, un 0 kg seria
  // casi siempre un descuido.
  const needsWeight = exercise.equipment !== 'bodyweight' && !noLoad

  const add = async () => {
    if (reps === '' || reps <= 0) return
    const session = await getOrCreateSession(week, dayId)
    await logSet({
      sessionId: session.id,
      slotId: slot.slotId,
      exerciseId: exercise.id,
      setIndex: nextSetIndex,
      weightKg: weight === '' || noLoad ? 0 : weight,
      reps: metric === 'reps' ? reps : 0,
      seconds: isSeconds ? reps : isMeters && time !== '' ? time : undefined,
      notes: isMeters ? metersNote(reps) : undefined,
      rir: rir === '' ? undefined : rir,
      isWarmup: false,
    })
    setTime('')
    const restSec = slot.restSec ?? 90
    if (restSec > 0) onRest(restSec)
  }

  const repChips = inMinutes
    ? rangeValues([Math.round(slot.repRange[0] / 60), Math.round(slot.repRange[1] / 60)], 5)
    : rangeValues(slot.repRange, 5)

  // Lo que se va a registrar, para el boton
  const amount =
    reps === ''
      ? ''
      : isMeters
        ? `${fmtMeters(reps)}${time === '' ? '' : ` en ${clock(time)}`}`
        : inMinutes
          ? `${fmt(reps / 60)} min`
          : `${reps}${isSeconds ? 's' : ''}`

  return (
    <Card className="!p-0 overflow-hidden">
      <div className="p-4">
        {/* Que toca */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="num text-[11px] font-medium tracking-wider text-ink-muted uppercase">
              Ejercicio {position.index} de {position.total}
            </div>
            <h2 className="mt-0.5 text-[19px] leading-tight font-semibold tracking-tight text-ink">
              {exercise.name.es}
            </h2>
            <div className="num mt-1 text-[12px] text-ink-secondary">
              {targetSets} × {rangeLabel(slot.repRange, metric)}
              {slot.perSide && ' por lado'}
              {!noLoad && !isMeters && typeof suggestion.targetRIR === 'number' && ` · RIR ${suggestion.targetRIR}`}
              {slot.restSec ? ` · ${slot.restSec}s` : ''}
            </div>
            {slot.notes && (
              <p className="mt-1.5 text-[12px] leading-relaxed text-ink-secondary">{slot.notes}</p>
            )}
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {complete && (
                <Badge tone="good" icon="✓">
                  Completado
                </Badge>
              )}
              {isSwapped && (
                <Badge tone="warning" icon="⇄">
                  Solo esta semana
                </Badge>
              )}
            </div>
            {isSwapped && originalExercise && (
              <div className="mt-1 text-[11px] text-ink-muted">
                Sustituye a {originalExercise.name.es} · vuelve solo la semana {week + 1}
              </div>
            )}
          </div>
          <div className="flex shrink-0 gap-1">
            <button
              onClick={onDemo}
              title="Ver demostracion"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-hairline text-[13px] text-ink-secondary hover:bg-surface-sunken"
            >
              ▶
            </button>
            <button
              onClick={onSwap}
              title="Cambiar ejercicio solo esta semana"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-hairline text-[13px] text-ink-secondary hover:bg-surface-sunken"
            >
              ⇄
            </button>
          </div>
        </div>

        {/* Que llevas hecho: una ficha por serie, hechas y pendientes */}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {done.map((s) => {
            const e = estimate1RM(s.weightKg, s.reps, s.rir ?? 0)
            return (
              <button
                key={s.id}
                onClick={() => void removeSet(s.id)}
                title={`Serie ${s.setIndex}${e ? ` · e1RM ${fmt(Math.round(e.value * 10) / 10)}` : ''} · toca para borrar`}
                className="group flex items-center gap-1.5 rounded-lg border border-hairline bg-surface-sunken px-2.5 py-1.5"
              >
                <span className="num text-[13px] font-medium text-ink">
                  {setLabel(s)}
                </span>
                {s.rir !== undefined && (
                  <span className="num text-[11px] text-ink-muted">@{s.rir}</span>
                )}
                <span className="text-[11px] text-ink-muted group-hover:text-[#d03b3b]" aria-hidden>
                  ✕
                </span>
              </button>
            )
          })}
          {Array.from({ length: Math.max(0, targetSets - done.length) }, (_, i) => (
            <span
              key={`pend-${i}`}
              className={clsx(
                'num flex items-center rounded-lg border border-dashed px-2.5 py-1.5 text-[12px]',
                i === 0 ? 'border-accent text-accent' : 'border-hairline text-ink-muted',
              )}
            >
              Serie {done.length + i + 1}
            </span>
          ))}
        </div>
      </div>

      {/* Que carga: el numero que importa, con el porque debajo */}
      <div className="border-t border-hairline bg-surface-sunken/60 p-4">
        {!noLoad && (
          <div className="mb-2 flex items-baseline gap-2">
            <span className="text-[11px] font-medium tracking-wide text-ink-muted uppercase">
              {suggestion.basis === 'add-weight'
                ? 'Sube peso'
                : suggestion.basis === 'back-off'
                  ? 'Baja peso'
                  : suggestion.basis === 'deload'
                    ? 'Descarga'
                    : suggestion.basis === 'first-time'
                      ? 'Primera vez'
                      : suggestion.basis === 'carried-over'
                        ? 'Ultimo peso conocido'
                        : 'Manten carga'}
            </span>
          </div>
        )}

        {!noLoad && (
          <WeightPicker
            exercise={exercise}
            suggested={pickerBase}
            value={weight}
            onChange={setWeight}
            lastWeight={lastWeight}
            ladders={ladders}
            fallbackStep={minPlate}
            exact={isMeters}
            onSaveLadder={(exerciseId, next) =>
              void updateSettings({ exerciseLadders: { ...ladders, [exerciseId]: next } })
            }
            onResetLadder={(exerciseId) => {
              const rest = { ...ladders }
              delete rest[exerciseId]
              void updateSettings({ exerciseLadders: rest })
            }}
          />
        )}

        <p className="mt-2 text-[12px] leading-snug text-ink-secondary">{suggestion.rationale}</p>

        <div className="mt-3 grid grid-cols-2 gap-3">
          <ChipSelect
            label={isMeters ? 'Metros' : inMinutes ? 'Minutos' : isSeconds ? 'Segundos' : 'Reps'}
            values={repChips}
            value={inMinutes && reps !== '' ? reps / 60 : reps}
            onChange={(v) => setReps(inMinutes && v !== '' ? v * 60 : v)}
          />
          {isMeters ? (
            <TimeField label="Tiempo (opcional)" value={time} onChange={setTime} />
          ) : (
            !noLoad && (
              <ChipSelect label="RIR" values={[0, 1, 2, 3, 4]} value={rir} onChange={setRir} />
            )
          )}
        </div>

        <Button
          variant="primary"
          size="lg"
          className="mt-3 w-full"
          onClick={() => void add()}
          disabled={reps === '' || (needsWeight && weight === '')}
        >
          {/* Solo se nombra la carga cuando de verdad hay una: en un ejercicio
              con peso, un "PC" mientras el campo esta vacio es enganoso */}
          {reps === '' || (needsWeight && weight === '')
            ? `Registrar serie ${nextSetIndex}`
            : `Registrar serie ${nextSetIndex} · ${noLoad ? '' : `${weight === '' || weight === 0 ? 'PC' : fmt(weight)} × `}${amount}`}
        </Button>

        {complete && hasNext && (
          <Button className="mt-2 w-full" onClick={onNext}>
            Siguiente ejercicio →
          </Button>
        )}
      </div>

      {/* Que hiciste la ultima vez */}
      {lastSets.length > 0 && (
        <div className="border-t border-hairline px-4 py-2.5">
          <div className="flex items-center gap-2">
            <span className="num text-[11px] text-ink-muted">
              Ultima vez · {lastSets.map(setLabel).join(' | ')}
            </span>
            <Link
              to={`/ejercicio/${exercise.id}`}
              className="ml-auto shrink-0 text-[11px] font-medium text-accent hover:underline"
            >
              Historial →
            </Link>
          </div>
        </div>
      )}
    </Card>
  )
}

/* ── Selector de semana y dia ─────────────────────────────────────────── */

function WeekDayPicker({
  open,
  onClose,
  weeks,
  week,
  dayIdx,
  days,
  doneOn,
  deloadWeeks,
  onPick,
}: {
  open: boolean
  onClose: () => void
  weeks: number
  week: number
  dayIdx: number
  days: string[]
  /** Fecha en que se completo ese dia de esa semana, si se hizo. */
  doneOn: (week: number, dayIdx: number) => string | undefined
  deloadWeeks: number[]
  onPick: (week: number, dayIdx: number) => void
}) {
  const [w, setW] = useState(week)
  useEffect(() => {
    if (open) setW(week)
  }, [open, week])

  if (!open) return null

  return (
    <Sheet open onClose={onClose} title="Semana y dia">
      <div className="space-y-4">
        <div>
          <h4 className="mb-1.5 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Semana
          </h4>
          <div className="grid grid-cols-4 gap-1.5">
            {Array.from({ length: weeks }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                onClick={() => setW(n)}
                className={clsx(
                  'num h-10 rounded-lg border text-[14px] font-medium transition-colors',
                  n === w
                    ? 'border-accent bg-accent bg-accent-soft text-accent-strong'
                    : 'border-hairline bg-white text-ink-secondary',
                )}
              >
                S{n}
                {deloadWeeks.includes(n) && <span className="ml-0.5 text-[10px]">↓</span>}
              </button>
            ))}
          </div>
        </div>

        <div>
          <h4 className="mb-1.5 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Dia
          </h4>
          <div className="space-y-1.5">
            {days.map((name, i) => {
              const done = doneOn(w, i)
              return (
              <button
                key={name}
                onClick={() => onPick(w, i)}
                className={clsx(
                  'flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-[14px] transition-colors',
                  i === dayIdx && w === week
                    ? 'border-accent bg-accent-soft font-medium text-accent-strong'
                    : 'border-hairline bg-white text-ink hover:bg-surface-sunken',
                )}
              >
                <span className="min-w-0 flex-1">{name}</span>
                {done && (
                  <span className="num shrink-0 text-[12px] text-[#0a7a0a]">✓ {formatShort(done)}</span>
                )}
              </button>
              )
            })}
          </div>
        </div>
      </div>
    </Sheet>
  )
}

/* ── Cierre de sesion ─────────────────────────────────────────────────── */

/** Dia en que se hizo el entreno. Editable por si se registra a posteriori. */
function DateField({ value, onChange }: { value: string; onChange: (iso: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-medium tracking-wide text-ink-muted uppercase">
        Fecha del entreno
      </span>
      <input
        type="date"
        value={value}
        max={toISODate()}
        // Vaciar el campo no borra la fecha: un entreno siempre tiene dia
        onChange={(e) => e.target.value && onChange(e.target.value)}
        className="h-11 w-full rounded-lg border border-hairline bg-white px-3 text-[14px] text-ink focus:border-accent focus:outline-none"
      />
    </label>
  )
}

function SessionDone({ session, sets }: { session: Session; sets: SetLog[] }) {
  const updateSession = useApp((s) => s.updateSession)
  const [editing, setEditing] = useState(false)
  const [date, setDate] = useState(session.date)
  const metrics = useApp((s) => s.metrics)
  const bodyweight = useMemo(() => {
    const bw = metrics.filter((m) => m.metric === 'bodyweight').sort((a, b) => b.date.localeCompare(a.date))
    return bw[0]?.value
  }, [metrics])

  const summary = useMemo(() => summarizeSession(sets, bodyweight), [sets, bodyweight])

  return (
    <Card>
      <div className={clsx('flex items-center gap-2', summary.facts.length > 0 && 'mb-3')}>
        <span className="text-[18px]" aria-hidden>
          ✓
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[14px] font-semibold text-ink">Entrenamiento completado</h3>
          <p className="text-[12px] text-ink-secondary">Hecho el {formatDay(session.date)}</p>
        </div>
        <Button size="sm" onClick={() => setEditing((e) => !e)}>
          {editing ? 'Cancelar' : 'Cambiar fecha'}
        </Button>
      </div>
      {editing && (
        <div className="my-3 space-y-2">
          <DateField value={date} onChange={setDate} />
          <Button
            variant="primary"
            className="w-full"
            onClick={async () => {
              await updateSession({ ...session, date })
              setEditing(false)
            }}
          >
            Guardar fecha
          </Button>
        </div>
      )}
      {summary.facts.length > 0 && <FunFactList facts={summary.facts} />}
    </Card>
  )
}

function FinishSession({ session, sets }: { session: Session; sets: SetLog[] }) {
  const { updateSession, metrics } = useApp()
  // El dia de la primera serie, no el de cerrar: a veces se cierra al dia siguiente
  const [date, setDate] = useState(session.date)
  const [effort, setEffort] = useState<number | ''>('')

  const bodyweight = useMemo(() => {
    const bw = metrics.filter((m) => m.metric === 'bodyweight').sort((a, b) => b.date.localeCompare(a.date))
    return bw[0]?.value
  }, [metrics])
  const summary = useMemo(() => summarizeSession(sets, bodyweight), [sets, bodyweight])

  return (
    <Card>
      {/* Primero el logro, luego el tramite */}
      {summary.facts.length > 0 && (
        <div className="mb-4">
          <FunFactList facts={summary.facts.slice(0, 1)} />
        </div>
      )}

      <h3 className="text-[14px] font-semibold text-ink">Cerrar entrenamiento</h3>
      <p className="mt-0.5 text-[12px] text-ink-secondary">
        La fatiga percibida da contexto al volumen: 20 series de pecho con esfuerzo 5 sostenido
        significan que estas por encima de lo que recuperas.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            onClick={() => setEffort(n)}
            className={clsx(
              'num h-10 w-10 rounded-lg border text-[14px] font-medium transition-colors',
              effort === n
                ? 'border-accent bg-accent text-white'
                : 'border-hairline bg-white text-ink-secondary hover:bg-surface-sunken',
            )}
          >
            {n}
          </button>
        ))}
        <span className="text-[11px] text-ink-muted">1 fresco · 5 destruido</span>
      </div>
      <div className="mt-3">
        <DateField value={date} onChange={setDate} />
      </div>
      <Button
        variant="primary"
        className="mt-3 w-full"
        onClick={() =>
          void updateSession({
            ...session,
            date,
            status: 'completed',
            completedAt: new Date().toISOString(),
            perceivedEffort: effort === '' ? undefined : effort,
          })
        }
      >
        Marcar como completado
      </Button>
    </Card>
  )
}

/* ── Sustitucion de ejercicio ─────────────────────────────────────────── */

function SwapSheet({
  state,
  catalogList,
  week,
  onClose,
  onEditPermanent,
  currentOverrideId,
}: {
  state: { slot: Slot; exercise: Exercise } | null
  catalogList: Exercise[]
  week: number
  onClose: () => void
  onEditPermanent: () => void
  currentOverrideId?: string
}) {
  const { setOverride, clearOverride } = useApp()
  if (!state) return null

  const candidates = rankSubstitutions(state.exercise, state.slot, catalogList)

  return (
    <Sheet open onClose={onClose} title="Cambiar ejercicio">
      <Button variant="primary" className="mb-3 w-full" onClick={onEditPermanent}>
        Cambiar, editar o quitar para siempre
      </Button>

      <p className="mb-3 text-[12px] leading-relaxed text-ink-secondary">
        O sustituye <strong className="font-semibold text-ink">solo la semana {week}</strong>: la
        semana siguiente vuelve automaticamente a {state.exercise.name.es}, sin que tengas que
        deshacer nada. Las series quedan registradas a nombre del ejercicio que hagas de verdad.
      </p>

      {currentOverrideId && (
        <Button
          variant="danger"
          className="mb-3 w-full"
          onClick={() => {
            void clearOverride(week, state.slot.slotId)
            onClose()
          }}
        >
          Quitar sustitucion y volver al original
        </Button>
      )}

      <div className="space-y-1.5">
        {candidates.map((c) => (
          <button
            key={c.exercise.id}
            onClick={() => {
              void setOverride(week, state.slot.slotId, c.exercise.id, c.reason)
              onClose()
            }}
            className="flex w-full items-center gap-3 rounded-lg border border-hairline bg-white px-3 py-2.5 text-left hover:bg-surface-sunken"
          >
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-medium text-ink">{c.exercise.name.es}</div>
              <div className="mt-0.5 text-[11px] text-ink-muted">{c.reason}</div>
            </div>
            <span className="shrink-0 text-[13px] text-ink-muted" aria-hidden>
              →
            </span>
          </button>
        ))}
        {candidates.length === 0 && (
          <p className="text-[13px] text-ink-muted">
            No hay alternativas equivalentes en el catalogo para este ejercicio.
          </p>
        )}
      </div>
    </Sheet>
  )
}
