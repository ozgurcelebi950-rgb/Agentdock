import type { JSX } from 'react'

const B = '#1b4fd1', Y = '#ffce1f', R = '#d8231f', K = '#161616', W = '#ffffff'
const bg = (c: string): JSX.Element => <rect width="24" height="18" fill={c} />
const strip = (c: string, x: number, y: number, w: number, h: number): JSX.Element => <rect x={x} y={y} width={w} height={h} fill={c} />

/** Uluslararası işaret bayrakları. Dizideki sıra ajanın bayrak numarasıdır. */
const FLAGS: [string, JSX.Element][] = [
  ['Kilo', <>{bg(Y)}{strip(B, 12, 0, 12, 18)}</>],
  ['Oscar', <>{bg(Y)}<path d="M0 0H24V18Z" fill={R} /></>],
  ['Juliett', <>{bg(B)}{strip(W, 0, 6, 24, 6)}</>],
  ['Uniform', <>{bg(W)}{strip(R, 0, 0, 12, 9)}{strip(R, 12, 9, 12, 9)}</>],
  ['Lima', <>{bg(Y)}{strip(K, 12, 0, 12, 9)}{strip(K, 0, 9, 12, 9)}</>],
  ['Victor', <>{bg(W)}<path d="M0 0L24 18M24 0L0 18" stroke={R} strokeWidth="4.5" /></>],
  ['Papa', <>{bg(B)}{strip(W, 7, 5, 10, 8)}</>],
  ['Echo', <>{bg(B)}{strip(R, 0, 9, 24, 9)}</>],
  ['Hotel', <>{bg(W)}{strip(R, 12, 0, 12, 18)}</>],
  ['Mike', <>{bg(B)}<path d="M0 0L24 18M24 0L0 18" stroke={W} strokeWidth="4.5" /></>],
  ['Delta', <>{bg(Y)}{strip(B, 0, 4.5, 24, 9)}</>],
  ['Foxtrot', <>{bg(W)}<path d="M12 0L24 9L12 18L0 9Z" fill={R} /></>],
  ['India', <>{bg(Y)}<circle cx="12" cy="9" r="5" fill={K} /></>],
  ['X-ray', <>{bg(W)}{strip(B, 9.5, 0, 5, 18)}{strip(B, 0, 6.5, 24, 5)}</>],
  ['Golf', <>{bg(Y)}{[4, 12, 20].map((x) => <rect key={x} x={x} width="4" height="18" fill={B} />)}</>],
  ['Romeo', <>{bg(R)}{strip(Y, 9.5, 0, 5, 18)}{strip(Y, 0, 6.5, 24, 5)}</>],
]

export function Flag({ index, size = 18, waving = false }: { index: number; size?: number; waving?: boolean }) {
  const [name, art] = FLAGS[index % FLAGS.length]
  return (
    <svg viewBox="0 0 24 18" width={size} height={size * 0.75} role="img" aria-label={`${name} bayrağı`} className={`shrink-0 rounded-[2px] ring-1 ring-black/25 ${waving ? 'waving' : ''}`}>
      {art}
    </svg>
  )
}
