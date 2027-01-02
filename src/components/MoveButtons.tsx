/** Flechas para subir o bajar un ejercicio. Botones y no arrastre: se usa con una mano. */
export function MoveButtons({
  name,
  canUp,
  canDown,
  onMove,
}: {
  name: string
  canUp: boolean
  canDown: boolean
  onMove: (dir: -1 | 1) => void
}) {
  const buttonClass =
    'flex h-10 w-10 items-center justify-center rounded-lg border border-hairline bg-white text-[15px] text-ink disabled:opacity-30'
  return (
    <span className="flex shrink-0 gap-1.5">
      <button onClick={() => onMove(-1)} disabled={!canUp} aria-label={`Subir ${name}`} className={buttonClass}>
        ↑
      </button>
      <button onClick={() => onMove(1)} disabled={!canDown} aria-label={`Bajar ${name}`} className={buttonClass}>
        ↓
      </button>
    </span>
  )
}
