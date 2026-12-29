import { useEffect, useState } from 'react'

/** Tiempo empleado en minutos y segundos, con teclado numerico. */
export function TimeField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number | ''
  onChange: (seconds: number | '') => void
}) {
  const [min, setMin] = useState('')
  const [sec, setSec] = useState('')

  // Tras registrar la serie el valor se vacia desde fuera
  useEffect(() => {
    if (value === '') {
      setMin('')
      setSec('')
    }
  }, [value])

  const update = (m: string, s: string) => {
    if (!/^\d{0,3}$/.test(m) || !/^\d{0,2}$/.test(s)) return
    setMin(m)
    setSec(s)
    const total = Number(m) * 60 + Number(s)
    onChange(total > 0 ? total : '')
  }

  const inputClass =
    'num h-10 w-14 rounded-lg border border-hairline bg-white text-center text-[15px] text-ink focus:border-accent focus:outline-none'

  return (
    <div>
      <div className="mb-1 text-[11px] font-medium tracking-wide text-ink-muted uppercase">{label}</div>
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          inputMode="numeric"
          aria-label="Minutos"
          placeholder="min"
          value={min}
          onChange={(e) => update(e.target.value, sec)}
          className={inputClass}
        />
        <span className="text-ink-muted" aria-hidden>
          :
        </span>
        <input
          type="text"
          inputMode="numeric"
          aria-label="Segundos"
          placeholder="seg"
          value={sec}
          onChange={(e) => update(min, e.target.value)}
          className={inputClass}
        />
      </div>
    </div>
  )
}
